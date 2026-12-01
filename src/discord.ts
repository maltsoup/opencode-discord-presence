import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { createConnection, type Socket } from "node:net"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import type { Activity, Logger } from "./types.js"

const OP_HANDSHAKE = 0
const OP_FRAME = 1
const OP_CLOSE = 2
const OP_PING = 3
const OP_PONG = 4

const DEFAULT_MAX_PAYLOAD = 1024 * 1024

export interface DecodedFrame {
  op: number
  payload: any
}

/** Length-prefixed Discord IPC frames: uint32 opcode + uint32 length, little-endian. */
export function encodeFrame(op: number, payload: unknown): Buffer {
  const json = Buffer.from(JSON.stringify(payload), "utf8")
  const frame = Buffer.allocUnsafe(8 + json.length)
  frame.writeUInt32LE(op, 0)
  frame.writeUInt32LE(json.length, 4)
  json.copy(frame, 8)
  return frame
}

export class FrameDecoder {
  private buffer = Buffer.alloc(0)

  constructor(private readonly maxPayloadBytes = DEFAULT_MAX_PAYLOAD) {}

  push(chunk: Buffer): DecodedFrame[] {
    this.buffer = this.buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buffer, chunk])
    const frames: DecodedFrame[] = []

    while (this.buffer.length >= 8) {
      const op = this.buffer.readUInt32LE(0)
      const length = this.buffer.readUInt32LE(4)
      if (length > this.maxPayloadBytes) {
        throw new Error(`Discord IPC frame is too large (${length} bytes)`)
      }
      if (this.buffer.length < 8 + length) break

      const raw = this.buffer.subarray(8, 8 + length).toString("utf8")
      this.buffer = this.buffer.subarray(8 + length)

      let payload: any = null
      if (raw.length > 0) {
        try {
          payload = JSON.parse(raw)
        } catch {
          throw new Error("Discord IPC frame contained invalid JSON")
        }
      }
      frames.push({ op, payload })
    }

    return frames
  }

  reset(): void {
    this.buffer = Buffer.alloc(0)
  }
}

export interface DiscordIpcOptions {
  clientId: string
  logger: Logger
  socketPath?: string
  connectTimeoutMs?: number
  handshakeTimeoutMs?: number
  reconnectBaseMs?: number
  reconnectMaxMs?: number
  onReady?: () => void
  onFatal?: (message: string) => void
}

/**
 * Minimal Discord RPC client. It speaks the local IPC protocol directly, so it
 * works in Bun and Node without native dependencies, and reconnects when the
 * Discord client starts after OpenCode.
 */
export class DiscordIpcClient {
  private readonly logger: Logger
  private readonly decoder = new FrameDecoder()
  private readonly connectTimeoutMs: number
  private readonly handshakeTimeoutMs: number
  private readonly reconnectBaseMs: number
  private readonly reconnectMaxMs: number

  private socket: Socket | undefined
  private socketPathUsed: string | undefined
  private running = false
  private connecting = false
  private ready = false
  private fatal = false
  private bufferError = false
  private reconnectAttempt = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  private handshakeTimer: ReturnType<typeof setTimeout> | undefined
  private lastActivity: Activity | null | undefined

  constructor(private readonly options: DiscordIpcOptions) {
    this.logger = options.logger
    this.connectTimeoutMs = options.connectTimeoutMs ?? 1_500
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? 10_000
    this.reconnectBaseMs = options.reconnectBaseMs ?? 1_000
    this.reconnectMaxMs = options.reconnectMaxMs ?? 30_000
  }

  get isReady(): boolean {
    return this.ready
  }

  get hasFatalError(): boolean {
    return this.fatal
  }

  start(): void {
    if (this.running) return
    this.running = true
    this.fatal = false
    this.reconnectAttempt = 0
    void this.tryConnect()
  }

  stop(): void {
    // Best-effort clear before closing; Discord also clears presence when the
    // IPC connection goes away.
    if (this.running && this.ready) this.sendActivity(null)
    this.running = false
    this.ready = false
    this.connecting = false
    this.clearReconnectTimer()
    this.clearHandshakeTimer()

    const socket = this.socket
    this.socket = undefined
    this.decoder.reset()
    if (socket && !socket.destroyed) {
      socket.end()
      const timer = setTimeout(() => socket.destroy(), 250)
      unref(timer)
    }
  }

