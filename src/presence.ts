import { basename } from "node:path"
import { ACTIVITY_TYPE_IDS, type Config } from "./config.js"
import type {
  Activity,
  ActivityButton,
  Clock,
  Logger,
  ModelRef,
  PresenceEvent,
  SessionMeta,
  TokenUsage,
} from "./types.js"
import { systemClock } from "./types.js"

type Phase =
  | "thinking"
  | "responding"
  | "tool"
  | "permission"
  | "compacting"
  | "retrying"
  | "failed"
  | "idle"
  | "cleared"

interface SessionState {
  id: string
  title?: string
  directory?: string
  agent?: string
  model?: ModelRef
  child: boolean
  createdAt?: number
  firstSeenAt: number
  tokens?: TokenUsage
  cost?: number
  metaLoaded: boolean
  metaPromise?: Promise<void>
  /** Tool call id -> human-readable label. */
  tools: Map<string, string>
  /** Tool call id -> tool name, learned from session.tool.input.started. */
  toolNames: Map<string, string>
  /** Permission request ids that have been asked but not answered yet. */
  permissions: Set<string>
  lastTool?: string
}

export interface PresenceClient {
  update(activity: Activity | null): void
}

export interface PresenceDeps {
  config: Config
  client: PresenceClient
  logger: Logger
  /** Directory of the plugin instance, used when a session has no location. */
  location: string
  appVersion: string
  resolveModel(ref: ModelRef | undefined): string
  resolveAgent(id: string | undefined): string
  getSession(sessionID: string): Promise<SessionMeta | undefined>
  clock?: Clock
}

/**
 * Turns OpenCode V2 events into a single Discord activity. It deliberately only
 * keeps coarse state: no prompts, message text, file paths, or tool inputs ever
 * enter the presence payload.
 */
export class Presence {
  private readonly clock: Clock
  private readonly sessions = new Map<string, SessionState>()

  private activeSessionID: string | undefined
  private phase: Phase = "cleared"
  private activityStartedAt: number | undefined
  private disposed = false

  private updateTimer: unknown
  private idleTimer: unknown
  private failedTimer: unknown

  private pending: Activity | null | undefined
  private pendingKey: string | undefined
  private lastSentKey: string | undefined
  private lastSentAt = 0

  constructor(private readonly deps: PresenceDeps) {
    this.clock = deps.clock ?? systemClock
  }

