/**
 * Per-node forwarding (§5.7): HTTP and WebSocket, browser cookies intact.
 *
 * The center is a path router here, nothing more. It sends the request to the node's
 * tunnel port with the browser's `Host`, `Cookie`, `Origin`, method, and query string
 * unchanged, and hands the node's response — including `Set-Cookie` — straight back.
 * Opt-in forwarding policies can relax anti-framing headers and namespace login
 * cookies; with both disabled, the only edits keep the page under `/h/<id>/`: absolute paths in
 * HTML, CSS, and JS bodies, and `Location` headers.
 *
 * The one piece of state this module can touch is a re-exchange: when a request that
 * carried a valid marker gets a 401 from the node, the caller is asked for a fresh
 * cookie and the request is replayed exactly once (§5.8 rule 6). A request without a
 * marker never reaches here — the caller answers 401 first.
 */

import { request as httpRequest, type IncomingMessage, type ServerResponse, type IncomingHttpHeaders } from 'node:http'
import type { Duplex } from 'node:stream'
import { REWRITE_LIMIT_BYTES } from './constants.ts'
import { nodeResponseHeaders } from './forward-policy.ts'
import { rewriteBody, rewriteKind, rewriteLocation } from './rewrite.ts'

/** Only origins of the center's own public host count as same-origin. */
function isPublicOrigin(origin: string, publicHost: string): boolean {
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  const host = publicHost.toLowerCase()
  return url.origin === `https://${host}` || url.origin === `http://${host}`
}

/** True when a Referer is present and belongs to the configured embed whitelist. */
function refererAllowed(req: IncomingMessage, options: ForwardOptions): boolean {
  const referer = headerString(req.headers['referer'])
  if (referer === undefined) return true
  let origin: string
  try {
    origin = new URL(referer).origin.toLowerCase()
  } catch {
    return false
  }
  // frame-ancestors always includes 'self'.
  if (isPublicOrigin(origin, options.publicHost)) return true
  for (const raw of options.embedFrameAncestors ?? []) {
    const entry = raw.toLowerCase()
    if (entry === "'self'") {
      if (isPublicOrigin(origin, options.publicHost)) return true
      continue
    }
    if (entry === origin) return true
    if (entry.endsWith(':*')) {
      const prefix = entry.slice(0, -1)
      if (origin.startsWith(prefix) && /^\d+$/.test(origin.slice(prefix.length))) return true
    }
  }
  return false
}

/**
 * A legitimate embed document navigation: the desktop page framing a node page
 * (the first `?switch=...&embed=1` request and the 303 follow-up `?embed=1`).
 * Only this narrow shape may have its cross-site fetch metadata normalized;
 * API/fetch, non-navigation, form POST and WebSocket handshakes keep their
 * browser-sent Origin/Sec-Fetch headers so the node's CSRF check still rejects
 * cross-site requests.
 */
function isEmbedDocumentNavigation(req: IncomingMessage, method: string, options: ForwardOptions): boolean {
  if (options.embed !== true) return false
  if (method !== 'GET' && method !== 'HEAD') return false
  const mode = headerString(req.headers['sec-fetch-mode'])?.trim().toLowerCase()
  const dest = headerString(req.headers['sec-fetch-dest'])?.trim().toLowerCase()
  if (mode !== 'navigate' || (dest !== 'document' && dest !== 'iframe')) return false
  const origin = headerString(req.headers['origin'])
  if (origin !== undefined && !isPublicOrigin(origin, options.publicHost)) return false
  return refererAllowed(req, options)
}

/** Request headers that belong to this hop only and must not be forwarded (§5.7). */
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

/** Response headers that belong to the upstream hop only. */
const HOP_BY_HOP_RESPONSE = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

/** Methods that never carry a body, so there is nothing to buffer for a replay. */
const BODYLESS_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'DELETE'])

/** The body as the center can hold it: fully buffered, or a head plus the rest of the stream. */
type BodyPlan =
  | { readonly mode: 'buffered'; readonly data: Buffer }
  | { readonly mode: 'stream'; readonly head: Buffer }

/** What a re-exchange produced: the cookie to replay with, and the cookies to hand the browser. */
export type RefreshOutcome =
  | { readonly ok: true; readonly cookie: string; readonly setCookie: readonly string[] }
  | { readonly ok: false }

/** Everything one forwarded request needs. */
export type ForwardOptions = {
  /** The node's tunnel port on the center's loopback. */
  readonly port: number
  readonly nodeId: string
  /** Request-level embed mode: whitelist non-empty and the request carried embed=1. */
  readonly embed?: boolean
  readonly embedFrameAncestors?: readonly string[]
  readonly cookieIsolation?: boolean
  readonly upstreamPath: string
  readonly search: string
  /** The public domain, used to recognize redirects that point at the center. */
  readonly publicHost: string
  /** The `Cookie` header to send upstream. */
  readonly cookie: string | undefined
  /** Asked at most once, and only after a 401 from the node. */
  readonly refresh?: (() => Promise<RefreshOutcome>) | undefined
  readonly log: (message: string) => void
}

