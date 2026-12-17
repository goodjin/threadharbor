/** Shared fixtures for sync backend tests: tiny ZIP builder and HTTP server. */
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { deflateRawSync } from 'node:zlib'
import { crc32 } from '../src/zip-read.ts'

export type ZipFixtureEntry = {
  name: string
  data?: Buffer | string
  method?: 0 | 8
  flags?: number
  declaredSize?: number
  crc?: number
}

export function buildZip(entries: readonly ZipFixtureEntry[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const raw = entry.data === undefined ? Buffer.alloc(0) : Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data)
    const name = Buffer.from(entry.name, 'utf8')
    const method = entry.method ?? 0
    const compressed = method === 8 ? deflateRawSync(raw) : raw
    const crc = entry.crc ?? crc32(raw)
    const size = entry.declaredSize ?? raw.length
    const flags = (entry.flags ?? 0) | 0x0800
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0, 12)
    local.writeUInt32LE(crc >>> 0, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(size, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, name, compressed)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(flags, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0, 14)
    central.writeUInt32LE(crc >>> 0, 16)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(size, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)
    offset += local.length + name.length + compressed.length
  }
  const cd = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cd.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)
  return Buffer.concat([...locals, cd, eocd])
}

export type RecordedRequest = {
  method: string
  url: string
  headers: Record<string, string | string[] | undefined>
  body: Buffer
}

export type TestServer = {
  origin: string
  server: Server
  requests: RecordedRequest[]
  close(): Promise<void>
}

export async function startTestServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: Buffer, request: RecordedRequest) => void | Promise<void>,
): Promise<TestServer> {
  const requests: RecordedRequest[] = []
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const body = Buffer.concat(chunks)
    const request: RecordedRequest = { method: req.method ?? 'GET', url: req.url ?? '/', headers: req.headers, body }
    requests.push(request)
    try {
      await handler(req, res, body, request)
    } catch (error) {
      if (process.env['TH_SYNC_TEST_DEBUG'] === '1') console.error('fixture handler error', error)
      if (!res.headersSent) res.writeHead(500)
      res.end('fixture error')
    }
  })
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
  const address = server.address() as AddressInfo
  return {
    origin: `http://127.0.0.1:${String(address.port)}`,
    server,
    requests,
    close: () => new Promise<void>(resolve => { server.close(() => { resolve() }) }),
  }
}

export function jsonReply(res: ServerResponse, value: unknown, status = 200): void {
  const text = JSON.stringify(value)
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) })
  res.end(text)
}

/** One fake /api/remote.mux WebSocket peer for protocol tests. */
export type MuxPeer = {
  send(message: unknown): void
  /** Send one text frame split into two fragments (FIN=0 + continuation). */
  sendFragmented(message: unknown): void
  sendPing(): void
  close(code?: number): void
  readonly messages: Record<string, unknown>[]
  readonly closed: boolean
  onMessage(listener: (message: Record<string, unknown>) => void): void
}

export type AttachMuxOptions = {
  /** Reject the upgrade with an HTTP status before switching protocols. */
  reject?: (req: IncomingMessage, url: URL) => number | undefined
  onConnect?: (req: IncomingMessage, url: URL, peer: MuxPeer) => void
}

/**
 * Attach a minimal RFC 6455 server to an HTTP test server's `upgrade` event.
 * Handles masked client text frames, server text/ping/close frames, and can
 * reject specific handshakes (for 401/404 protocol tests).
 */