  async handle(event: PresenceEvent): Promise<void> {
    if (this.disposed) return
    const type = event.type
    const data = event.data ?? {}
    const sessionID = typeof data.sessionID === "string" ? data.sessionID : undefined
    if (!sessionID) return

    switch (type) {
      case "session.created": {
        const state = this.stateFor(sessionID)
        this.applyCreated(state, event)
        return
      }

      case "session.deleted": {
        const state = this.sessions.get(sessionID)
        this.sessions.delete(sessionID)
        if (this.activeSessionID === sessionID) {
          this.activeSessionID = undefined
          this.clearTimers()
          this.publish(null, true)
        }
        state?.tools.clear()
        state?.toolNames.clear()
        return
      }

      case "session.renamed": {
        const state = this.stateFor(sessionID)
        if (typeof data.title === "string") state.title = data.title
        if (this.isActive(state)) this.render()
        return
      }

      case "session.moved": {
        const state = this.stateFor(sessionID, event)
        const directory = isObject(data.location) ? data.location.directory : undefined
        if (typeof directory === "string") state.directory = directory
        if (this.isActive(state)) this.render()
        return
      }

      case "session.model.selected": {
        const state = this.stateFor(sessionID)
        const model = asModelRef(data.model)
        if (model) state.model = model
        if (this.isActive(state)) this.render()
        return
      }

      case "session.agent.selected": {
        const state = this.stateFor(sessionID)
        if (typeof data.agent === "string") state.agent = data.agent
        if (this.isActive(state)) this.render()
        return
      }

      case "session.usage.updated": {
        const state = this.stateFor(sessionID)
        if (isObject(data.tokens)) state.tokens = data.tokens as TokenUsage
        if (typeof data.cost === "number" && Number.isFinite(data.cost)) state.cost = data.cost
        if (this.isActive(state)) this.render()
        return
      }

      case "session.viewed": {
        const state = this.stateFor(sessionID, event)
        await this.ensureMeta(state)
        if (state.child) return
        const alreadyActive = this.activeSessionID === state.id
        if (!alreadyActive) this.setActive(state)
        // Re-viewing a session after the idle timeout should bring its
        // presence back instead of leaving it cleared.
        if (!alreadyActive || this.phase === "idle" || this.phase === "cleared") {
          this.enterIdle(true)
        } else {
          this.render()
        }
        return
      }

      case "session.execution.started": {
        const state = this.stateFor(sessionID, event)
        await this.ensureMeta(state)
        if (state.child) return
        this.setActive(state)
        state.tools.clear()
        state.toolNames.clear()
        state.permissions.clear()
        this.activityStartedAt = event.created ?? this.clock.now()
        this.markBusy("thinking")
        return
      }

      case "session.inbox.delivered": {
        const state = this.stateFor(sessionID, event)
        await this.ensureMeta(state)
        if (state.child) return
        this.setActive(state)
        state.tools.clear()
        state.toolNames.clear()
        state.permissions.clear()
        this.activityStartedAt = this.clock.now()
        this.markBusy("thinking")
        return
      }

      case "session.step.started": {
        const state = this.stateFor(sessionID, event)
        await this.ensureMeta(state)
        if (state.child) return
        const model = asModelRef(data.model)
        if (model) state.model = model
        if (typeof data.agent === "string") state.agent = data.agent
        if (!this.ensureActive(state)) return
        state.tools.clear()
        state.toolNames.clear()
        state.permissions.clear()
        this.markBusy("thinking")
        return
      }

      case "session.step.first-token": {
        const state = this.stateFor(sessionID, event)
        await this.ensureMeta(state)
        if (state.child || !this.ensureActive(state)) return
        this.markBusy("thinking")
        return
      }

      case "session.text.started": {
        const state = this.stateFor(sessionID, event)
        await this.ensureMeta(state)
        if (state.child || !this.ensureActive(state)) return
        this.markBusy("responding")
        return
      }

      case "session.reasoning.started": {
        const state = this.stateFor(sessionID, event)
        await this.ensureMeta(state)
        if (state.child || !this.ensureActive(state)) return
        this.markBusy("thinking")
        return
      }

      case "session.tool.input.started": {
        const state = this.stateFor(sessionID, event)
        await this.ensureMeta(state)
        if (state.child || !this.ensureActive(state)) return
        const id = String(data.id ?? "")
        const name = String(data.name ?? "")
        if (name) state.toolNames.set(id, name)
        this.setTool(state, id, this.toolLabel(name))
        return
      }

      case "session.tool.called": {
        const state = this.stateFor(sessionID, event)
        await this.ensureMeta(state)
        if (state.child || !this.ensureActive(state)) return
        const id = String(data.id ?? "")
        const known = state.toolNames.get(id)
        const fallback = typeof data.name === "string" ? data.name : looksLikeCallID(id) ? "" : id
        this.setTool(state, id, this.toolLabel(known ?? fallback))
        return
      }

      case "session.tool.success":
      case "session.tool.failed": {
        const state = this.stateFor(sessionID, event)
        await this.ensureMeta(state)
        if (state.child || !this.isActive(state)) return
        const id = String(data.id ?? "")
        state.tools.delete(id)
        state.toolNames.delete(id)
        state.lastTool = lastValue(state.tools)
        this.markBusy(state.tools.size > 0 ? "tool" : "thinking")
        return
      }

      case "permission.asked": {
        const state = this.stateFor(sessionID, event)
        await this.ensureMeta(state)
        if (state.child || !this.ensureActive(state)) return
        state.permissions.add(String(data.id ?? "permission"))
        this.markBusy("permission")
        return
      }

      case "permission.replied": {
        const state = this.stateFor(sessionID, event)
        await this.ensureMeta(state)
        if (state.child || !this.isActive(state)) return
        state.permissions.delete(String(data.requestID ?? "permission"))
        this.markBusy(state.permissions.size > 0 ? "permission" : "thinking")
        return
      }

      case "session.compaction.started": {
        const state = this.stateFor(sessionID, event)
        await this.ensureMeta(state)
        if (state.child || !this.ensureActive(state)) return
        this.markBusy("compacting")
        return
      }

      case "session.compaction.ended":
      case "session.compaction.failed": {
        const state = this.stateFor(sessionID, event)
        await this.ensureMeta(state)
        if (state.child || !this.isActive(state)) return
        this.markBusy("thinking")
        return
      }

      case "session.retry.scheduled": {
        const state = this.stateFor(sessionID, event)
        await this.ensureMeta(state)
        if (state.child || !this.ensureActive(state)) return
        this.markBusy("retrying")
        return
      }

      case "session.status": {
        const state = this.stateFor(sessionID, event)
        await this.ensureMeta(state)
        if (state.child) return
        const status = isObject(data.status) ? data.status : undefined
        const kind = typeof status?.type === "string" ? status.type : ""
        if (kind === "idle") {
          if (this.isActive(state)) this.enterIdle(false)
          return
        }
        if (kind === "busy") {
          if (!this.ensureActive(state)) return
          if (this.phase === "idle" || this.phase === "cleared" || this.phase === "failed") {
            this.markBusy("thinking")
          } else {
            this.render()
          }
          return
        }
        if (kind === "retry") {
          if (!this.ensureActive(state)) return
          this.markBusy("retrying")
        }
        return
      }

      case "session.idle": {
        const state = this.stateFor(sessionID, event)
        if (this.isActive(state)) this.enterIdle(false)
        return
      }

      case "session.execution.succeeded": {
        const state = this.stateFor(sessionID, event)
        if (this.isActive(state)) this.enterIdle(false)
        return
      }

      case "session.execution.interrupted": {
        const state = this.stateFor(sessionID, event)
        if (this.isActive(state)) this.enterIdle(false)
        return
      }

      case "session.step.failed":
      case "session.execution.failed": {
        const state = this.stateFor(sessionID, event)
        if (!this.isActive(state)) return
        this.markBusy("failed")
        this.clearFailedTimer()
        this.failedTimer = this.clock.setTimeout(() => {
          this.failedTimer = undefined
          if (this.phase === "failed" && this.activeSessionID === state.id) this.enterIdle(false)
        }, 15_000)
        return
      }

      default:
        return
    }
  }