/**
 * Forward one HTTP request and write the node's answer.
 *
 * Resolves once the response has been written or the socket destroyed; it never
 * rejects, so the caller's request handler cannot die on an upstream hiccup.
 */
export async function forwardHttp(req: IncomingMessage, res: ServerResponse, options: ForwardOptions): Promise<void> {
  const method = (req.method ?? 'GET').toUpperCase()
  const body = await readRequestBody(req, method)

  const first = await sendUpstream(req, method, body, options, options.cookie)
  if (first.kind === 'error') {
    respondUnreachable(res)
    return
  }

  const retryable = body.mode === 'buffered' && options.refresh !== undefined && first.response.statusCode === 401
  if (!retryable) {
    await writeResponse(req, res, method, first.response, options, [])
    return
  }

  // §5.8 rule 6: one re-exchange, one replay, then whatever the node says.
  const refreshed = await options.refresh!()
  first.response.resume()
  if (!refreshed.ok) {
    respondUnreachable(res)
    return
  }
  options.log(`node ${options.nodeId}: upstream 401, replayed once with a fresh cookie`)
  const second = await sendUpstream(req, method, body, options, refreshed.cookie)
  if (second.kind === 'error') {
    respondUnreachable(res)
    return
  }
  await writeResponse(req, res, method, second.response, options, refreshed.setCookie)
}

/**
 * Forward one WebSocket upgrade. The node's real upgrade path is `/api/remote.mux`
 * (`reference/deepseek-harness/packages/api/gateway/src/stream-protocol.ts:7`); this
 * strips the `/h/<id>` prefix and passes the rest through, headers and all.
 */
export async function forwardUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  options: ForwardOptions,
): Promise<void> {
  const attempt = async (cookie: string | undefined, retried: boolean): Promise<void> => {
    const upstream = httpRequest({
      host: '127.0.0.1',
      port: options.port,
      method: 'GET',
      path: `${options.upstreamPath}${options.search}`,
      headers: upgradeHeaders(req, cookie, options),
    })

    upstream.on('upgrade', (upRes, upSocket, upHead) => {
      const lines = [`HTTP/1.1 ${upRes.statusCode ?? 101} ${upRes.statusMessage ?? 'Switching Protocols'}`]
      for (const [key, value] of Object.entries(nodeResponseHeaders(upRes.headers, options))) {
        if (value === undefined) continue
        const list = Array.isArray(value) ? value : [value]
        for (const item of list) lines.push(`${key}: ${item}`)
      }
      for (const cookie of lastRefreshSetCookie) lines.push(`set-cookie: ${cookie}`)
      socket.write(`${lines.join('\r\n')}\r\n\r\n`)
      if (upHead.length > 0) socket.write(upHead)
      if (head.length > 0) upSocket.write(head)
      upSocket.pipe(socket)
      socket.pipe(upSocket)
      // Either side going away ends both. `error` alone is not enough: a browser
      // that closes cleanly leaves the upstream socket open, and the node would
      // keep that connection (and its shutdown) alive forever.
      const fail = (): void => {
        upSocket.destroy()
        socket.destroy()
      }
      upSocket.on('error', fail)
      socket.on('error', fail)
      // An `end` is a one-sided close on a half-open socket: the peer sent FIN and
      // the writable side would otherwise stay open forever. A WebSocket has no
      // use for that half, so both sides go.
      upSocket.on('end', fail)
      socket.on('end', fail)
      upSocket.on('close', fail)
      socket.on('close', fail)
    })

    upstream.on('response', upRes => {
      upRes.resume()
      const status = upRes.statusCode ?? 502
      if (status === 401 && !retried && options.refresh !== undefined) {
        void options.refresh().then(refreshed => {
          if (!refreshed.ok) {
            writeRawResponse(socket, 502, '这台主机没连上')
            return
          }
          if (options.cookieIsolation || options.embed) lastRefreshSetCookie = refreshed.setCookie
          options.log(`node ${options.nodeId}: upgrade 401, replayed once with a fresh cookie`)
          void attempt(refreshed.cookie, true)
        })
        return
      }
      const extra = retried ? lastRefreshSetCookie : []
      writeRawResponse(socket, status, status === 401 ? '这台主机要求重新登录' : '这台主机没连上', nodeResponseHeaders(upRes.headers, options), extra)
    })

    upstream.on('error', () => {
      writeRawResponse(socket, 502, '这台主机没连上')
    })
    upstream.end()
  }

  let lastRefreshSetCookie: readonly string[] = []
  await attempt(options.cookie, false)
}

