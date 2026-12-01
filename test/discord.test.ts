import { afterEach, describe, expect, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { existsSync, unlinkSync } from "node:fs"
import { createServer, type Server, type Socket } from "node:net"
import { join } from "node:path"
import { DiscordIpcClient, FrameDecoder, encodeFrame } from "../src/discord.js"
import type { Logger } from "../src/types.js"

const silentLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
}

const sockets: string[] = []
const servers: Server[] = []

afterEach(() => {
  for (const server of servers.splice(0)) {
    try {
      server.close()
    } catch {}
  }
  for (const path of sockets.splice(0)) {
    try {
      if (existsSync(path)) unlinkSync(path)
    } catch {}
  }
})

function fakeDiscord(handler: (socket: Socket, state: { connection: number }) => void) {
  const path = join("/tmp", `opencode-discord-${randomUUID()}.sock`)
  sockets.push(path)
  let connection = 0
  const server = createServer((socket) => {
    handler(socket, { connection: connection++ })
  })
  servers.push(server)
  return { path, server }
}

async function listen(path: string): Promise<void> {
  const server = servers.at(-1)!
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(path, () => resolve())
  })
}

async function waitFor(predicate: () => boolean, timeoutMs = 4_000): Promise<void> {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("Timed out waiting for condition")
    await Bun.sleep(10)
  }
}

describe("FrameDecoder", () => {
  test("decodes frames split across chunks", () => {
    const decoder = new FrameDecoder()
    const one = encodeFrame(0, { v: 1, client_id: "123" })
    const two = encodeFrame(1, { cmd: "SET_ACTIVITY" })

    expect(decoder.push(one.subarray(0, 5))).toEqual([])
    const frames = decoder.push(Buffer.concat([one.subarray(5), two]))
    expect(frames).toHaveLength(2)
    expect(frames[0]).toEqual({ op: 0, payload: { v: 1, client_id: "123" } })
    expect(frames[1]).toEqual({ op: 1, payload: { cmd: "SET_ACTIVITY" } })
  })

  test("rejects oversized frames", () => {
    const decoder = new FrameDecoder(32)
    const frame = Buffer.alloc(8)
    frame.writeUInt32LE(1, 0)
    frame.writeUInt32LE(33, 4)
    expect(() => decoder.push(frame)).toThrow("too large")
  })
})

describe("DiscordIpcClient", () => {
  test("handshakes and sends activities", async () => {
    const handshakes: any[] = []
    const activities: any[] = []
    const { path } = fakeDiscord((socket) => {
      const decoder = new FrameDecoder()
      socket.on("data", (chunk: Buffer) => {
        for (const frame of decoder.push(chunk)) {
          if (frame.op === 0) {
            handshakes.push(frame.payload)
            socket.write(encodeFrame(1, { cmd: "DISPATCH", evt: "READY", data: { v: 1 } }))
          } else if (frame.op === 1 && frame.payload?.cmd === "SET_ACTIVITY") {
            activities.push(frame.payload.args.activity)
            socket.write(
              encodeFrame(1, {
                cmd: "SET_ACTIVITY",
                evt: null,
                data: null,
                nonce: frame.payload.nonce,
              }),
            )
          }
        }
      })
    })
    await listen(path)

    const client = new DiscordIpcClient({
      clientId: "123456789012345678",
      logger: silentLogger,
      socketPath: path,
      connectTimeoutMs: 500,
      handshakeTimeoutMs: 2_000,
      reconnectBaseMs: 50,
      reconnectMaxMs: 100,
    })

    try {
      client.start()
      client.update({ type: 0, details: "Thinking", state: "Test Model" })
      await waitFor(() => activities.length >= 1)

      expect(handshakes[0]).toEqual({ v: 1, client_id: "123456789012345678" })
      expect(activities[0]).toMatchObject({ type: 0, details: "Thinking", state: "Test Model" })

      client.update(null)
      await waitFor(() => activities.length >= 2)
      expect(activities[1]).toBeNull()
    } finally {
      client.stop()
    }
  })

  test("reconnects and resends the last activity", async () => {
    const handshakes: any[] = []
    const activities: any[] = []
    const { path } = fakeDiscord((socket) => {
      let destroyed = false
      const decoder = new FrameDecoder()
      socket.on("data", (chunk: Buffer) => {
        for (const frame of decoder.push(chunk)) {
          if (frame.op === 0) {
            handshakes.push(frame.payload)
            socket.write(encodeFrame(1, { cmd: "DISPATCH", evt: "READY", data: { v: 1 } }))
          } else if (frame.op === 1 && frame.payload?.cmd === "SET_ACTIVITY") {
            activities.push(frame.payload.args.activity)
            if (!destroyed) {
              destroyed = true
              setTimeout(() => socket.destroy(), 20)
            }
          }
        }
      })
    })
    await listen(path)

    const client = new DiscordIpcClient({
      clientId: "123456789012345678",
      logger: silentLogger,
      socketPath: path,
      connectTimeoutMs: 500,
      handshakeTimeoutMs: 2_000,
      reconnectBaseMs: 30,
      reconnectMaxMs: 50,
    })

    try {
      client.start()
      client.update({ type: 0, details: "Thinking" })
      await waitFor(() => activities.length >= 2 && handshakes.length >= 2, 6_000)

      expect(activities[1]).toMatchObject({ details: "Thinking" })
    } finally {
      client.stop()
    }
  })

  test("stops on a fatal handshake error", async () => {
    const handshakes: any[] = []
    const { path } = fakeDiscord((socket) => {
      const decoder = new FrameDecoder()
      socket.on("data", (chunk: Buffer) => {
        for (const frame of decoder.push(chunk)) {
          if (frame.op === 0) {
            handshakes.push(frame.payload)
            socket.write(
              encodeFrame(1, {
                cmd: "DISPATCH",
                evt: "ERROR",
                data: { code: 4000, message: "Invalid Client ID" },
              }),
            )
          }
        }
      })
    })
    await listen(path)

    const client = new DiscordIpcClient({
      clientId: "123456789012345678",
      logger: silentLogger,
      socketPath: path,
      connectTimeoutMs: 500,
      handshakeTimeoutMs: 2_000,
      reconnectBaseMs: 30,
      reconnectMaxMs: 50,
    })

    try {
      client.start()
      await waitFor(() => client.hasFatalError)
      await Bun.sleep(200)
      expect(handshakes).toHaveLength(1)
    } finally {
      client.stop()
    }
  })
})