  /** Store the latest activity and send it now when connected. */
  update(activity: Activity | null): void {
    this.lastActivity = activity
    if (this.ready) this.sendActivity(activity)
  }

  private async tryConnect(): Promise<void> {
    if (!this.running || this.connecting || this.fatal) return
    this.connecting = true

    const socket = await this.openFirstSocket()
    if (!this.running) {
      socket?.destroy()
      this.connecting = false
      return
    }
    if (!socket) {
      this.connecting = false
      this.scheduleReconnect("Discord is not running")
      return
    }

    this.socket = socket
    this.attachSocket(socket)
    this.sendFrame(OP_HANDSHAKE, { v: 1, client_id: this.options.clientId })
    this.clearHandshakeTimer()
    this.handshakeTimer = setTimeout(() => {
      this.logger.error("Discord accepted the IPC connection but did not complete the handshake.")
      socket.destroy()
    }, this.handshakeTimeoutMs)
    unref(this.handshakeTimer)
  }

  private async openFirstSocket(): Promise<Socket | undefined> {
    for (const path of this.candidatePaths()) {
      try {
        const socket = await openSocket(path, this.connectTimeoutMs)
        this.socketPathUsed = path
        this.logger.debug("Connected to Discord IPC socket", path)
        return socket
      } catch (error) {
        this.logger.debug("Discord IPC socket unavailable", path, errorMessage(error))
      }
    }
    return undefined
  }

  private attachSocket(socket: Socket): void {
    socket.setNoDelay?.(true)
    socket.on("data", (chunk: Buffer) => this.onData(chunk))
    socket.on("error", (error: Error) => this.logger.debug("Discord IPC socket error:", errorMessage(error)))
    socket.on("close", () => this.onClose(socket))
  }

  private onData(chunk: Buffer): void {
    let frames: DecodedFrame[]
    try {
      frames = this.decoder.push(chunk)
    } catch (error) {
      this.logger.warn("Discord IPC protocol error:", errorMessage(error))
      this.bufferError = true
      this.socket?.destroy()
      return
    }

    for (const frame of frames) this.onFrame(frame)
  }

  private onFrame(frame: DecodedFrame): void {
    if (frame.op === OP_PING) {
      this.sendFrame(OP_PONG, frame.payload)
      return
    }
    if (frame.op === OP_CLOSE) {
      this.socket?.destroy()
      return
    }
    if (frame.op !== OP_FRAME && frame.op !== OP_HANDSHAKE) return

    const payload = frame.payload ?? {}
    const event = payload.evt

    if (event === "READY") {
      this.onReady()
      return
    }
    if (event === "ERROR") {
      this.onDiscordError(payload)
      return
    }
    if (event === "CLOSE") {
      this.socket?.destroy()
      return
    }

    if (this.options.logger && payload.cmd) {
      this.logger.debug("Discord response", payload.cmd, event ?? "")
    }
  }

  private onReady(): void {
    this.clearHandshakeTimer()
    this.ready = true
    this.connecting = false
    this.bufferError = false
    this.reconnectAttempt = 0
    this.logger.info(
      `Connected to Discord${this.socketPathUsed ? ` via ${this.socketPathUsed}` : ""}.`,
    )
    if (this.lastActivity !== undefined) this.sendActivity(this.lastActivity)
    this.options.onReady?.()
  }

  private onDiscordError(payload: any): void {
    const data = payload?.data ?? payload
    const code = Number(data?.code ?? 0)
    const message = String(data?.message ?? payload?.message ?? "Unknown Discord error")

    if (!this.ready) {
      this.clearHandshakeTimer()
      this.connecting = false
      const fatal = [4000, 4001, 4002, 4003, 4004].includes(code)
      if (fatal) {
        this.running = false
        this.fatal = true
        this.clearReconnectTimer()
        const help =
          code === 4000
            ? " Check the Discord application ID and make sure the application exists."
            : " This usually means the presence payload or command was rejected by Discord."
        this.logger.error(`Discord rejected the connection: ${message} (code ${code}).${help}`)
        this.socket?.destroy()
        this.options.onFatal?.(message)
      } else {
        this.logger.warn(`Discord IPC error during handshake: ${message}${code ? ` (code ${code})` : ""}`)
        this.socket?.destroy()
      }
      return
    }

    this.logger.warn(`Discord rejected the presence update: ${message}${code ? ` (code ${code})` : ""}`)
  }