/** One upstream attempt: either a live response to read, or a connection failure. */
type UpstreamAttempt =
  | { readonly kind: 'response'; readonly response: IncomingMessage }
  | { readonly kind: 'error' }

function sendUpstream(
  req: IncomingMessage,
  method: string,
  body: BodyPlan,
  options: ForwardOptions,
  cookie: string | undefined,
): Promise<UpstreamAttempt> {
  return new Promise(resolve => {
    const upstream = httpRequest({
      host: '127.0.0.1',
      port: options.port,
      method,
      path: `${options.upstreamPath}${options.search}`,
      headers: requestHeaders(req, method, cookie, options, true),
    }, response => {
      resolve({ kind: 'response', response })
    })
    upstream.on('error', () => resolve({ kind: 'error' }))
    if (body.mode === 'buffered') {
      if (body.data.length > 0) upstream.write(body.data)
      upstream.end()
      return
    }
    if (body.head.length > 0) upstream.write(body.head)
    req.pipe(upstream)
  })
}

/** The request headers as the node should see them: the browser's, minus this hop's own. */
function requestHeaders(
  req: IncomingMessage,
  method: string,
  cookie: string | undefined,
  options: ForwardOptions,
  allowEmbedNavigation: boolean,
): Record<string, string | string[]> {
  const headers: Record<string, string | string[]> = {}
  const embedNavigation = allowEmbedNavigation && isEmbedDocumentNavigation(req, method, options)
  for (const [key, value] of Object.entries(req.headers)) {
    const lower = key.toLowerCase()
    if (value === undefined || HOP_BY_HOP_REQUEST.has(lower)) continue
    if (embedNavigation && lower === 'sec-fetch-site') {
      // Desktop -> center is cross-site; the node only sees this iframe document
      // navigation. Normalize just this request's marker to same-origin.
      headers[key] = 'same-origin'
      continue
    }
    if (embedNavigation && lower === 'origin') {
      const origin = headerString(value)
      if (origin === undefined || !isPublicOrigin(origin, options.publicHost)) continue
    }
    headers[key] = value
  }
  // Bodies are rewritten as text, so the node must not compress them.
  headers['accept-encoding'] = 'identity'
  if (cookie === undefined) delete headers['cookie']
  else headers['cookie'] = cookie
  return headers
}

/** Upgrade headers: the browser's, with this hop's connection headers spelled out. */
function upgradeHeaders(req: IncomingMessage, cookie: string | undefined, options: ForwardOptions): Record<string, string | string[]> {
  // WebSocket handshakes are never document navigations: keep Origin/Sec-Fetch
  // intact so cross-site handshakes are rejected by the node.
  const headers = requestHeaders(req, 'GET', cookie, options, false)
  headers['connection'] = 'Upgrade'
  headers['upgrade'] = headerString(req.headers.upgrade) ?? 'websocket'
  return headers
}

