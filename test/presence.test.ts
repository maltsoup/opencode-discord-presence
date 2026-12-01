import { describe, expect, test } from "bun:test"
import { resolveConfig, type Config } from "../src/config.js"
import { Presence, type PresenceClient } from "../src/presence.js"
import type { Activity, Clock, PresenceEvent, SessionMeta } from "../src/types.js"

const SESSION_ID = "ses_test"
const START = 1_700_000_000_000
const LOCATION = "/home/me/demo"

class FakeClock implements Clock {
  private time = START
  private nextID = 1
  private timers = new Map<number, { at: number; fn: () => void }>()

  now(): number {
    return this.time
  }

  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.nextID++
    this.timers.set(id, { at: this.time + ms, fn })
    return id
  }

  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number)
  }

  advance(ms: number): void {
    this.time += ms
    for (const [id, timer] of [...this.timers]) {
      if (timer.at <= this.time) {
        this.timers.delete(id)
        timer.fn()
      }
    }
  }

  get timerCount(): number {
    return this.timers.size
  }
}

class CapturingClient implements PresenceClient {
  readonly activities: (Activity | null)[] = []
  update(activity: Activity | null): void {
    this.activities.push(activity)
  }
  get last(): Activity | null | undefined {
    return this.activities.at(-1)
  }
}

const silentLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
}

function makeConfig(overrides: Record<string, unknown> = {}): Config {
  const config = resolveConfig(
    {
      clientId: "123456789012345678",
      buttons: [],
      ...overrides,
    },
    {},
    "2.4.3",
  )
  // Tests usually assert the latest payload synchronously; the throttle test
  // opts back into a real interval explicitly.
  if (!("minUpdateIntervalMs" in overrides)) config.minUpdateIntervalMs = 0
  return config
}

function makePresence(options: {
  config?: Record<string, unknown>
  sessions?: Record<string, SessionMeta>
  clock?: FakeClock
} = {}) {
  const clock = options.clock ?? new FakeClock()
  const client = new CapturingClient()
  const config = makeConfig(options.config)
  const sessions = options.sessions ?? {}
  const presence = new Presence({
    config,
    client,
    logger: silentLogger,
    location: LOCATION,
    appVersion: "2.4.3",
    resolveModel: (ref) => (ref ? "Test Model" : ""),
    resolveAgent: (id) => (id ? "Build" : ""),
    getSession: async (sessionID) => sessions[sessionID],
    clock,
  })
  return { clock, client, config, presence, sessions }
}

function event(type: string, data: Record<string, any> = {}, created = START): PresenceEvent {
  return { type, created, location: { directory: LOCATION }, data: { sessionID: SESSION_ID, ...data } }
}

async function startSession(presence: Presence, data: Record<string, any> = {}) {
  await presence.handle(
    event("session.created", {
      title: "Fix the tests",
      agent: "build",
      model: { providerID: "test", id: "model" },
      location: { directory: LOCATION },
      ...data,
    }),
  )
  await presence.handle(event("session.execution.started"))
}

