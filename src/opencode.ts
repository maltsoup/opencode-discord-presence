import type { ModelRef, PresenceEvent } from "./types.js"

/**
 * Structural subset of the OpenCode V2 plugin context that this plugin uses.
 * Keeping it local means the plugin has no runtime dependencies and can be
 * dropped into `.opencode/plugins/` or referenced by path.
 */
export interface PluginContext {
  readonly app: {
    readonly name: string
    readonly version: string
    readonly channel: string
  }
  readonly location: {
    readonly directory: string
  }
  readonly options: Readonly<Record<string, any>>
  readonly event: {
    subscribe(options?: {
      types?: readonly string[]
      signal?: AbortSignal
    }): AsyncIterable<PresenceEvent>
  }
  readonly model: {
    list(): Promise<ModelListResult>
  }
  readonly agent: {
    list(): Promise<AgentListResult>
  }
  readonly session: {
    get(input: { sessionID: string }): Promise<SessionInfo>
  }
}

export interface ModelInfo {
  id: string
  modelID?: string
  providerID: string
  name: string
}

export interface AgentInfo {
  id: string
  name?: string
}

/** The V2 list APIs wrap their arrays in a `data` field. */
export interface ModelListResult {
  data: readonly ModelInfo[]
}

export interface AgentListResult {
  data: readonly AgentInfo[]
}

export interface SessionInfo {
  title?: string
  location?: { directory?: string }
  agent?: string
  model?: ModelRef
  parentID?: string
  time?: { created?: number }
}