/** Read the request body, buffering it when a replay would need it again. */
function readRequestBody(req: IncomingMessage, method: string): Promise<BodyPlan> {
  if (BODYLESS_METHODS.has(method)) return Promise.resolve({ mode: 'buffered', data: Buffer.alloc(0) })
  const declared = req.headers['content-length']
  if (declared !== undefined && Number(declared) > REWRITE_LIMIT_BYTES) {
    return Promise.resolve({ mode: 'stream', head: Buffer.alloc(0) })
  }
  return new Promise(resolve => {
    const chunks: Buffer[] = []
    let total = 0
    let settled = false
    const settle = (plan: BodyPlan): void => {
      if (settled) return
      settled = true
      resolve(plan)
    }
    req.on('data', (chunk: Buffer) => {
      if (settled) return
      total += chunk.length
      if (total > REWRITE_LIMIT_BYTES) {
        // Too big to hold for a replay; the caller streams it instead.
        settle({ mode: 'stream', head: Buffer.concat(chunks) })
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => settle({ mode: 'buffered', data: Buffer.concat(chunks) }))
    req.on('error', () => settle({ mode: 'buffered', data: Buffer.concat(chunks) }))
  })
}

/** Write the node's response, rewriting the body and `Location` when §5.7 asks for it. */
function writeResponse(
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  up: IncomingMessage,
  options: ForwardOptions,
  extraSetCookie: readonly string[],
): Promise<void> {
  const kind = method === 'HEAD' ? undefined : rewriteKind(headerString(up.headers['content-type']))
  const declared = up.headers['content-length']
  const tooBigToRewrite = declared !== undefined && Number(declared) > REWRITE_LIMIT_BYTES
  if (kind === undefined || tooBigToRewrite) {
    if (kind !== undefined && tooBigToRewrite) {
      options.log(`node ${options.nodeId}: body over ${REWRITE_LIMIT_BYTES} bytes, forwarded unrewritten`)
    }
    res.writeHead(up.statusCode ?? 502, responseHeaders(up, options, extraSetCookie, false))
    up.pipe(res)
    return new Promise(resolve => {
      up.on('end', () => resolve())
      up.on('error', () => { res.destroy(); resolve() })
      res.on('close', () => resolve())
    })
  }

  return new Promise(resolve => {
    const chunks: Buffer[] = []
    let total = 0
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      resolve()
    }
    up.on('data', (chunk: Buffer) => {
      if (settled) return
      total += chunk.length
      if (total > REWRITE_LIMIT_BYTES) {
        // Past the limit mid-stream: every byte read so far — including the one that
        // crossed the limit — goes out as it is, and the rest is piped. Rewriting a
        // partial body would corrupt it.
        settled = true
        chunks.push(chunk)
        options.log(`node ${options.nodeId}: body over ${REWRITE_LIMIT_BYTES} bytes, forwarded unrewritten`)
        res.writeHead(up.statusCode ?? 502, responseHeaders(up, options, extraSetCookie, false))
        res.write(Buffer.concat(chunks))
        up.pipe(res)
        up.on('end', finish)
        up.on('error', () => { res.destroy(); finish() })
        return
      }
      chunks.push(chunk)
    })
    up.on('end', () => {
      if (settled) return
      const raw = Buffer.concat(chunks)
      const body = Buffer.from(rewriteBody(kind, raw.toString('utf8'), options.nodeId), 'utf8')
      const headers = responseHeaders(up, options, extraSetCookie, true)
      headers['content-length'] = String(body.length)
      res.writeHead(up.statusCode ?? 502, headers)
      res.end(body)
      finish()
    })
    up.on('error', () => {
      if (!res.headersSent) respondUnreachable(res)
      else res.destroy()
      finish()
    })
    res.on('close', finish)
    void req
  })
}

/** The node's response headers, with `Location` under the prefix and the browser's cookies attached. */
function responseHeaders(
  up: IncomingMessage,
  options: ForwardOptions,
  extraSetCookie: readonly string[],
  rewritten: boolean,
): Record<string, string | string[]> {
  const headers: Record<string, string | string[]> = {}
  const origins = [`http://127.0.0.1:${options.port}`, `https://${options.publicHost}`, `http://${options.publicHost}`]
  for (const [key, value] of Object.entries(nodeResponseHeaders(up.headers, options))) {
    if (value === undefined || HOP_BY_HOP_RESPONSE.has(key.toLowerCase())) continue
    if (rewritten && (key.toLowerCase() === 'content-length' || key.toLowerCase() === 'content-encoding')) continue
    if (key.toLowerCase() === 'location') {
      const list = Array.isArray(value) ? value : [value]
      headers[key] = list.map(item => rewriteLocation(item, origins, options.nodeId))
      continue
    }
    headers[key] = value
  }
  if (extraSetCookie.length > 0) {
    const existing = headers['set-cookie']
    const list = existing === undefined ? [] : Array.isArray(existing) ? existing : [existing]
    headers['set-cookie'] = [...list, ...extraSetCookie]
  }
  return headers
}

/** The 502 every unreachable node gets. The internal port never appears in it (§5.7). */
function respondUnreachable(res: ServerResponse): void {
  if (res.headersSent) {
    res.destroy()
    return
  }
  res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
  res.end('这台主机没连上')
}

/** A minimal HTTP response written straight to a socket, for upgrade failures. */
function writeRawResponse(
  socket: Duplex,
  status: number,
  message: string,
  headers?: IncomingHttpHeaders,
  extraSetCookie: readonly string[] = [],
): void {
  if (socket.destroyed) return
  const lines = [`HTTP/1.1 ${status} ${statusText(status)}`]
  for (const [key, value] of Object.entries(headers ?? {})) {
    const lower = key.toLowerCase()
    if (value === undefined || HOP_BY_HOP_RESPONSE.has(lower)) continue
    // The body below is our own plain-text sentence, so the upstream's declared
    // length and type would both be wrong; they are replaced at the bottom.
    if (lower === 'content-length' || lower === 'content-type') continue
    const list = Array.isArray(value) ? value : [value]
    for (const item of list) lines.push(`${key}: ${item}`)
  }
  for (const cookie of extraSetCookie) lines.push(`set-cookie: ${cookie}`)
  lines.push(
    'content-type: text/plain; charset=utf-8',
    'cache-control: no-store',
    'content-length: ' + String(Buffer.byteLength(message)),
    'connection: close',
  )
  socket.write(`${lines.join('\r\n')}\r\n\r\n${message}`)
  socket.end()
}

function statusText(status: number): string {
  if (status === 401) return 'Unauthorized'
  if (status === 502) return 'Bad Gateway'
  return 'Error'
}

function headerString(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}