  dispose(): void {
    this.disposed = true
    this.clearTimers()
    this.sessions.clear()
    this.pending = undefined
    this.pendingKey = undefined
  }

  private stateFor(sessionID: string, event?: PresenceEvent): SessionState {
    let state = this.sessions.get(sessionID)
    if (!state) {
      state = {
        id: sessionID,
        child: false,
        firstSeenAt: this.clock.now(),
        metaLoaded: false,
        tools: new Map(),
        toolNames: new Map(),
        permissions: new Set(),
      }
      const directory = event?.location?.directory
      if (directory) state.directory = directory
      this.sessions.set(sessionID, state)
      this.pruneSessions()
    }
    return state
  }

  private applyCreated(state: SessionState, event: PresenceEvent): void {
    const data = event.data ?? {}
    if (typeof data.title === "string") state.title = data.title
    if (typeof data.agent === "string") state.agent = data.agent
    const model = asModelRef(data.model)
    if (model) state.model = model
    if (typeof data.parentID === "string" && data.parentID.length > 0) state.child = true
    const directory = isObject(data.location) ? data.location.directory : undefined
    if (typeof directory === "string") state.directory = directory
    else if (typeof event.location?.directory === "string") state.directory = event.location.directory
    if (typeof event.created === "number" && Number.isFinite(event.created)) state.createdAt = event.created
    state.metaLoaded = true
  }

