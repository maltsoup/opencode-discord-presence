/**
 * Shared types. These mirror the small subset of the OpenCode V2 plugin API
 * and the Discord Rich Presence wire format that this plugin uses.
 */

export interface ModelRef {
  providerID: string
  id: string
  variant?: string
}

export interface TokenUsage {
  input: number
  output: number
  reasoning?: number
  cache?: { read?: number; write?: number }
}

export interface SessionMeta {
  title?: string
  directory?: string
  agent?: string
  model?: ModelRef
  parentID?: string
  /** Milliseconds since the epoch. */
  createdAt?: number
}

/** https://discord.com/developers/docs/rich-presence/how-to#updating-presence */
export interface ActivityAssets {
  large_image?: string
  large_text?: string
  small_image?: string
  small_text?: string
}

export interface ActivityButton {
  label: string
  url: string
}

export interface Activity {
  name?: string
  type?: number
  details?: string
  state?: string
  timestamps?: { start?: number; end?: number }
  assets?: ActivityAssets
  buttons?: ActivityButton[]
}

export interface Logger {
  debug(...args: unknown[]): void
  info(...args: unknown[]): void
  warn(...args: unknown[]): void
  error(...args: unknown[]): void
}

/**
 * Loose shape of a V2 event. The real union lives in @opencode/client; using a
 * structural subset here keeps the plugin installable without extra packages.
 */
export interface PresenceEvent {
  type: string
  created?: number
  location?: { directory?: string }
  data?: Record<string, any>
}

export interface Clock {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}