describe("Presence", () => {
  test("renders thinking, tools, permissions, and idle", async () => {
    const { presence, client, clock } = makePresence()
    await startSession(presence)

    expect(client.last).toMatchObject({
      type: 0,
      details: "Thinking · demo",
      state: "Test Model · Build",
      timestamps: { start: Math.floor(START / 1000) },
    })

    await presence.handle(
      event("session.tool.input.started", { id: "call_1", name: "bash" }),
    )
    expect(client.last).toMatchObject({ details: "Running a command · demo" })

    await presence.handle(event("session.tool.called", { id: "call_1" }))
    expect(client.last).toMatchObject({ details: "Running a command · demo" })

    await presence.handle(event("session.tool.success", { id: "call_1" }))
    expect(client.last).toMatchObject({ details: "Thinking · demo" })

    await presence.handle(event("permission.asked", { id: "perm_1", action: "shell", resources: [] }))
    expect(client.last).toMatchObject({ details: "Waiting for permission · demo" })

    await presence.handle(event("permission.replied", { requestID: "perm_1" }))
    expect(client.last).toMatchObject({ details: "Thinking · demo" })

    await presence.handle(event("session.execution.succeeded"))
    expect(client.last).toMatchObject({ details: "Idle · demo", state: "Test Model · Build" })

    clock.advance(5 * 60_000)
    expect(client.last).toBeNull()
  })

  test("shows usage and session title when configured, without paths", async () => {
    const { presence, client } = makePresence({
      config: {
        showProject: false,
        hiddenProjectLabel: "a private project",
        showSessionTitle: true,
        detailsTemplate: "{activity} · {project} · {session}",
        stateTemplate: "{model} · {usage}",
      },
    })
    await startSession(presence)
    await presence.handle(
      event("session.usage.updated", {
        tokens: { input: 1_200, output: 300, reasoning: 0, cache: { read: 0, write: 0 } },
        cost: 0.004,
      }),
    )

    expect(client.last).toMatchObject({
      details: "Thinking · a private project · Fix the tests",
      state: "Test Model · 1.5k tokens · $0.0040",
    })
    expect(JSON.stringify(client.last)).not.toContain("/home/me")
  })

  test("ignores child sessions", async () => {
    const { presence, client } = makePresence()
    const childID = "ses_child"

    await presence.handle(
      event("session.created", {
        sessionID: childID,
        parentID: SESSION_ID,
        title: "Subagent",
        agent: "build",
        model: { providerID: "test", id: "model" },
      }),
    )
    await presence.handle(event("session.execution.started", { sessionID: childID }))
    expect(client.activities).toHaveLength(0)

    await presence.handle(
      event("session.created", {
        title: "Main",
        agent: "build",
        model: { providerID: "test", id: "model" },
      }),
    )
    await presence.handle(event("session.execution.started"))
    expect(client.activities).toHaveLength(1)

    await presence.handle(
      event("session.tool.input.started", { sessionID: childID, id: "call_2", name: "read" }),
    )
    expect(client.activities).toHaveLength(1)
  })

  test("fetches details for a session that existed before the plugin loaded", async () => {
    const { presence, client } = makePresence({
      sessions: {
        [SESSION_ID]: {
          title: "Existing session",
          directory: "/home/me/existing",
          agent: "plan",
          model: { providerID: "test", id: "model" },
          createdAt: START - 60_000,
        },
      },
    })
    await presence.handle(event("session.viewed"))

    expect(client.last).toMatchObject({
      details: "Idle · existing",
      state: "Test Model · Build",
      timestamps: { start: Math.floor((START - 60_000) / 1000) },
    })
  })

  test("failed executions become idle after a short delay", async () => {
    const { presence, client, clock } = makePresence()
    await startSession(presence)

    await presence.handle(event("session.execution.failed", { error: { type: "test" } }))
    expect(client.last).toMatchObject({ details: "Task failed · demo" })

    clock.advance(15_000)
    expect(client.last).toMatchObject({ details: "Idle · demo" })
  })

  test("respects the update throttle and only sends the latest state", async () => {
    const { presence, client, clock } = makePresence({ config: { minUpdateIntervalMs: 5_000 } })
    await startSession(presence)
    expect(client.activities).toHaveLength(1)

    await presence.handle(event("session.tool.input.started", { id: "call_1", name: "bash" }))
    await presence.handle(event("permission.asked"))
    expect(client.activities).toHaveLength(1)

    clock.advance(5_000)
    expect(client.activities).toHaveLength(2)
    expect(client.last).toMatchObject({ details: "Waiting for permission · demo" })
  })

  test("clears immediately when idle presence is disabled", async () => {
    const { presence, client } = makePresence({ config: { showIdle: false } })
    await startSession(presence)
    expect(client.activities).toHaveLength(1)

    await presence.handle(event("session.execution.succeeded"))
    expect(client.last).toBeNull()
  })

  test("shows a viewed session again after the idle timeout cleared it", async () => {
    const { presence, client, clock } = makePresence()
    await startSession(presence)
    await presence.handle(event("session.execution.succeeded"))
    clock.advance(5 * 60_000)
    expect(client.last).toBeNull()

    await presence.handle(event("session.viewed"))
    expect(client.last).toMatchObject({ details: "Idle · demo" })
  })

  test("keeps waiting until every permission request is answered", async () => {
    const { presence, client } = makePresence()
    await startSession(presence)

    await presence.handle(event("permission.asked", { id: "perm_1", action: "shell", resources: [] }))
    await presence.handle(event("permission.asked", { id: "perm_2", action: "edit", resources: [] }))
    await presence.handle(event("permission.replied", { requestID: "perm_1" }))
    expect(client.last).toMatchObject({ details: "Waiting for permission · demo" })

    await presence.handle(event("permission.replied", { requestID: "perm_2" }))
    expect(client.last).toMatchObject({ details: "Thinking · demo" })
  })

  test("cleans empty template segments", async () => {
    const { presence, client } = makePresence({
      config: {
        detailsTemplate: "{activity} · {project} · {session}",
        stateTemplate: "{model} · {agent}",
      },
    })
    await presence.handle(
      event("session.created", {
        title: "No agent",
        model: { providerID: "test", id: "model" },
        location: { directory: LOCATION },
      }),
    )
    await presence.handle(event("session.execution.started"))
    expect(client.last).toMatchObject({ details: "Thinking · demo", state: "Test Model" })
  })
})