  private async ensureMeta(state: SessionState): Promise<void> {
    if (state.metaLoaded) return
    if (state.metaPromise) return state.metaPromise
    state.metaPromise = (async () => {
      try {
        const meta = await this.deps.getSession(state.id)
        if (meta) this.applyMeta(state, meta)
      } catch (error) {
        this.deps.logger.debug("Could not read session details:", error)
      } finally {
        state.metaLoaded = true
        state.metaPromise = undefined
      }
    })()
    return state.metaPromise
  }

  private applyMeta(state: SessionState, meta: SessionMeta): void {
    if (meta.title) state.title = meta.title
    if (meta.directory) state.directory = meta.directory
    if (meta.agent) state.agent = meta.agent
    if (meta.model) state.model = meta.model
    if (meta.parentID) state.child = true
    if (typeof meta.createdAt === "number" && Number.isFinite(meta.createdAt) && meta.createdAt > 0) {
      state.createdAt = meta.createdAt
    }
  }

  private setActive(state: SessionState): void {
    if (this.activeSessionID === state.id) return
    this.activeSessionID = state.id
    this.activityStartedAt = this.clock.now()
    this.clearIdleTimer()
    this.clearFailedTimer()
  }

  private ensureActive(state: SessionState): boolean {
    if (this.activeSessionID === state.id) return true
    if (!this.activeSessionID) {
      this.setActive(state)
      return true
    }
    return false
  }

  private isActive(state: SessionState): boolean {
    return this.activeSessionID === state.id
  }

  private setTool(state: SessionState, id: string, label: string): void {
    const key = id || "tool"
    state.tools.set(key, label)
    state.lastTool = label
    this.markBusy("tool")
  }

  private markBusy(phase: Phase): void {
    this.clearIdleTimer()
    this.clearFailedTimer()
    if (!this.activityStartedAt) this.activityStartedAt = this.clock.now()
    this.phase = phase
    this.render()
  }

  private enterIdle(reset: boolean): void {
    const state = this.activeState()
    if (!state) return
    this.clearFailedTimer()

    if (reset) this.activityStartedAt = this.clock.now()

    if (!reset && (this.phase === "idle" || this.phase === "cleared")) {
      this.render()
      return
    }

    this.phase = "idle"
    state.tools.clear()
    state.toolNames.clear()
    state.permissions.clear()
    state.lastTool = undefined
    this.clearIdleTimer()

    if (!this.deps.config.showIdle) {
      this.phase = "cleared"
      this.publish(null, true)
      return
    }

    this.render()
    if (this.deps.config.idleTimeoutMs > 0) {
      const sessionID = state.id
      this.idleTimer = this.clock.setTimeout(() => {
        this.idleTimer = undefined
        if (this.phase !== "idle" || this.activeSessionID !== sessionID) return
        this.phase = "cleared"
        this.publish(null, true)
      }, this.deps.config.idleTimeoutMs)
    }
  }

  private activeState(): SessionState | undefined {
    return this.activeSessionID ? this.sessions.get(this.activeSessionID) : undefined
  }

