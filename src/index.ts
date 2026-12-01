import { resolveConfig } from "./config.js"
import { DiscordIpcClient } from "./discord.js"
import { Presence } from "./presence.js"
import type { PluginContext } from "./opencode.js"
import type { Logger, ModelRef, PresenceEvent, SessionMeta } from "./types.js"

const PLUGIN_ID = "opencode-discord-presence"

const EVENT_TYPES = [
  "model.updated",
  "agent.updated",
  "session.created",
  "session.viewed",
  "session.renamed",
  "session.moved",
  "session.deleted",
  "session.idle",
  "session.status",
  "session.inbox.delivered",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.step.started",
  "session.step.first-token",
  "session.step.failed",
  "session.text.started",
  "session.reasoning.started",
  "session.tool.input.started",
  "session.tool.called",
  "session.tool.success",
  "session.tool.failed",
  "session.compaction.started",
  "session.compaction.ended",
  "session.compaction.failed",
  "session.retry.scheduled",
  "session.model.selected",
  "session.agent.selected",
  "session.usage.updated",
  "permission.asked",
  "permission.replied",
] as const

export default {
  id: PLUGIN_ID,
  async setup(ctx: PluginContext) {
    const options = ctx.options ?? {}
    const config = resolveConfig(options, process.env, ctx.app?.version ?? "unknown")
    const logger = createLogger(config.debug)

    for (const warning of config.warnings) logger.warn(warning)

    if (config.error) {
      logger.error(config.error)
      return
    }
    if (!config.enabled) {
      logger.debug("Discord presence is disabled by configuration.")
      return
    }
    if (!config.clientId) {
      logger.info("Discord presence is disabled because no Discord application ID is configured.")
      return
    }

    const models = new Map<string, string>()
    const agents = new Map<string, string>()

    const refreshModels = async () => {
      try {
        const result = await ctx.model.list()
        models.clear()
        for (const model of result.data) {
          if (!model || typeof model.providerID !== "string" || typeof model.name !== "string") continue
          if (typeof model.id === "string") models.set(`${model.providerID}/${model.id}`, model.name)
          if (typeof model.modelID === "string") {
            models.set(`${model.providerID}/${model.modelID}`, model.name)
          }
        }
      } catch (error) {
        logger.debug("Could not load model names:", error)
      }
    }

    const refreshAgents = async () => {
      try {
        const result = await ctx.agent.list()
        agents.clear()
        for (const agent of result.data) {
          if (!agent || typeof agent.id !== "string") continue
          if (typeof agent.name === "string" && agent.name.trim()) agents.set(agent.id, agent.name.trim())
        }
      } catch (error) {
        logger.debug("Could not load agent names:", error)
      }
    }

    await Promise.allSettled([refreshModels(), refreshAgents()])
    // Providers may still be initializing when the plugin loads, so refresh
    // once more after startup and whenever the registries change.
    const lateRefresh = setTimeout(() => {
      void refreshModels()
      void refreshAgents()
    }, 3_000)
    lateRefresh.unref?.()

    const getSession = async (sessionID: string): Promise<SessionMeta | undefined> => {
      try {
        const session = await ctx.session.get({ sessionID })
        return {
          title: session.title,
          directory: session.location?.directory,
          agent: session.agent,
          model: session.model,
          parentID: session.parentID,
          createdAt: session.time?.created,
        }
      } catch (error) {
        logger.debug("Could not load session details:", error)
        return undefined
      }
    }

    const client = new DiscordIpcClient({
      clientId: config.clientId,
      logger,
      socketPath: config.socketPath,
    })

    const presence = new Presence({
      config,
      client,
      logger,
      location: ctx.location?.directory ?? process.cwd(),
      appVersion: ctx.app?.version ?? "unknown",
      resolveModel: (ref) => resolveModelName(models, ref),
      resolveAgent: (id) => resolveAgentName(agents, id),
      getSession,
    })

    client.start()

    const controller = new AbortController()
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({ types: EVENT_TYPES, signal: controller.signal })) {
          try {
            if (event.type === "model.updated") {
              void refreshModels()
              continue
            }
            if (event.type === "agent.updated") {
              void refreshAgents()
              continue
            }
            await presence.handle(event as PresenceEvent)
          } catch (error) {
            logger.debug("Failed to handle an OpenCode event:", error)
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) logger.error("OpenCode event stream failed:", error)
      }
    })()

    logger.debug(`Enabled in ${ctx.location?.directory ?? process.cwd()}.`)
    return () => {
      clearTimeout(lateRefresh)
      controller.abort()
      presence.dispose()
      client.stop()
    }
  },
}

function resolveModelName(models: Map<string, string>, ref: ModelRef | undefined): string {
  if (!ref) return ""
  return models.get(`${ref.providerID}/${ref.id}`) ?? ref.id
}

function resolveAgentName(agents: Map<string, string>, id: string | undefined): string {
  if (!id) return ""
  const known = agents.get(id)
  if (known) return known
  return id
    .replace(/[-_]+/g, " ")
    .split(" ")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ")
}

function createLogger(debug: boolean): Logger {
  const prefix = "[discord-presence]"
  return {
    debug: (...args) => {
      if (debug) console.debug(prefix, ...args)
    },
    info: (...args) => console.log(prefix, ...args),
    warn: (...args) => console.warn(prefix, ...args),
    error: (...args) => console.error(prefix, ...args),
  }
}
