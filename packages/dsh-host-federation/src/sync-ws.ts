/**
 * Minimal node-only WebSocket client for the API gateway's Remote stream
 * carrier (`/api/remote.mux`). Built on node:http/node:https so the plugin
 * needs no runtime dependency; supports the text frames, ping/pong and close
 * handling the carrier requires (including fragmented server messages).
 */
import { createHash, randomBytes } from 'node:crypto'
import { request as httpRequest, type ClientRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import type { Duplex } from 'node:stream'

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const DEFAULT_MAX_MESSAGE_BYTES = 8 * 1024 * 1024

export class WsHandshakeError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'WsHandshakeError'
    this.status = status
  }
}

export type WsConnectOptions = {
  readonly headers?: Record<string, string>
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
  readonly maxMessageBytes?: number
}

function abortError(): Error {
  const error = new Error('aborted')
  error.name = 'AbortError'
  return error
}

export class MiniWebSocket {
  readonly #socket: Duplex
  readonly #maxMessageBytes: number
  #buffer: Buffer = Buffer.alloc(0)
  #fragments: Buffer[] = []
  #fragmentOpcode: number | undefined
  #fragmentBytes = 0
  #closed = false
  #closeNotified = false
  #listeners: ((text: string) => void)[] = []
  #pendingMessages: string[] = []
  #closeListeners: (() => void)[] = []
  #errorListeners: ((error: Error) => void)[] = []