  private render(): void {
    const state = this.activeState()
    if (!state) {
      this.publish(null)
      return
    }
    if (state.child) {
      this.activeSessionID = undefined
      this.clearTimers()
      this.publish(null, true)
      return
    }
    if (this.phase === "cleared") {
      this.publish(null)
      return
    }

    const config = this.deps.config
    if (this.phase === "idle" && !config.showIdle) {
      this.phase = "cleared"
      this.publish(null, true)
      return
    }

    const variables: Record<string, string> = {
      activity: this.activityLabel(),
      project: this.projectName(state),
      model: this.deps.resolveModel(state.model) || "OpenCode",
      agent: this.deps.resolveAgent(state.agent),
      session: config.showSessionTitle ? state.title ?? "" : "",
      tokens: formatTokens(state.tokens),
      cost: formatCost(state.cost),
      usage: "",
      opencode: "OpenCode",
      version: this.deps.appVersion,
    }
    variables.usage = [variables.tokens, variables.cost].filter(Boolean).join(" · ")

    const details = renderTemplate(config.detailsTemplate, variables)
    const stateLine = renderTemplate(config.stateTemplate, variables)

    const activity: Activity = { type: ACTIVITY_TYPE_IDS[config.activityType] }
    if (details) activity.details = details
    if (stateLine) activity.state = stateLine

    const startMs = this.timerStart(state)
    if (startMs !== undefined) {
      const start = Math.floor(Math.min(startMs, this.clock.now()) / 1000)
      if (start > 0) activity.timestamps = { start }
    }

    if (config.largeImageKey) {
      activity.assets = {
        large_image: config.largeImageKey,
        large_text: clamp(config.largeImageText, 128),
      }
      if (config.smallImageKey) {
        activity.assets.small_image = config.smallImageKey
        activity.assets.small_text = clamp(config.smallImageText, 128)
      }
    }

    if (config.buttons.length > 0) {
      activity.buttons = config.buttons.map((button: ActivityButton) => ({ ...button }))
    }

    this.publish(activity)
  }

  private activityLabel(): string {
    switch (this.phase) {
      case "thinking":
        return "Thinking"
      case "responding":
        return "Writing a response"
      case "tool":
        return this.activeState()?.lastTool ?? "Working"
      case "permission":
        return "Waiting for permission"
      case "compacting":
        return "Compacting context"
      case "retrying":
        return "Retrying"
      case "failed":
        return "Task failed"
      case "idle":
        return this.deps.config.idleActivity
      default:
        return "Working"
    }
  }

  private projectName(state: SessionState): string {
    const config = this.deps.config
    if (!config.showProject) return config.hiddenProjectLabel
    if (config.projectLabel) return config.projectLabel
    const directory = state.directory ?? this.deps.location
    return basename(directory) || "OpenCode"
  }

  private timerStart(state: SessionState): number | undefined {
    const config = this.deps.config
    if (config.timer === "off") return undefined
    if (config.timer === "activity") return this.activityStartedAt ?? state.firstSeenAt
    return state.createdAt ?? state.firstSeenAt
  }

  private toolLabel(name: string): string {
    if (!name) return "Using a tool"
    const exact = this.deps.config.toolLabels[name]
    if (exact) return exact
    const base = name.split(/[.:/]/).pop() ?? name
    const mapped = this.deps.config.toolLabels[base] ?? this.deps.config.toolLabels[base.toLowerCase()]
    if (mapped) return mapped
    const text = base.replace(/[_-]+/g, " ").trim()
    return text ? `Using ${text}` : "Using a tool"
  }

  private publish(activity: Activity | null, immediate = false): void {
    if (this.disposed) return
    const key = activity ? JSON.stringify(activity) : "null"
    if (key === this.lastSentKey) {
      this.pending = undefined
      this.pendingKey = undefined
      this.clearUpdateTimer()
      return
    }
    if (key === this.pendingKey) {
      if (immediate) this.flush()
      return
    }
    this.pending = activity
    this.pendingKey = key
    if (immediate) {
      this.flush()
      return
    }
    this.flushSoon()
  }

  private flushSoon(): void {
    if (this.updateTimer) return
    const wait = Math.max(0, this.lastSentAt + this.deps.config.minUpdateIntervalMs - this.clock.now())
    if (wait === 0) {
      this.flush()
      return
    }
    this.updateTimer = this.clock.setTimeout(() => {
      this.updateTimer = undefined
      this.flush()
    }, wait)
  }

