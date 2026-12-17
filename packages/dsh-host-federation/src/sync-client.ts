/**
 * Sync data client: central grant exchange, in-memory node cookie jar (never
 * persisted or logged), official DSH RPC calls plus export ZIP streaming.
 */
import { randomUUID } from 'node:crypto'
import { isValidSyncId, type SyncSessionSummary, type SyncWorkspaceMeta } from './sync-types.ts'
import { MiniWebSocket, WsHandshakeError } from './sync-ws.ts'

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export class SyncClientError extends Error {
  readonly code: string
  readonly status: number | undefined
  constructor(code: string, message: string, status?: number) {
    super(message)
    this.name = 'SyncClientError'
    this.code = code
    this.status = status
  }
}

export class SyncUnsupportedError extends Error {
  readonly code = 'unsupported'
  constructor(message: string) {
    super(message)
    this.name = 'SyncUnsupportedError'
  }
}

export class SyncTooLargeError extends Error {
  readonly code = 'too-large'
  constructor(message: string) {
    super(message)
    this.name = 'SyncTooLargeError'
  }
}

export type SyncClientOptions = {
  readonly centralBaseUrl: string
  readonly sharedToken: string
  readonly selfNodeId: string
  readonly fetch?: FetchLike
  readonly signalTimeoutMs?: number
}

export type CentralJsonResult =
  | { readonly ok: true; readonly status: number; readonly value: unknown }
  | { readonly ok: false; readonly status: number; readonly error?: string }

type NodeConnection = {
  readonly nodeId: string
  readonly mode: 'path' | 'port'
  readonly baseUrl: string
  readonly webPort?: number
  readonly cookies: Map<string, string>
}

export type RemoteSessionList = readonly SyncSessionSummary[]
export type WorkspaceBaseline = {
  readonly items: readonly SyncWorkspaceMeta[]
  readonly archivedSessionIds: readonly string[]
  readonly pinnedSessionIds: readonly string[]
}

export type WorkspaceListing = {
  readonly path: string
  readonly entries: readonly {
    readonly name: string
    readonly type: 'file' | 'directory' | 'other'
    readonly size?: number
    readonly mtime?: number
  }[]
  readonly truncated: boolean
}