  private constructor(socket: Duplex, maxMessageBytes: number) {
    this.#socket = socket
    this.#maxMessageBytes = maxMessageBytes
    this.#socket.on('data', (chunk: Buffer) => { this.#feed(chunk) })
    this.#socket.on('error', (error: Error) => {
      this.#emitError(error)
      this.#markClosed()
    })
    this.#socket.on('close', () => { this.#markClosed() })
    this.#socket.on('end', () => { this.#markClosed() })
  }

  /** Open one authenticated WebSocket connection. */
  static connect(urlString: string, options: WsConnectOptions = {}): Promise<MiniWebSocket> {
    return new Promise((resolve, reject) => {
      let url: URL
      try {
        url = new URL(urlString)
      } catch {
        reject(new Error('invalid websocket url'))
        return
      }
      if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
        reject(new Error('unsupported websocket protocol'))
        return
      }
      const secure = url.protocol === 'wss:'
      const transportUrl = new URL(urlString)
      transportUrl.protocol = secure ? 'https:' : 'http:'
      const key = randomBytes(16).toString('base64')
      const expectedAccept = createHash('sha1').update(`${key}${WS_GUID}`).digest('base64')
      const headers: Record<string, string> = {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-key': key,
        'sec-websocket-version': '13',
        ...(options.headers ?? {}),
      }
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const cleanup = (): void => {
        if (timer !== undefined) clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
      }
      const fail = (error: Error): void => {
        if (settled) return
        settled = true
        cleanup()
        req.destroy()
        reject(error)
      }
      const onAbort = (): void => { fail(abortError()) }
      if (options.signal?.aborted === true) {
        fail(abortError())
        return
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })
      timer = setTimeout(() => { fail(new Error('websocket connect timeout')) }, options.timeoutMs ?? 5000)
      const req: ClientRequest = (secure ? httpsRequest : httpRequest)(transportUrl, { method: 'GET', headers })
      req.on('upgrade', (res: IncomingMessage, socket: Duplex, head: Buffer) => {
        if (settled) { socket.destroy(); return }
        const accept = typeof res.headers['sec-websocket-accept'] === 'string' ? res.headers['sec-websocket-accept'] : ''
        if (res.statusCode !== 101 || accept !== expectedAccept) {
          settled = true
          cleanup()
          socket.destroy()
          reject(new WsHandshakeError(res.statusCode ?? 0, 'websocket handshake rejected'))
          return
        }
        settled = true
        cleanup()
        const ws = new MiniWebSocket(socket, options.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES)
        if (head.length > 0) ws.#feed(head)
        resolve(ws)
      })
      req.on('response', (res: IncomingMessage) => {
        res.resume()
        fail(new WsHandshakeError(res.statusCode ?? 0, 'websocket upgrade refused'))
      })
      req.on('error', (error: Error) => {
        fail(error)
      })
      req.end()
    })
  }

  onText(listener: (text: string) => void): void {
    this.#listeners.push(listener)
    const pending = this.#pendingMessages
    this.#pendingMessages = []
    for (const text of pending) listener(text)
  }

  onClose(listener: () => void): void {
    if (this.#closed) listener()
    else this.#closeListeners.push(listener)
  }

  onError(listener: (error: Error) => void): void {
    this.#errorListeners.push(listener)
  }

  /** Send one text frame (masked, as RFC 6455 requires from clients). */
  sendText(text: string): void {
    if (this.#closed || this.#socket.destroyed) throw new Error('websocket is closed')
    this.#sendFrame(0x1, Buffer.from(text, 'utf8'))
  }

  /** Send a close frame and end the socket. */
  close(code = 1000): void {
    if (this.#closed) return
    try {
      const payload = Buffer.alloc(2)
      payload.writeUInt16BE(code, 0)
      this.#sendFrame(0x8, payload)
    } catch { /* socket already gone */ }
    try { this.#socket.end() } catch { /* ignore */ }
    this.#markClosed()
  }

  terminate(): void {
    this.#markClosed()
    try { this.#socket.destroy() } catch { /* ignore */ }
  }

  #markClosed(): void {
    if (this.#closed && this.#closeNotified) return
    this.#closed = true
    if (this.#closeNotified) return
    this.#closeNotified = true
    const listeners = this.#closeListeners.splice(0)
    for (const listener of listeners) listener()
  }

  #emitError(error: Error): void {
    const listeners = this.#errorListeners.splice(0)
    for (const listener of listeners) listener(error)
  }

  #sendFrame(opcode: number, payload: Buffer): void {
    const length = payload.length
    let header: Buffer
    if (length < 126) {
      header = Buffer.alloc(2)
      header[0] = 0x80 | (opcode & 0x0f)
      header[1] = 0x80 | length
    } else if (length <= 0xffff) {
      header = Buffer.alloc(4)
      header[0] = 0x80 | (opcode & 0x0f)
      header[1] = 0x80 | 126
      header.writeUInt16BE(length, 2)
    } else {
      header = Buffer.alloc(10)
      header[0] = 0x80 | (opcode & 0x0f)
      header[1] = 0x80 | 127
      header.writeBigUInt64BE(BigInt(length), 2)
    }
    const mask = randomBytes(4)
    const masked = Buffer.alloc(length)
    for (let index = 0; index < length; index += 1) {
      masked[index] = (payload[index] ?? 0) ^ (mask[index & 3] ?? 0)
    }
    this.#socket.write(Buffer.concat([header, mask, masked]))
  }

  #feed(chunk: Buffer): void {
    this.#buffer = this.#buffer.length === 0 ? chunk : Buffer.concat([this.#buffer, chunk])
    for (;;) {
      const buf = this.#buffer
      if (buf.length < 2) return
      const b0 = buf[0] as number
      const b1 = buf[1] as number
      const fin = (b0 & 0x80) !== 0
      const opcode = b0 & 0x0f
      const masked = (b1 & 0x80) !== 0
      let length = b1 & 0x7f
      let offset = 2
      if (length === 126) {
        if (buf.length < 4) return
        length = buf.readUInt16BE(2)
        offset = 4
      } else if (length === 127) {
        if (buf.length < 10) return
        const big = buf.readBigUInt64BE(2)
        if (big > BigInt(this.#maxMessageBytes)) {
          this.#protocolError('websocket frame is too large')
          return
        }
        length = Number(big)
        offset = 10
      }
      let mask: Buffer | undefined
      if (masked) {
        if (buf.length < offset + 4) return
        mask = buf.subarray(offset, offset + 4)
        offset += 4
      }
      if (length > this.#maxMessageBytes) {
        this.#protocolError('websocket frame is too large')
        return
      }
      const end = offset + length
      if (buf.length < end) return
      let payload = Buffer.from(buf.subarray(offset, end))
      if (mask !== undefined) {
        for (let i = 0; i < payload.length; i += 1) {
          payload[i] = (payload[i] ?? 0) ^ (mask[i & 3] ?? 0)
        }
      }
      this.#buffer = buf.subarray(end)
      this.#handleFrame(fin, opcode, payload)
      if (this.#closed) return
    }
  }

  #handleFrame(fin: boolean, opcode: number, payload: Buffer): void {
    if (opcode === 0x8) {
      // Close frame: echo close and end.
      this.close(1000)
      return
    }
    if (opcode === 0x9) {
      try { this.#sendFrame(0xA, payload) } catch { /* ignore */ }
      return
    }
    if (opcode === 0xA) return
    if (opcode === 0x1 || opcode === 0x2) {
      if (opcode === 0x2) { this.#protocolError('binary websocket frames are not supported'); return }
      if (this.#fragmentOpcode !== undefined) { this.#protocolError('unexpected data frame'); return }
      if (fin) {
        this.#deliver(payload.toString('utf8'))
      } else {
        this.#fragmentOpcode = opcode
        this.#fragments = [payload]
        this.#fragmentBytes = payload.length
      }
      return
    }
    if (opcode === 0x0) {
      if (this.#fragmentOpcode === undefined) { this.#protocolError('unexpected continuation frame'); return }
      this.#fragmentBytes += payload.length
      if (this.#fragmentBytes > this.#maxMessageBytes) { this.#protocolError('websocket message is too large'); return }
      this.#fragments.push(payload)
      if (fin) {
        const combined = Buffer.concat(this.#fragments, this.#fragmentBytes)
        this.#fragments = []
        this.#fragmentBytes = 0
        this.#fragmentOpcode = undefined
        this.#deliver(combined.toString('utf8'))
      }
      return
    }
    this.#protocolError('unsupported websocket opcode')
  }

  #deliver(text: string): void {
    if (this.#listeners.length === 0) {
      this.#pendingMessages.push(text)
      return
    }
    for (const listener of this.#listeners) listener(text)
  }

  #protocolError(message: string): void {
    this.#emitError(new Error(message))
    this.close(1002)
  }
}
