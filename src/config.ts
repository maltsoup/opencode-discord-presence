import type { ActivityButton } from "./types.js"

/**
 * A community-run Discord application named "OpenCode". It is public by
 * design and exists so plugins like this one work without asking every user to
 * create their own application. It is not an official OpenCode app.
 *
 * Set `clientId` (or OPENCODE_DISCORD_CLIENT_ID) to use your own application
 * and get your own name, icon, and art assets.
 */
export const COMMUNITY_CLIENT_ID = "1576225438995316886"

export type TimerMode = "session" | "activity" | "off"
export type ActivityType = "playing" | "listening" | "watching" | "competing"

export interface Config {
  enabled: boolean
  clientId: string | null
  error?: string
  debug: boolean

  showProject: boolean
  projectLabel?: string
  hiddenProjectLabel: string
  showSessionTitle: boolean

  detailsTemplate: string
  stateTemplate: string
  idleActivity: string
  showIdle: boolean
  idleTimeoutMs: number
  minUpdateIntervalMs: number
  timer: TimerMode
  activityType: ActivityType

  largeImageKey?: string
  largeImageText: string
  smallImageKey?: string
  smallImageText: string

  buttons: ActivityButton[]
  toolLabels: Record<string, string>
  socketPath?: string
  warnings: string[]
}

export const DEFAULT_TOOL_LABELS: Record<string, string> = {
  bash: "Running a command",
  shell: "Running a command",
  edit: "Editing files",
  write: "Writing files",
  patch: "Editing files",
  read: "Reading files",
  grep: "Searching the code",
  glob: "Searching the code",
  list: "Exploring files",
  webfetch: "Browsing the web",
  websearch: "Searching the web",
  task: "Delegating to an agent",
  subagent: "Delegating to an agent",
  todowrite: "Updating the plan",
  todoread: "Checking the plan",
  question: "Waiting for your input",
  skill: "Loading a skill",
  codemode: "Running code",
  "session-interrupt": "Stopping the task",
}

const DEFAULT_BUTTONS: ActivityButton[] = [{ label: "OpenCode", url: "https://opencode.ai" }]

export function resolveConfig(
  options: Readonly<Record<string, any>> = {},
  env: Readonly<Record<string, string | undefined>> = process.env,
  appVersion = "unknown",
): Config {
  const warnings: string[] = []

  const enabled = booleanOption(options.enabled) ?? !isFalse(env.OPENCODE_DISCORD_ENABLED)

  let clientId: string | null
  if (options.clientId === false || options.clientId === null) {
    clientId = null
  } else if (typeof options.clientId === "string") {
    clientId = options.clientId.trim() || null
  } else if (env.OPENCODE_DISCORD_CLIENT_ID !== undefined) {
    clientId = env.OPENCODE_DISCORD_CLIENT_ID.trim() || null
  } else {
    clientId = COMMUNITY_CLIENT_ID
  }

  let error: string | undefined
  if (clientId && !/^\d{17,20}$/.test(clientId)) {
    error =
      `Invalid Discord application ID "${clientId}". ` +
      "It must be the 17–20 digit Application ID from https://discord.com/developers/applications."
    clientId = null
  }

  const debug = booleanOption(options.debug) ?? isTrue(env.OPENCODE_DISCORD_DEBUG)
  const showProject = booleanOption(options.showProject) ?? true
  const projectLabel = stringOption(options.projectLabel)
  const hiddenProjectLabel = stringOption(options.hiddenProjectLabel) ?? "a project"
  const showSessionTitle = booleanOption(options.showSessionTitle) ?? false

  const detailsTemplate = stringOption(options.detailsTemplate) ?? "{activity} · {project}"
  const stateTemplate = stringOption(options.stateTemplate) ?? "{model} · {agent}"
  const idleActivity = stringOption(options.idleActivity) ?? "Idle"
  const showIdle = booleanOption(options.showIdle) ?? true
  const idleTimeoutMs = numberOption(options.idleTimeoutMs, 5 * 60_000, 0, 24 * 60 * 60_000)
  const minUpdateIntervalMs = numberOption(options.minUpdateIntervalMs, 5_000, 1_000, 60_000)

  const timer = oneOf(options.timer, ["session", "activity", "off"] as const) ?? "session"
  const activityType =
    oneOf(options.activityType, ["playing", "listening", "watching", "competing"] as const) ?? "playing"

  const largeImageKey = stringOption(options.largeImageKey)
  const smallImageKey = stringOption(options.smallImageKey)
  const defaultLargeText = appVersion && appVersion !== "unknown" ? `OpenCode ${appVersion}` : "OpenCode"
  const largeImageText = stringOption(options.largeImageText) ?? defaultLargeText
  const smallImageText = stringOption(options.smallImageText) ?? "OpenCode"

  const buttons = parseButtons(options.buttons, warnings)

  const toolLabels: Record<string, string> = { ...DEFAULT_TOOL_LABELS }
  if (options.toolLabels && typeof options.toolLabels === "object" && !Array.isArray(options.toolLabels)) {
    for (const [key, value] of Object.entries(options.toolLabels)) {
      if (typeof value !== "string") continue
      const label = value.trim()
      if (key.trim() && label) toolLabels[key.trim()] = label
    }
  }

  const socketPath = stringOption(options.socketPath) ?? stringOption(env.OPENCODE_DISCORD_SOCKET)

  return {
    enabled,
    clientId,
    error,
    debug,
    showProject,
    projectLabel,
    hiddenProjectLabel,
    showSessionTitle,
    detailsTemplate,
    stateTemplate,
    idleActivity,
    showIdle,
    idleTimeoutMs,
    minUpdateIntervalMs,
    timer,
    activityType,
    largeImageKey,
    largeImageText,
    smallImageKey,
    smallImageText,
    buttons,
    toolLabels,
    socketPath,
    warnings,
  }
}

export const ACTIVITY_TYPE_IDS: Record<ActivityType, number> = {
  playing: 0,
  listening: 2,
  watching: 3,
  competing: 5,
}

function parseButtons(value: unknown, warnings: string[]): ActivityButton[] {
  if (value === undefined) return DEFAULT_BUTTONS
  if (value === false || value === null) return []
  if (!Array.isArray(value)) {
    warnings.push("`buttons` must be an array of { label, url } objects; using the default button.")
    return DEFAULT_BUTTONS
  }

  const buttons: ActivityButton[] = []
  for (const entry of value) {
    if (buttons.length >= 2) {
      warnings.push("Discord allows at most two presence buttons; extra buttons were ignored.")
      break
    }
    if (!entry || typeof entry !== "object") continue
    const raw = entry as { label?: unknown; url?: unknown }
    if (typeof raw.label !== "string" || typeof raw.url !== "string") continue
    const label = raw.label.trim().slice(0, 32)
    const url = raw.url.trim()
    if (!label || url.length > 512) continue
    try {
      const parsed = new URL(url)
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") continue
    } catch {
      continue
    }
    buttons.push({ label, url })
  }
  return buttons
}

function stringOption(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  return value.trim()
}

function booleanOption(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined
}

function numberOption(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

function oneOf<const T extends readonly string[]>(value: unknown, allowed: T): T[number] | undefined {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T[number])
    : undefined
}

function isTrue(value: string | undefined): boolean {
  return value === "1" || value?.toLowerCase() === "true" || value?.toLowerCase() === "yes"
}

function isFalse(value: string | undefined): boolean {
  return value === "0" || value?.toLowerCase() === "false" || value?.toLowerCase() === "no"
}