  private onClose(socket: Socket): void {
    if (this.socket !== socket) return
    this.socket = undefined
    this.socketPathUsed = undefined
    this.ready = false
    this.connecting = false
    this.clearHandshakeTimer()
    this.decoder.reset()

    if (this.bufferError) {
      this.bufferError = false
      this.logger.warn("Closing the Discord IPC connection after a protocol error.")
    }
    if (this.running) this.scheduleReconnect("discord ipc closed")
  }

  private sendActivity(activity: Activity | null): void {
    const nonce = randomUUID()
    const ok = this.sendFrame(OP_FRAME, {
      cmd: "SET_ACTIVITY",
      args: { pid: process.pid, activity },
      nonce,
    })
    if (!ok) this.socket?.destroy()
  }

  private sendFrame(op: number, payload: unknown): boolean {
    const socket = this.socket
    if (!socket || socket.destroyed || !socket.writable) return false
    try {
      socket.write(encodeFrame(op, payload))
      return true
    } catch (error) {
      this.logger.debug("Failed to write to Discord IPC:", errorMessage(error))
      return false
    }
  }

  private scheduleReconnect(reason: string): void {
    if (!this.running || this.fatal || this.reconnectTimer) return
    const delay =
      Math.min(this.reconnectMaxMs, this.reconnectBaseMs * 2 ** Math.min(this.reconnectAttempt, 5)) +
      Math.floor(Math.random() * 250)
    this.reconnectAttempt++
    this.logger.debug(`Discord not available (${reason}); retrying in ${Math.round(delay)}ms.`)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      void this.tryConnect()
    }, delay)
    unref(this.reconnectTimer)
  }

  private clearReconnectTimer(): void {
    if (!this.reconnectTimer) return
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = undefined
  }

  private clearHandshakeTimer(): void {
    if (!this.handshakeTimer) return
    clearTimeout(this.handshakeTimer)
    this.handshakeTimer = undefined
  }

  private candidatePaths(): string[] {
    if (this.options.socketPath) return [this.options.socketPath]

    if (process.platform === "win32") {
      // Named pipes are not files, so they cannot be checked with existsSync.
      return Array.from({ length: 10 }, (_, i) => `\\\\?\\pipe\\discord-ipc-${i}`)
    }

    const roots = new Set<string>()
    const addRoot = (dir: string | undefined) => {
      if (dir && dir.length > 0) roots.add(dir)
    }
    addRoot(process.env.XDG_RUNTIME_DIR)
    if (typeof process.getuid === "function") addRoot(`/run/user/${process.getuid()}`)
    addRoot(process.env.TMPDIR)
    addRoot(process.env.TMP)
    addRoot(process.env.TEMP)
    addRoot(tmpdir())
    addRoot("/tmp")

    const prefixes = [
      "",
      "app/com.discordapp.Discord",
      "app/com.discordapp.DiscordCanary",
      "app/com.discordapp.DiscordPTB",
      "app/dev.vencord.Vesktop",
      "app/io.github.spacingbat3.webcord",
      "snap.discord",
      "snap.discord-canary",
      "snap.vesktop",
      ".flatpak/com.discordapp.Discord",
    ]

    const paths: string[] = []
    for (const root of roots) {
      for (const prefix of prefixes) {
        for (let i = 0; i < 10; i++) {
          paths.push(join(root, prefix, `discord-ipc-${i}`))
        }
      }
    }

    if (process.platform === "darwin") {
      const support = join(homedir(), "Library", "Application Support", "discord")
      for (let i = 0; i < 10; i++) paths.push(join(support, `discord-ipc-${i}`))
    }

    return [...new Set(paths)].filter((path) => existsSync(path))
  }
}

function openSocket(path: string, timeoutMs: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ path })
    let settled = false

    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.off("error", onError)
      if (error) {
        socket.destroy()
        reject(error)
      } else {
        resolve(socket)
      }
    }

    const onError = (error: Error) => finish(error)
    const timer = setTimeout(() => finish(new Error(`Timed out connecting to ${path}`)), timeoutMs)
    unref(timer)

    socket.once("connect", () => finish())
    socket.once("error", onError)
  })
}

function unref(timer: ReturnType<typeof setTimeout> | undefined): void {
  if (!timer) return
  const maybe = timer as unknown as { unref?: () => void }
  maybe.unref?.()
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}