export type WarmStartResult = { readonly jobId?: string; readonly nodeId?: string; readonly state?: string; readonly startedAt?: number }
export type WarmStatus = {
  readonly nodeId?: string
  readonly state: string
  readonly phase?: string
  readonly done?: number
  readonly total?: number
  readonly bytes?: number
  readonly totalBytes?: number
  readonly percent?: number
  readonly rev?: string
  readonly cachedAt?: number
  readonly startedAt?: number
  readonly finishedAt?: number
  readonly error?: string
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function timeNumber(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

function parseSetCookies(res: Response): Map<string, string> {
  const jar = new Map<string, string>()
  const headers = res.headers as Headers & { getSetCookie?: () => string[] }
  const lines = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : (res.headers.get('set-cookie') === null ? [] : [res.headers.get('set-cookie') as string])
  for (const line of lines) {
    const pair = line.split(';', 1)[0]?.trim() ?? ''
    const eq = pair.indexOf('=')
    if (eq <= 0) continue
    const name = pair.slice(0, eq).trim()
    const value = pair.slice(eq + 1).trim()
    if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) continue
    jar.set(name, value)
  }
  return jar
}

function cookieHeader(jar: Map<string, string>): string {
  return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
}

function extractItems(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  if (isRecord(value)) {
    for (const key of ['items', 'sessions', 'workspaces']) {
      if (Array.isArray(value[key])) return value[key] as unknown[]
    }
    if (value['value'] !== undefined) return extractItems(value['value'])
  }
  return []
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string' && item !== '')
}

function normalizeSession(item: unknown): SyncSessionSummary | undefined {
  if (!isRecord(item)) return undefined
  const sessionId = item['sessionId'] ?? item['id']
  if (!isValidSyncId(sessionId)) return undefined
  const projections = isRecord(item['projections']) ? item['projections'] : undefined
  const meta = projections !== undefined && isRecord(projections['sessionListMetadata'])
    ? projections['sessionListMetadata'] : undefined
  const title = nonEmptyString(item['title'])
    ?? (projections !== undefined ? nonEmptyString(projections['title']) : undefined)
    ?? (meta !== undefined ? nonEmptyString(meta['title']) : undefined)
    ?? ''
  const parentSessionId = nonEmptyString(item['parentSessionId'])
  const origin = nonEmptyString(item['origin'])
  const cwd = nonEmptyString(item['cwd'])
  return {
    sessionId,
    title,
    updatedAt: timeNumber(item['updatedAt']),
    running: item['running'] === true,
    blank: item['blank'] === true,
    ...(parentSessionId === undefined ? {} : { parentSessionId }),
    ...(origin === undefined ? {} : { origin }),
    ...(cwd === undefined ? {} : { cwd }),
  }
}

function normalizeWorkspace(item: unknown): SyncWorkspaceMeta | undefined {
  if (!isRecord(item)) return undefined
  const workspaceId = item['workspaceId'] ?? item['id']
  if (!isValidSyncId(workspaceId)) return undefined
  const path = typeof item['path'] === 'string' ? item['path'] : ''
  const title = nonEmptyString(item['title']) ?? path.split(/[\\/]/).filter(Boolean).at(-1) ?? workspaceId
  const sessionIds = stringArray(item['sessionIds']).filter(isValidSyncId)
  const createdAt = typeof item['createdAt'] === 'string' ? item['createdAt'] : undefined
  const updatedAt = typeof item['updatedAt'] === 'string' ? item['updatedAt'] : undefined
  return {
    workspaceId,
    path,
    title,
    sessionIds,
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
  }
}

/** Recursively search a parsed frame/payload for a workspace baseline-like object. */
function findBaseline(value: unknown, depth = 0): WorkspaceBaseline | undefined {
  if (depth > 6) return undefined
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findBaseline(item, depth + 1)
      if (found !== undefined) return found
    }
    return undefined
  }
  if (!isRecord(value)) return undefined
  if (Array.isArray(value['items'])) {
    const items = (value['items'] as unknown[]).map(normalizeWorkspace).filter((item): item is SyncWorkspaceMeta => item !== undefined)
    return {
      items,
      archivedSessionIds: stringArray(value['archivedSessionIds']).filter(isValidSyncId),
      pinnedSessionIds: stringArray(value['pinnedSessionIds']).filter(isValidSyncId),
    }
  }
  for (const key of ['value', 'result', 'baseline', 'payload']) {
    if (value[key] !== undefined) {
      const found = findBaseline(value[key], depth + 1)
      if (found !== undefined) return found
    }
  }
  return undefined
}

export class SyncClient {
  readonly #options: SyncClientOptions
  readonly #fetch: FetchLike
  readonly #connections = new Map<string, NodeConnection>()