export function attachMuxServer(server: Server, options: AttachMuxOptions = {}): void {
  const guid = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
  server.on('upgrade', (req: IncomingMessage, socket: Duplex) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const reject = options.reject?.(req, url)
    if (reject !== undefined) {
      socket.write(`HTTP/1.1 ${String(reject)} Rejected\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`)
      socket.destroy()
      return
    }
    const key = req.headers['sec-websocket-key']
    if (typeof key !== 'string') { socket.destroy(); return }
    const accept = createHash('sha1').update(`${key}${guid}`).digest('base64')
    socket.write([
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '', '',
    ].join('\r\n'))
    let closed = false
    const messages: Record<string, unknown>[] = []
    const listeners: ((message: Record<string, unknown>) => void)[] = []
    const sendFrame = (opcode: number, payload: Buffer, fin = true): void => {
      if (socket.destroyed) return
      let header: Buffer
      const length = payload.length
      if (length < 126) {
        header = Buffer.from([(fin ? 0x80 : 0) | opcode, length])
      } else if (length <= 0xffff) {
        header = Buffer.alloc(4)
        header[0] = (fin ? 0x80 : 0) | opcode
        header[1] = 126
        header.writeUInt16BE(length, 2)
      } else {
        header = Buffer.alloc(10)
        header[0] = (fin ? 0x80 : 0) | opcode
        header[1] = 127
        header.writeBigUInt64BE(BigInt(length), 2)
      }
      socket.write(Buffer.concat([header, payload]))
    }
    const peer: MuxPeer = {
      send(message) { sendFrame(0x1, Buffer.from(JSON.stringify(message))) },
      sendFragmented(message) {
        const bytes = Buffer.from(JSON.stringify(message))
        const cut = Math.max(1, Math.floor(bytes.length / 2))
        sendFrame(0x1, bytes.subarray(0, cut), false)
        sendFrame(0x0, bytes.subarray(cut), true)
      },
      sendPing() { sendFrame(0x9, Buffer.from('ping')) },
      close(code = 1000) {
        if (closed) return
        closed = true
        const payload = Buffer.alloc(2)
        payload.writeUInt16BE(code, 0)
        try { sendFrame(0x8, payload) } catch { /* ignore */ }
        try { socket.end() } catch { /* ignore */ }
      },
      messages,
      get closed() { return closed },
      onMessage(listener) {
        listeners.push(listener)
        for (const message of messages.splice(0)) listener(message)
      },
    }
    let buffer: Buffer = Buffer.alloc(0)
    let fragments: Buffer[] = []
    socket.on('data', (chunk: Buffer) => {
      buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk])
      for (;;) {
        if (buffer.length < 2) return
        const b0 = buffer[0] as number
        const b1 = buffer[1] as number
        const fin = (b0 & 0x80) !== 0
        const opcode = b0 & 0x0f
        const masked = (b1 & 0x80) !== 0
        let length = b1 & 0x7f
        let offset = 2
        if (length === 126) {
          if (buffer.length < 4) return
          length = buffer.readUInt16BE(2)
          offset = 4
        } else if (length === 127) {
          if (buffer.length < 10) return
          length = Number(buffer.readBigUInt64BE(2))
          offset = 10
        }
        let mask: Buffer | undefined
        if (masked) {
          if (buffer.length < offset + 4) return
          mask = buffer.subarray(offset, offset + 4)
          offset += 4
        }
        if (buffer.length < offset + length) return
        const payload = Buffer.from(buffer.subarray(offset, offset + length))
        if (mask !== undefined) {
          for (let i = 0; i < payload.length; i += 1) payload[i] = (payload[i] ?? 0) ^ (mask[i & 3] ?? 0)
        }
        buffer = buffer.subarray(offset + length)
        if (opcode === 0x8) { closed = true; try { socket.end() } catch { /* ignore */ } return }
        if (opcode === 0x9) { sendFrame(0xA, payload); continue }
        if (opcode === 0xA) continue
        if (opcode === 0x1 || opcode === 0x0) {
          if (opcode === 0x1) fragments = [payload]
          else fragments.push(payload)
          if (!fin) continue
          const text = Buffer.concat(fragments).toString('utf8')
          fragments = []
          let message: unknown
          try { message = JSON.parse(text) } catch { continue }
          if (typeof message !== 'object' || message === null) continue
          const record = message as Record<string, unknown>
          messages.push(record)
          for (const listener of listeners) listener(record)
        }
      }
    })
    options.onConnect?.(req, url, peer)
  })
}

export { randomBytes }
