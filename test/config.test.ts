import { describe, expect, test } from "bun:test"
import { COMMUNITY_CLIENT_ID, resolveConfig } from "../src/config.js"

describe("resolveConfig", () => {
  test("uses the community app and safe defaults", () => {
    const config = resolveConfig({}, {}, "2.4.3")
    expect(config.clientId).toBe(COMMUNITY_CLIENT_ID)
    expect(config.enabled).toBe(true)
    expect(config.showProject).toBe(true)
    expect(config.showSessionTitle).toBe(false)
    expect(config.detailsTemplate).toBe("{activity} · {project}")
    expect(config.stateTemplate).toBe("{model} · {agent}")
    expect(config.timer).toBe("session")
    expect(config.activityType).toBe("playing")
    expect(config.buttons).toHaveLength(1)
    expect(config.error).toBeUndefined()
  })

  test("prefers explicit options, then the environment", () => {
    expect(resolveConfig({ clientId: "123456789012345678" }, { OPENCODE_DISCORD_CLIENT_ID: "987654321098765432" }).clientId).toBe(
      "123456789012345678",
    )
    expect(resolveConfig({}, { OPENCODE_DISCORD_CLIENT_ID: "987654321098765432" }).clientId).toBe(
      "987654321098765432",
    )
  })

  test("allows explicitly disabling the app id or plugin", () => {
    expect(resolveConfig({ clientId: "" }, {}).clientId).toBeNull()
    expect(resolveConfig({ clientId: false }, {}).clientId).toBeNull()
    expect(resolveConfig({ enabled: false }, {}).enabled).toBe(false)
    expect(resolveConfig({}, { OPENCODE_DISCORD_ENABLED: "false" }).enabled).toBe(false)
  })

  test("reports an invalid app id", () => {
    const config = resolveConfig({ clientId: "not-an-id" }, {})
    expect(config.clientId).toBeNull()
    expect(config.error).toContain("Invalid Discord application ID")
  })

  test("filters invalid and excess buttons", () => {
    const config = resolveConfig(
      {
        buttons: [
          { label: "One", url: "https://example.com" },
          { label: "Two", url: "javascript:alert(1)" },
          { label: "Three", url: "https://example.org" },
          { label: "Four", url: "https://example.net" },
        ],
      },
      {},
    )
    expect(config.buttons).toEqual([
      { label: "One", url: "https://example.com" },
      { label: "Three", url: "https://example.org" },
    ])
    expect(config.warnings.some((warning) => warning.includes("at most two"))).toBe(true)
  })

  test("merges custom tool labels over the defaults", () => {
    const config = resolveConfig(
      { toolLabels: { bash: "Compiling", my_tool: "Doing my thing" } },
      {},
    )
    expect(config.toolLabels.bash).toBe("Compiling")
    expect(config.toolLabels.my_tool).toBe("Doing my thing")
    expect(config.toolLabels.read).toBe("Reading files")
  })

  test("clamps numeric settings", () => {
    const config = resolveConfig(
      { idleTimeoutMs: -1, minUpdateIntervalMs: 1 },
      {},
    )
    expect(config.idleTimeoutMs).toBe(0)
    expect(config.minUpdateIntervalMs).toBe(1_000)
  })
})
