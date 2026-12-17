/**
 * Second HTTP listener for the multi-port web gateway (`webMode: port`).
 *
 * nginx terminates TLS, adds `X-Th-Node` for the node's port, and proxies here
 * over loopback. Requests are passed through at their root paths without body,
 * Location or compression rewriting. The gateway only:
 * - resolves the node from `X-Th-Node` + the Host port, checks reachability;
 * - exchanges a one-time switch grant at `/?switch=...` for the node's cookie;
 * - namespaces every cookie with `thn.<nodeId>.` in both directions;
 * - applies the narrow embed-document guard for CSP/XFO and fetch metadata.
 *
 * The legacy `/h/` forwarder on :7090 is untouched.
 */

import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import {
  headerString,
  isAllowedParentOrigin,
  isEmbedDocumentNavigation,
  isPublicOrigin,
  withPublicHostAnyPortAncestors,
} from './embed-guard.ts'
import { embedResponseHeaders } from './forward-policy.ts'
import { isCacheableAssetRequest, type AssetCache } from './asset-cache.ts'
import { CacheAuthChecker } from './cache-auth.ts'
import { convertSetCookies, upstreamRequestCookie } from './gateway-cookie.ts'
import { publicPortOf } from './gateway-ports.ts'
import { isLoopback } from './http.ts'
import { isValidNodeId, type NodeRecord, type NodeRegistry } from './registry.ts'
import { exchangeCookie, type ExchangeResult, type SwitchGrants } from './switch.ts'

const HOP_BY_HOP_REQUEST = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

const HOP_BY_HOP_RESPONSE = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

const BAD_GRANT_MESSAGE = '切换凭据无效或已过期，请回到任意一台已经打开的节点再点一次切换。'

/** Upper bound for a non-101 response body on a WebSocket upgrade attempt. */
const MAX_UPGRADE_FAILURE_BODY = 64 * 1024

/** Idempotent upstream attempts: first try + up to two retries after 75ms. */
const MAX_UPSTREAM_RETRIES = 2
const UPSTREAM_RETRY_DELAY_MS = 75

export type PortGatewayOptions = {
  readonly publicHost: string
  readonly embedFrameAncestors: readonly string[]
  readonly gatewayPortOffset: number
  readonly registry: NodeRegistry
  readonly grants: SwitchGrants
  readonly now: () => number
  readonly log: (message: string) => void
  /** Test hook; defaults to the real loopback cookie exchange. */
  readonly exchange?: (port: number, launchToken: string, host: string) => Promise<ExchangeResult>
  /** P1 static asset cache; omitted disables caching. */
  readonly assetCache?: AssetCache
  /** P1 cache-hit authentication checker; defaults from the cache when omitted. */
  readonly cacheAuth?: CacheAuthChecker
}

type Target = {
  readonly record: NodeRecord
  readonly webPort: number
}

type TargetResult =
  | { readonly ok: true; readonly target: Target }
  | { readonly ok: false; readonly status: number; readonly message: string }

/** One gateway instance shared by the :7091 HTTP and Upgrade handlers. */
export class PortGateway {
  readonly #options: PortGatewayOptions
  readonly #exchange: (port: number, launchToken: string, host: string) => Promise<ExchangeResult>
  /** Effective embed whitelist: configured entries plus same-host any-port parents. */
  readonly #embedFrameAncestors: readonly string[]
  readonly #assetCache: AssetCache | undefined
  readonly #cacheAuth: CacheAuthChecker | undefined