  constructor(options: SyncClientOptions) {
    this.#options = options
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init))
  }

  /** Authenticated central control call (no secrets logged). */
  async centralJson(method: 'GET' | 'POST', path: string, body?: unknown, signal?: AbortSignal): Promise<CentralJsonResult> {
    const url = `${this.#options.centralBaseUrl}${path}`
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.#options.sharedToken}`,
      accept: 'application/json',
    }
    if (body !== undefined) headers['content-type'] = 'application/json'
    try {
      const res = await this.#fetch(url, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...(signal === undefined ? {} : { signal }),
        redirect: 'manual',
      })
      let value: unknown
      try {
        value = await res.json()
      } catch {
        value = undefined
      }
      if (!res.ok) {
        const error = isRecord(value) && typeof value['error'] === 'string' ? value['error'] : undefined
        return { ok: false, status: res.status, ...(error === undefined ? {} : { error }) }
      }
      return { ok: true, status: res.status, value }
    } catch {
      return { ok: false, status: 0 }
    }
  }

  async warmStart(nodeId: string, force = false, signal?: AbortSignal): Promise<CentralJsonResult> {
    return this.centralJson('POST', '/central/v1/warm', { nodeId, ...(force ? { force: true } : {}) }, signal)
  }

  async warmStatus(nodeId: string, signal?: AbortSignal): Promise<CentralJsonResult> {
    return this.centralJson('GET', `/central/v1/warm/status?nodeId=${encodeURIComponent(nodeId)}`, undefined, signal)
  }

  async warmCancel(nodeId: string, signal?: AbortSignal): Promise<CentralJsonResult> {
    return this.centralJson('POST', '/central/v1/warm/cancel', { nodeId }, signal)
  }

  /** Drop all in-memory node sessions (cookies). */
  clear(): void {
    for (const conn of this.#connections.values()) conn.cookies.clear()
    this.#connections.clear()
  }

  /** Current memory cookie jar names per node — for tests only; never log values. */
  cookieNames(nodeId: string): string[] {
    const conn = this.#connections.get(nodeId)
    return conn === undefined ? [] : [...conn.cookies.keys()].sort()
  }

  private async resolveConnection(nodeId: string, signal?: AbortSignal): Promise<NodeConnection> {
    const cached = this.#connections.get(nodeId)
    if (cached !== undefined) return cached
    if (!isValidSyncId(nodeId)) throw new SyncClientError('bad-node-id', 'invalid node id')
    const nodesReply = await this.centralJson('GET', '/central/v1/nodes', undefined, signal)
    if (!nodesReply.ok) throw new SyncClientError('center-unreachable', 'center nodes request failed', nodesReply.status)
    const payload = isRecord(nodesReply.value) ? nodesReply.value : {}
    const centerMode = payload['webMode'] === 'port' ? 'port' : 'path'
    const rows = Array.isArray(payload['nodes']) ? payload['nodes'] : []
    const row = rows.find(item => isRecord(item) && item['nodeId'] === nodeId)
    if (!isRecord(row)) throw new SyncClientError('node-not-found', 'node is not registered', 404)
    if (row['online'] === false || row['tunnelUp'] === false) {
      throw new SyncClientError('node-unreachable', 'node is offline or its tunnel is down', 502)
    }
    const switchReply = await this.centralJson('POST', '/central/v1/switch', {
      fromNodeId: this.#options.selfNodeId,
      toNodeId: nodeId,
    }, signal)
    if (!switchReply.ok) {
      throw new SyncClientError('switch-failed', 'center switch grant failed', switchReply.status)
    }
    const issued = isRecord(switchReply.value) ? switchReply.value : {}
    const grant = nonEmptyString(issued['grant'])
    if (grant === undefined) throw new SyncClientError('switch-failed', 'center returned no grant', 502)
    const replyMode = issued['webMode'] === 'port' ? 'port' : issued['webMode'] === 'path' ? 'path' : undefined
    const mode = replyMode ?? centerMode
    let origin: URL
    try {
      origin = new URL(this.#options.centralBaseUrl)
    } catch {
      throw new SyncClientError('center-unreachable', 'invalid central base url', 0)
    }
    let baseUrl: string
    let webPort: number | undefined
    if (mode === 'port') {
      const rawPort = issued['toWebPort'] ?? issued['webPort'] ?? row['webPort']
      const port = typeof rawPort === 'number' && Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65_535
        ? rawPort : undefined
      if (port === undefined) throw new SyncClientError('node-no-port', 'port mode node has no webPort', 502)
      webPort = port
      baseUrl = `${origin.protocol}//${origin.hostname}:${port}`
    } else {
      baseUrl = `${origin.origin}/h/${encodeURIComponent(nodeId)}`
    }
    let entry: URL
    try {
      entry = new URL(`${baseUrl}/?switch=${encodeURIComponent(grant)}`)
    } catch {
      throw new SyncClientError('switch-failed', 'could not build entry url', 0)
    }
    let exchange: Response
    try {
      exchange = await this.#fetch(entry.href, {
        method: 'GET',
        redirect: 'manual',
        headers: { accept: 'text/html' },
        ...(signal === undefined ? {} : { signal }),
      })
    } catch (error) {
      if (signal?.aborted === true) throw error
      throw new SyncClientError('auth-exchange-failed', 'node grant exchange failed', 0)
    }
    if (exchange.status < 200 || exchange.status >= 400) {
      throw new SyncClientError('auth-exchange-failed', 'node grant exchange was rejected', exchange.status)
    }
    const cookies = parseSetCookies(exchange)
    const connection: NodeConnection = {
      nodeId,
      mode,
      baseUrl,
      ...(webPort === undefined ? {} : { webPort }),
      cookies,
    }
    this.#connections.set(nodeId, connection)
    return connection
  }

  private async nodeFetch(
    nodeId: string,
    path: string,
    init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal } = {},
  ): Promise<Response> {
    if (!path.startsWith('/')) throw new SyncClientError('bad-path', 'node path must be absolute')
    let conn = await this.resolveConnection(nodeId, init.signal)
    const send = async (connection: NodeConnection): Promise<Response> => {
      const headers: Record<string, string> = { ...(init.headers ?? {}) }
      const cookie = cookieHeader(connection.cookies)
      if (cookie !== '') headers['cookie'] = cookie
      return this.#fetch(`${connection.baseUrl}${path}`, {
        method: init.method ?? 'GET',
        headers,
        ...(init.body === undefined ? {} : { body: init.body }),
        ...(init.signal === undefined ? {} : { signal: init.signal }),
        redirect: 'manual',
      })
    }
    const isAborted = (): boolean => init.signal?.aborted === true
    let res: Response
    try {
      res = await send(conn)
    } catch (error) {
      if (isAborted()) throw error
      throw new SyncClientError('node-request-failed', 'node request failed', 0)
    }
    if (res.status === 401 && !isAborted()) {
      this.resetNodeConnection(nodeId)
      const fresh = await this.resolveConnection(nodeId, init.signal)
      try {
        res = await send(fresh)
      } catch (error) {
        if (isAborted()) throw error
        throw new SyncClientError('node-request-failed', 'node request failed', 0)
      }
      if (res.status === 401) throw new SyncClientError('node-unauthorized', 'node rejected the exchanged cookie', 401)
    }
    return res
  }

  /** Call one official /api Remote endpoint with the standard client-request envelope. */
  async rpc(nodeId: string, method: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const rpcId = randomUUID()
    const body = JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } })
    let res: Response
    try {
      res = await this.nodeFetch(nodeId, `/api/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body,
        ...(signal === undefined ? {} : { signal }),
      })
    } catch (error) {
      if (error instanceof SyncClientError) throw error
      if (signal?.aborted === true) throw error
      throw new SyncClientError('node-request-failed', 'node request failed', 0)
    }
    if (res.status === 404 || res.status === 405 || res.status === 501) {
      throw new SyncUnsupportedError(`node endpoint ${method} is not available`)
    }
    if (!res.ok) throw new SyncClientError(`rpc-http-${String(res.status)}`, 'node rpc failed', res.status)
    let payload: unknown
    try {
      payload = await res.json()
    } catch {
      throw new SyncClientError('rpc-bad-response', 'node rpc returned invalid json', res.status)
    }
    if (isRecord(payload) && isRecord(payload['result'])) {
      const result = payload['result']
      if (result['ok'] === false) {
        const error = isRecord(result['error']) ? result['error'] : {}
        const code = nonEmptyString(error['code']) ?? 'rpc-error'
        throw new SyncClientError(code, 'node rpc returned an error', res.status)
      }
      return result['value']
    }
    if (isRecord(payload) && payload['ok'] === false) {
      throw new SyncClientError('rpc-error', 'node rpc returned an error', res.status)
    }
    return payload
  }

  async listSessions(nodeId: string, signal?: AbortSignal): Promise<RemoteSessionList> {
    const value = await this.rpc(nodeId, 'session/list', { _request: {} }, signal)
    const items = extractItems(value)
    return items.map(normalizeSession).filter((item): item is SyncSessionSummary => item !== undefined)
  }

  /**
   * Workspace baseline: 0.3.0 `workspace/follow` is a stream Remote method and
   * MUST be opened through the Gateway's `/api/remote.mux` WebSocket carrier
   * (ordinary POST /api/workspace/follow is rejected with
   * gateway/signature-invalid). Read only the first baseline frame, cancel the
   * logical stream and close the socket. Older nodes without the carrier fall
   * back to the legacy `/api/workspace/list` route or report unsupported.
   */
  async workspaceBaseline(nodeId: string, signal?: AbortSignal): Promise<WorkspaceBaseline> {
    throwIfAborted(signal)
    const streamed = await this.followBaseline(nodeId, signal).catch((error: unknown) => {
      throwIfAborted(signal)
      if (error instanceof Error && error.name === 'AbortError') throw error
      return undefined
    })
    if (streamed !== undefined) return streamed
    // Legacy fallback for older nodes without the stream carrier.
    const rpcAttempt = await this.rpc(nodeId, 'workspace/list', { _request: {} }, signal).catch(() => undefined)
    const fromRpc = findBaseline(rpcAttempt)
    if (fromRpc !== undefined) return fromRpc
    try {
      const res = await this.nodeFetch(nodeId, '/api/workspace/list', {
        method: 'GET',
        headers: { accept: 'application/json' },
        ...(signal === undefined ? {} : { signal }),
      })
      if (res.ok) {
        const payload: unknown = await res.json().catch(() => undefined)
        const found = findBaseline(payload)
        if (found !== undefined) return found
      }
    } catch { /* fall through */ }
    throw new SyncUnsupportedError('workspace baseline is not available')
  }

  private resetNodeConnection(nodeId: string): void {
    const conn = this.#connections.get(nodeId)
    conn?.cookies.clear()
    this.#connections.delete(nodeId)
  }

  private async followBaseline(nodeId: string, signal?: AbortSignal): Promise<WorkspaceBaseline | undefined> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      throwIfAborted(signal)
      const conn = await this.resolveConnection(nodeId, signal)
      const muxUrl = remoteMuxUrl(conn.baseUrl)
      const cookie = cookieHeader(conn.cookies)
      let ws: MiniWebSocket
      try {
        ws = await MiniWebSocket.connect(muxUrl, {
          ...(cookie === '' ? {} : { headers: { cookie } }),
          timeoutMs: 5000,
          maxMessageBytes: 2 * 1024 * 1024,
          ...(signal === undefined ? {} : { signal }),
        })
      } catch (error) {
        if (error instanceof WsHandshakeError) {
          // Exchange a fresh node cookie once when the carrier rejects auth.
          if (error.status === 401 && attempt === 0) {
            this.resetNodeConnection(nodeId)
            continue
          }
          return undefined
        }
        throwIfAborted(signal)
        if (error instanceof Error && error.name === 'AbortError') throw error
        return undefined
      }
      try {
        return await this.readFollowBaseline(ws, signal)
      } catch (error) {
        throwIfAborted(signal)
        if (error instanceof Error && error.name === 'AbortError') throw error
        return undefined
      }
    }
    return undefined
  }

  private readFollowBaseline(ws: MiniWebSocket, signal?: AbortSignal): Promise<WorkspaceBaseline | undefined> {
    const streamId = randomUUID()
    return new Promise((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = (action: () => void): void => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        try { ws.sendText(JSON.stringify({ type: 'cancel', streamId })) } catch { /* ignore */ }
        try { ws.close() } catch { /* ignore */ }
        action()
      }
      const onAbort = (): void => {
        const error = new Error('aborted')
        error.name = 'AbortError'
        finish(() => reject(error))
      }
      ws.onText(text => {
        let message: unknown
        try {
          message = JSON.parse(text)
        } catch {
          return
        }
        if (!isRecord(message) || message['streamId'] !== streamId) return
        if (message['type'] === 'item') {
          const found = findBaseline(message['value'])
          if (found !== undefined) finish(() => resolve(found))
        } else if (message['type'] === 'error') {
          const failure = isRecord(message['error']) ? message['error'] : {}
          const code = nonEmptyString(failure['code']) ?? 'workspace-follow-error'
          finish(() => { reject(new SyncClientError(code, 'workspace follow stream failed', 502)) })
        } else if (message['type'] === 'end') {
          finish(() => resolve(undefined))
        }
      })
      ws.onError(() => {
        finish(() => { reject(new SyncClientError('stream-carrier-failed', 'workspace follow stream failed', 0)) })
      })
      ws.onClose(() => {
        if (!settled) finish(() => resolve(undefined))
      })
      if (signal?.aborted === true) {
        onAbort()
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      timer = setTimeout(() => {
        finish(() => { reject(new SyncClientError('workspace-follow-timeout', 'workspace follow baseline timed out', 0)) })
      }, 5000)
      try {
        ws.sendText(JSON.stringify({
          type: 'open',
          streamId,
          endpoint: 'workspace/follow',
          payload: { args: {} },
        }))
      } catch {
        finish(() => { reject(new SyncClientError('stream-carrier-failed', 'workspace follow open failed', 0)) })
      }
    })
  }

  async listWorkspaceFiles(
    nodeId: string,
    scopeSessionId: string,
    path: string,
    signal?: AbortSignal,
  ): Promise<WorkspaceListing> {
    if (!isValidSyncId(scopeSessionId)) throw new SyncClientError('bad-scope', 'invalid workspace scope id')
    const value = await this.rpc(nodeId, 'workspaceFiles/list', {
      workspaceFileScopeId: scopeSessionId,
      path,
    }, signal)
    const record = isRecord(value) ? value : {}
    const entries: WorkspaceListing['entries'][number][] = []
    if (Array.isArray(record['entries'])) {
      for (const raw of record['entries']) {
        if (!isRecord(raw)) continue
        const name = nonEmptyString(raw['name'])
        if (name === undefined || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) continue
        const type = raw['type'] === 'file' || raw['type'] === 'directory' ? raw['type'] : 'other'
        const kind = type === 'directory' ? 'directory' : type === 'file' ? 'file' : 'other'
        const size = typeof raw['size'] === 'number' && Number.isFinite(raw['size']) ? raw['size'] : undefined
        const rawMtime = raw['mtime']
        const mtime = typeof rawMtime === 'number' && Number.isFinite(rawMtime) && rawMtime >= 0 ? rawMtime : undefined
        entries.push({
          name,
          type: kind,
          ...(size === undefined ? {} : { size }),
          ...(mtime === undefined ? {} : { mtime }),
        })
      }
    }
    return {
      path: typeof record['path'] === 'string' ? record['path'] : path,
      entries,
      truncated: record['truncated'] === true,
    }
  }

  async readWorkspaceFile(nodeId: string, scopeSessionId: string, path: string, signal?: AbortSignal): Promise<Buffer> {
    if (!isValidSyncId(scopeSessionId)) throw new SyncClientError('bad-scope', 'invalid workspace scope id')
    const rpcId = randomUUID()
    const body = JSON.stringify({
      type: 'client-request',
      rpcId,
      method: 'workspaceFiles/readBytes',
      payload: { args: { workspaceFileScopeId: scopeSessionId, path, options: {} } },
    })
    const res = await this.nodeFetch(nodeId, '/api/workspaceFiles/readBytes', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, multipart/form-data' },
      body,
      ...(signal === undefined ? {} : { signal }),
    })
    if (res.status === 404 || res.status === 405 || res.status === 501) {
      throw new SyncUnsupportedError('workspaceFiles/readBytes is not available')
    }
    if (!res.ok) throw new SyncClientError(`read-http-${String(res.status)}`, 'workspace file read failed', res.status)
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase()
    if (contentType.includes('multipart/form-data')) {
      const form = await res.formData()
      const metadata = form.get('metadata')
      if (typeof metadata !== 'string') throw new SyncClientError('read-bad-response', 'binary response has no metadata', res.status)
      let envelope: unknown
      try {
        envelope = JSON.parse(metadata)
      } catch {
        throw new SyncClientError('read-bad-response', 'binary response metadata is invalid', res.status)
      }
      this.assertRpcEnvelope(envelope, res.status)
      let part: Blob | undefined
      const attachments = isRecord(envelope) && Array.isArray(envelope['attachments']) ? envelope['attachments'] : []
      for (const attachment of attachments) {
        if (!isRecord(attachment)) continue
        const name = typeof attachment['part'] === 'string' ? attachment['part'] : undefined
        if (name === undefined) continue
        const value = form.get(name)
        if (value instanceof Blob) { part = value; break }
      }
      if (part === undefined) {
        for (const [, value] of form.entries()) {
          if (value instanceof Blob) { part = value; break }
        }
      }
      if (part === undefined) throw new SyncClientError('read-bad-response', 'binary response has no data part', res.status)
      return Buffer.from(await part.arrayBuffer())
    }
    const payload: unknown = await res.json().catch(() => undefined)
    this.assertRpcEnvelope(payload, res.status)
    const value = isRecord(payload) && isRecord(payload['result']) ? payload['result']['value'] : payload
    const data = isRecord(value) ? value['data'] : undefined
    if (typeof data === 'string') return Buffer.from(data, 'base64')
    if (Array.isArray(data)) return Buffer.from(data as number[])
    throw new SyncClientError('read-bad-response', 'workspace file response has no data', res.status)
  }

  private assertRpcEnvelope(envelope: unknown, status: number): void {
    if (isRecord(envelope) && isRecord(envelope['result']) && envelope['result']['ok'] === false) {
      const error = isRecord(envelope['result']['error']) ? envelope['result']['error'] : {}
      const code = nonEmptyString(error['code']) ?? 'rpc-error'
      throw new SyncClientError(code, 'node rpc returned an error', status)
    }
  }

  /**
   * Stream one official session export ZIP with a byte cap and optional
   * per-chunk hook (rate limiting / progress).
   */
  async fetchExport(
    nodeId: string,
    sessionId: string,
    options: {
      readonly maxBytes: number
      readonly signal?: AbortSignal
      readonly onBytes?: (bytes: number) => void | Promise<void>
    },
  ): Promise<Buffer> {
    if (!isValidSyncId(sessionId)) throw new SyncClientError('bad-session-id', 'invalid session id')
    const res = await this.nodeFetch(
      nodeId,
      `/api/session.export?sessionId=${encodeURIComponent(sessionId)}&includeDescendants=true`,
      {
        method: 'GET',
        headers: { accept: 'application/zip, */*' },
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      },
    )
    if (res.status === 404 || res.status === 405 || res.status === 501) {
      throw new SyncUnsupportedError('session export is not available')
    }
    if (!res.ok) throw new SyncClientError(`export-http-${String(res.status)}`, 'session export failed', res.status)
    const declared = Number(res.headers.get('content-length') ?? '')
    if (Number.isFinite(declared) && declared > options.maxBytes) {
      await res.body?.cancel().catch(() => {})
      throw new SyncTooLargeError('session export exceeds the size limit')
    }
    if (res.body === null) {
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length > options.maxBytes) throw new SyncTooLargeError('session export exceeds the size limit')
      await options.onBytes?.(buf.length)
      return buf
    }
    const reader = res.body.getReader()
    const chunks: Buffer[] = []
    let total = 0
    try {
      for (;;) {
        if (options.signal?.aborted === true) throw new Error('aborted')
        const { done, value } = await reader.read()
        if (done) break
        total += value.length
        if (total > options.maxBytes) {
          await reader.cancel().catch(() => {})
          throw new SyncTooLargeError('session export exceeds the size limit')
        }
        chunks.push(Buffer.from(value))
        await options.onBytes?.(value.length)
      }
    } finally {
      reader.releaseLock()
    }
    return Buffer.concat(chunks, total)
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    const error = new Error('aborted')
    error.name = 'AbortError'
    throw error
  }
}

/** Build the `/api/remote.mux` WebSocket URL from a node's HTTP base URL. */
function remoteMuxUrl(baseUrl: string): string {
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`
  const url = new URL('api/remote.mux', base)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.href
}