  private flush(): void {
    this.clearUpdateTimer()
    if (this.pendingKey === undefined) return
    if (this.pendingKey === this.lastSentKey) {
      this.pending = undefined
      this.pendingKey = undefined
      return
    }
    this.lastSentAt = this.clock.now()
    this.lastSentKey = this.pendingKey
    const activity = this.pending
    this.pending = undefined
    this.pendingKey = undefined
    if (activity === undefined) return
    this.deps.client.update(activity)
  }

  private clearUpdateTimer(): void {
    if (this.updateTimer === undefined) return
    this.clock.clearTimeout(this.updateTimer)
    this.updateTimer = undefined
  }

  private clearIdleTimer(): void {
    if (this.idleTimer === undefined) return
    this.clock.clearTimeout(this.idleTimer)
    this.idleTimer = undefined
  }

  private clearFailedTimer(): void {
    if (this.failedTimer === undefined) return
    this.clock.clearTimeout(this.failedTimer)
    this.failedTimer = undefined
  }

  private clearTimers(): void {
    this.clearUpdateTimer()
    this.clearIdleTimer()
    this.clearFailedTimer()
  }

  private pruneSessions(): void {
    if (this.sessions.size <= 200) return
    const candidates = [...this.sessions.values()]
      .filter((state) => state.id !== this.activeSessionID && !state.metaPromise)
      .sort((a, b) => a.firstSeenAt - b.firstSeenAt)
    for (const state of candidates.slice(0, Math.max(0, this.sessions.size - 200))) {
      this.sessions.delete(state.id)
    }
  }
}

function renderTemplate(template: string, variables: Record<string, string>): string | undefined {
  const replaced = template.replace(/\{(\w+)\}/g, (_, key: string) => variables[key] ?? "")
  const parts = replaced
    .split("·")
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter(Boolean)
  const text = parts.join(" · ")
  return text ? clamp(text, 128) : undefined
}

function clamp(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}

function formatTokens(tokens: TokenUsage | undefined): string {
  if (!tokens) return ""
  const total =
    (Number(tokens.input) || 0) +
    (Number(tokens.output) || 0) +
    (Number(tokens.reasoning) || 0) +
    (Number(tokens.cache?.read) || 0) +
    (Number(tokens.cache?.write) || 0)
  if (total <= 0) return ""
  return `${compactNumber(total)} tokens`
}

function compactNumber(value: number): string {
  if (value < 1_000) return String(Math.round(value))
  if (value < 1_000_000) {
    const n = value / 1_000
    return `${n >= 100 ? Math.round(n) : n.toFixed(1).replace(/\.0$/, "")}k`
  }
  const n = value / 1_000_000
  return `${n >= 100 ? Math.round(n) : n.toFixed(1).replace(/\.0$/, "")}M`
}

function formatCost(cost: number | undefined): string {
  if (typeof cost !== "number" || !Number.isFinite(cost) || cost <= 0) return ""
  return `$${cost < 0.01 ? cost.toFixed(4) : cost.toFixed(2)}`
}

function lastValue(map: Map<string, string>): string | undefined {
  let last: string | undefined
  for (const value of map.values()) last = value
  return last
}

function asModelRef(value: unknown): ModelRef | undefined {
  if (!isObject(value)) return undefined
  if (typeof value.providerID !== "string" || typeof value.id !== "string") return undefined
  return { providerID: value.providerID, id: value.id, variant: typeof value.variant === "string" ? value.variant : undefined }
}

function looksLikeCallID(id: string): boolean {
  return /^(call_|toolu_|tool_|fc_|functions\.)/i.test(id) || id.length > 48
}

function isObject(value: unknown): value is Record<string, any> {
  return typeof value === "object" && value !== null
}