  constructor(options: PortGatewayOptions) {
    this.#options = options
    this.#exchange = options.exchange ?? exchangeCookie
    this.#embedFrameAncestors = withPublicHostAnyPortAncestors(options.embedFrameAncestors, options.publicHost)
    this.#assetCache = options.assetCache
    this.#cacheAuth = options.cacheAuth ?? (options.assetCache === undefined
      ? undefined
      : new CacheAuthChecker({
          publicHost: options.publicHost,
          now: options.now,
          positiveTtlMs: 300_000,
          negativeTtlMs: 10_000,
        }))
  }

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const resolved = this.#resolve(req)
    if (!resolved.ok) {
      sendText(res, resolved.status, resolved.message)
      return
    }
    const { record, webPort } = resolved.target
    const method = (req.method ?? 'GET').toUpperCase()
    const rawUrl = req.url ?? '/'
    const split = splitTarget(rawUrl)
    if (!this.#gate(req, method, webPort, split.search)) {
      sendText(res, 403, 'forbidden')
      return
    }
    if ((method === 'GET' || method === 'HEAD') && split.path === '/') {
      const grants = new URLSearchParams(split.search).getAll('switch')
      if (grants.length === 1) {
        await this.#redeem(req, res, record, webPort, split.search, grants[0]!, method)
        return
      }
    }
    await this.#forward(req, res, method, record, webPort, split.search)
  }

  async handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const resolved = this.#resolve(req)
    if (!resolved.ok) {
      writeRawText(socket, resolved.status, resolved.message)
      return
    }
    const { record, webPort } = resolved.target
    const rawUrl = req.url ?? '/'
    const split = splitTarget(rawUrl)
    const embed = this.#embedRequested(split.search)
    if (!this.#gate(req, 'GET', webPort, split.search)) {
      writeRawText(socket, 403, 'forbidden')
      return
    }
    const headers = this.#upstreamHeaders(req, record.nodeId, webPort, embed, false)
    headers['connection'] = 'Upgrade'
    headers['upgrade'] = headerString(req.headers.upgrade) ?? 'websocket'
    const pathName = safePath(rawUrl)

    const start = (attempt: number): void => {
      if (socket.destroyed) return
      let settled = false
      let upgraded = false
      const upstream = httpRequest({
        host: '127.0.0.1',
        port: record.listenPort,
        method: 'GET',
        path: rawUrl,
        headers,
      })

      upstream.on('upgrade', (upRes, upSocket, upHead) => {
        settled = true
        upgraded = true
        const converted = this.#convertCookies(upRes.headers['set-cookie'], record.nodeId, embed)
        const lines = [`HTTP/1.1 ${upRes.statusCode ?? 101} ${upRes.statusMessage ?? 'Switching Protocols'}`]
        for (const [key, value] of Object.entries(upRes.headers)) {
          if (value === undefined) continue
          const lower = key.toLowerCase()
          if (lower === 'set-cookie') {
            for (const line of converted) lines.push(`set-cookie: ${line}`)
            continue
          }
          const list = Array.isArray(value) ? value : [value]
          for (const item of list) lines.push(`${key}: ${item}`)
        }
        socket.write(`${lines.join('\r\n')}\r\n\r\n`)
        if (upHead.length > 0) socket.write(upHead)
        if (head.length > 0) upSocket.write(head)
        upSocket.pipe(socket)
        socket.pipe(upSocket)
        const fail = (): void => {
          upSocket.destroy()
          socket.destroy()
        }
        upSocket.on('error', fail)
        socket.on('error', fail)
        upSocket.on('end', fail)
        socket.on('end', fail)
        upSocket.on('close', fail)
        socket.on('close', fail)
      })

      upstream.on('response', upRes => {
        settled = true
        const chunks: Buffer[] = []
        let total = 0
        upRes.on('data', (chunk: Buffer) => {
          if (total >= MAX_UPGRADE_FAILURE_BODY) return
          const take = Math.min(chunk.length, MAX_UPGRADE_FAILURE_BODY - total)
          chunks.push(take === chunk.length ? chunk : chunk.subarray(0, take))
          total += take
        })
        upRes.on('end', () => {
          if (socket.destroyed) return
          const status = upRes.statusCode ?? 502
          const outHeaders = this.#responseHeaders(upRes.headers, record.nodeId, embed, false)
          const body = Buffer.concat(chunks)
          outHeaders['content-length'] = String(body.length)
          const lines = [`HTTP/1.1 ${status} ${upRes.statusMessage ?? statusText(status)}`]
          for (const [key, value] of Object.entries(outHeaders)) {
            if (value === undefined) continue
            const list = Array.isArray(value) ? value : [value]
            for (const item of list) lines.push(`${key}: ${item}`)
          }
          lines.push('connection: close')
          socket.write(`${lines.join('\r\n')}\r\n\r\n`)
          socket.end(body)
        })
        upRes.on('error', () => { socket.destroy() })
      })

      upstream.on('error', (error: unknown) => {
        if (settled) return
        settled = true
        const code = errorCode(error)
        this.#options.log(`gateway node ${record.nodeId}: upstream error GET ${pathName} code=${code} attempt=${attempt + 1}`)
        if (upgraded) {
          socket.destroy()
          return
        }
        if (socket.destroyed) return
        if (attempt < MAX_UPSTREAM_RETRIES) {
          const timer = setTimeout(() => {
            if (!socket.destroyed) start(attempt + 1)
          }, UPSTREAM_RETRY_DELAY_MS)
          socket.once('close', () => { clearTimeout(timer) })
          return
        }
        writeRawText(socket, 502, '这台主机没连上')
      })
      upstream.end()
    }
    start(0)
  }

  #resolve(req: IncomingMessage): TargetResult {
    if (!isLoopback(req)) return { ok: false, status: 403, message: 'forbidden' }
    const rawNode = req.headers['x-th-node']
    const nodeId = headerString(rawNode)?.trim()
    if (nodeId === undefined || !isValidNodeId(nodeId)) return { ok: false, status: 404, message: '没有这台主机' }
    const record = this.#options.registry.get(nodeId)
    if (record === undefined) return { ok: false, status: 404, message: '没有这台主机' }
    const webPort = publicPortOf(record.listenPort, this.#options.gatewayPortOffset)
    const host = headerString(req.headers.host)?.trim().toLowerCase()
    const expected = `${this.#options.publicHost.toLowerCase()}:${webPort}`
    if (host !== expected) return { ok: false, status: 400, message: 'Host 不匹配' }
    const now = this.#options.now()
    if (!this.#options.registry.isReachable(record, now)) {
      const online = this.#options.registry.isOnline(record, now)
      this.#options.log(
        `gateway node ${nodeId}: rejected unreachable ${(req.method ?? 'GET').toUpperCase()} ${safePath(req.url ?? '/')} online=${online} tunnelUp=${record.tunnelUp}`,
      )
      return { ok: false, status: 502, message: '这台主机没连上' }
    }
    return { ok: true, target: { record, webPort } }
  }

  async #redeem(
    req: IncomingMessage,
    res: ServerResponse,
    record: NodeRecord,
    webPort: number,
    search: string,
    grant: string,
    _method: string,
  ): Promise<void> {
    if (!this.#options.grants.consume(grant, record.nodeId, this.#options.now())) {
      sendText(res, 401, BAD_GRANT_MESSAGE)
      return
    }
    if (record.launchToken === '') {
      sendText(res, 502, '这台主机没连上')
      return
    }
    const embed = this.#embedRequested(search)
    const host = `${this.#options.publicHost}:${webPort}`
    const exchanged = await this.#exchange(record.listenPort, record.launchToken, host)
    if (!exchanged.ok) {
      sendText(res, 502, '这台主机没连上')
      return
    }
    const setCookie = this.#convertCookies(exchanged.setCookie, record.nodeId, embed)
    const query = new URLSearchParams(search)
    query.delete('switch')
    const rest = query.toString()
    const headers: Record<string, string | string[]> = {
      location: rest === '' ? '/' : `/?${rest}`,
      'referrer-policy': 'origin',
      'cache-control': 'no-store',
    }
    if (setCookie.length > 0) headers['set-cookie'] = setCookie
    res.writeHead(303, headers)
    res.end()
    void req
  }

  async #forward(
    req: IncomingMessage,
    res: ServerResponse,
    method: string,
    record: NodeRecord,
    webPort: number,
    search: string,
  ): Promise<void> {
    const embed = this.#embedRequested(search)
    const embedNav = this.#embedNavigation(req, method, webPort, embed)
    const rawUrl = req.url ?? '/'
    const cacheable = this.#assetCache !== undefined && this.#assetCache.enabled && isCacheableAssetRequest(method, rawUrl)
    if (cacheable && await this.#tryServeCache(req, res, method, rawUrl, record, webPort)) return
    if (cacheable) this.#options.log(`gateway node ${record.nodeId}: asset cache miss ${method} ${safePath(rawUrl)}`)
    const cacheMiss = cacheable
    const headers = this.#upstreamHeaders(req, record.nodeId, webPort, embed, embedNav)
    const pathName = safePath(rawUrl)
    const retryable = method === 'GET' || method === 'HEAD'
    let current: ReturnType<typeof httpRequest> | undefined
    let stopped = false
    const abortCurrent = (): void => {
      stopped = true
      current?.destroy()
    }
    req.on('error', abortCurrent)
    res.on('close', () => { if (!res.writableEnded) abortCurrent() })
    // GET/HEAD bodies are drained on the first attempt; retries only resend headers.
    if (retryable) req.resume()

    const start = (attempt: number): void => {
      if (stopped || res.destroyed || res.writableEnded) return
      const upstream = httpRequest({
        host: '127.0.0.1',
        port: record.listenPort,
        method,
        path: rawUrl,
        headers,
      }, upRes => {
        const outHeaders = this.#responseHeaders(upRes.headers, record.nodeId, embed, embedNav)
        if (cacheMiss) outHeaders['x-th-cache'] = 'miss'
        res.writeHead(upRes.statusCode ?? 502, outHeaders)
        upRes.pipe(res)
        upRes.on('error', () => { res.destroy() })
      })
      current = upstream
      upstream.on('error', (error: unknown) => {
        const code = errorCode(error)
        this.#options.log(`gateway node ${record.nodeId}: upstream error ${method} ${pathName} code=${code} attempt=${attempt + 1}`)
        if (res.headersSent || stopped || res.destroyed || res.writableEnded) {
          if (!res.writableEnded && !res.destroyed) res.destroy()
          return
        }
        if (retryable && attempt < MAX_UPSTREAM_RETRIES) {
          const timer = setTimeout(() => {
            if (stopped || res.destroyed || res.writableEnded) return
            start(attempt + 1)
          }, UPSTREAM_RETRY_DELAY_MS)
          res.once('close', () => { clearTimeout(timer) })
          return
        }
        sendText(res, 502, '这台主机没连上')
      })
      if (retryable) upstream.end()
      else req.pipe(upstream)
    }
    start(0)
    void req
  }

  /** Serve a cacheable asset hit after validating the node cookie. */
  async #tryServeCache(
    req: IncomingMessage,
    res: ServerResponse,
    method: string,
    rawUrl: string,
    record: NodeRecord,
    webPort: number,
  ): Promise<boolean> {
    const cache = this.#assetCache
    const auth = this.#cacheAuth
    if (cache === undefined || auth === undefined || !cache.enabled) return false
    const upper = method.toUpperCase()
    let lookupMethod: 'GET' | 'HEAD' = upper === 'HEAD' ? 'HEAD' : 'GET'
    let entry = cache.lookup(record.nodeId, lookupMethod, rawUrl, this.#options.now())
    if (entry === undefined && lookupMethod === 'HEAD') {
      lookupMethod = 'GET'
      entry = cache.lookup(record.nodeId, lookupMethod, rawUrl, this.#options.now())
    }
    if (entry === undefined) return false
    const nodeCookie = upstreamRequestCookie(headerString(req.headers.cookie), record.nodeId)
    if (nodeCookie === undefined || nodeCookie === '') return false
    const valid = await auth.check(record, webPort, nodeCookie)
    if (!valid) return false
    if (res.destroyed) return true
    const got = cache.get(record.nodeId, lookupMethod, rawUrl, this.#options.now())
    if (got === undefined) return false
    const headers: Record<string, string> = {
      'content-length': String(got.entry.bytes),
      'x-th-cache': 'hit',
    }
    if (got.entry.contentType !== undefined) headers['content-type'] = got.entry.contentType
    if (got.entry.cacheControl !== undefined) headers['cache-control'] = got.entry.cacheControl
    if (got.entry.etag !== undefined) headers['etag'] = got.entry.etag
    if (got.entry.contentEncoding !== undefined) headers['content-encoding'] = got.entry.contentEncoding
    res.writeHead(got.entry.status, headers)
    if (upper === 'HEAD') res.end()
    else res.end(got.body)
    this.#options.log(`gateway node ${record.nodeId}: asset cache hit ${upper} ${safePath(rawUrl)}`)
    return true
  }

  #guardOptions(webPort: number): {
    publicHost: string
    publicPort: number
    embedFrameAncestors: readonly string[]
  } {
    return {
      publicHost: this.#options.publicHost,
      publicPort: webPort,
      embedFrameAncestors: this.#embedFrameAncestors,
    }
  }

  /**
   * Gateway-level parent evidence gate for all HTTP/WS handshake requests:
   * - any Origin must be a same-publicHost-any-port or whitelisted parent;
   * - any Referer must parse and point at an allowed parent (rejects external
   *   no-referrer/`<img>`/GET CSRF even on old nodes without DSH checks);
   * - Sec-Fetch-Site: cross-site needs at least one legal Origin/Referer;
   * - embed=1 GET/HEAD additionally needs legal Origin or Referer (no-referrer
   *   bypass), regardless of Sec-Fetch availability.
   */
  #gate(req: IncomingMessage, method: string, webPort: number, search: string): boolean {
    const options = this.#guardOptions(webPort)
    const origin = headerString(req.headers['origin'])
    if (origin !== undefined && !isAllowedParentOrigin(origin, options)) return false
    const referer = headerString(req.headers['referer'])
    let refererOrigin: string | undefined
    if (referer !== undefined) {
      try {
        refererOrigin = new URL(referer).origin
      } catch {
        return false
      }
      if (!isAllowedParentOrigin(refererOrigin, options)) return false
    }
    const site = headerString(req.headers['sec-fetch-site'])?.trim().toLowerCase()
    if (site === 'cross-site' && origin === undefined && refererOrigin === undefined) return false
    const hasEmbed = new URLSearchParams(search).get('embed') === '1'
    if (!hasEmbed || (method !== 'GET' && method !== 'HEAD')) return true
    // Any embed=1 GET/HEAD is treated as document-like for the parent-evidence
    // check, so a non-browser/referrerless request cannot bypass it by omitting
    // Sec-Fetch headers.
    if (origin === undefined && refererOrigin === undefined) return false
    return true
  }

  #embedRequested(search: string): boolean {
    if (this.#embedFrameAncestors.length === 0) return false
    return new URLSearchParams(search).get('embed') === '1'
  }

  #embedNavigation(req: IncomingMessage, method: string, webPort: number, embed: boolean): boolean {
    return isEmbedDocumentNavigation(req, method, {
      publicHost: this.#options.publicHost,
      publicPort: webPort,
      embed,
      embedFrameAncestors: this.#embedFrameAncestors,
    })
  }

  /** Browser headers for the node: raw passthrough except cookie, x-th-node and embed navigation. */
  #upstreamHeaders(
    req: IncomingMessage,
    nodeId: string,
    webPort: number,
    embed: boolean,
    embedNav: boolean,
  ): Record<string, string | string[]> {
    const headers: Record<string, string | string[]> = {}
    for (const [key, value] of Object.entries(req.headers)) {
      const lower = key.toLowerCase()
      if (value === undefined || HOP_BY_HOP_REQUEST.has(lower) || lower === 'x-th-node') continue
      if (embedNav && lower === 'sec-fetch-site') {
        headers[key] = 'same-origin'
        continue
      }
      if (embedNav && lower === 'origin') {
        const origin = headerString(value)
        if (origin !== undefined && !isPublicOrigin(origin, this.#options.publicHost, webPort)) continue
      }
      if (lower === 'cookie') continue
      headers[key] = value
    }
    const cookie = upstreamRequestCookie(headerString(req.headers.cookie), nodeId)
    if (cookie !== undefined) headers['cookie'] = cookie
    void embed
    return headers
  }

  #convertCookies(
    value: string | readonly string[] | undefined,
    nodeId: string,
    embed: boolean,
  ): string[] {
    if (value === undefined) return []
    const lines: readonly string[] = Array.isArray(value) ? value : [value as string]
    const { kept, dropped } = convertSetCookies(lines, nodeId, { embed })
    if (dropped > 0) this.#options.log(`gateway node ${nodeId}: dropped ${dropped} unsafe Set-Cookie name(s)`)
    return kept
  }

  #responseHeaders(
    upHeaders: IncomingHttpHeaders,
    nodeId: string,
    embed: boolean,
    embedNav: boolean,
  ): Record<string, string | string[]> {
    const out: Record<string, string | string[]> = {}
    for (const [key, value] of Object.entries(upHeaders)) {
      const lower = key.toLowerCase()
      if (value === undefined || HOP_BY_HOP_RESPONSE.has(lower)) continue
      if (lower === 'set-cookie') {
        const converted = this.#convertCookies(value, nodeId, embed)
        if (converted.length > 0) out[key] = converted
        continue
      }
      out[key] = value
    }
    if (!embedNav) return out
    return embedResponseHeaders(out, {
      embed: true,
      embedFrameAncestors: this.#embedFrameAncestors,
    }) as Record<string, string | string[]>
  }
}

/** Pathname only: never log query strings (switch grants/tokens live there). */
function safePath(rawUrl: string): string {
  const q = rawUrl.indexOf('?')
  return q === -1 ? rawUrl : rawUrl.slice(0, q)
}

function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string' && code !== '') return code
  }
  return error instanceof Error ? error.message : String(error)
}

function splitTarget(rawUrl: string): { path: string; search: string } {
  const q = rawUrl.indexOf('?')
  if (q === -1) return { path: rawUrl, search: '' }
  return { path: rawUrl.slice(0, q), search: rawUrl.slice(q + 1) }
}

function sendText(res: ServerResponse, status: number, message: string): void {
  if (res.headersSent) {
    res.destroy()
    return
  }
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
  res.end(message)
}

function writeRawText(socket: Duplex, status: number, message: string): void {
  if (socket.destroyed) return
  const body = Buffer.from(message, 'utf8')
  socket.write(
    `HTTP/1.1 ${status} ${statusText(status)}\r\n`
    + 'content-type: text/plain; charset=utf-8\r\n'
    + 'cache-control: no-store\r\n'
    + `content-length: ${body.length}\r\n`
    + 'connection: close\r\n\r\n',
  )
  socket.end(body)
}

function statusText(status: number): string {
  switch (status) {
    case 400: return 'Bad Request'
    case 401: return 'Unauthorized'
    case 403: return 'Forbidden'
    case 404: return 'Not Found'
    case 502: return 'Bad Gateway'
    default: return 'Error'
  }
}
