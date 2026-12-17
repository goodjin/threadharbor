/**
 * 本机同步接口的同源客户端：只调 `/api/threadharbor.sync.*`，不碰远端
 * 文件系统。所有应答都走 sync-state 的归一函数；接口缺席/形状不对返回
 * undefined，由调用侧按「不适用」降级，不影响主机切换。
 */
import {
  parseFilesPayload, parseSessionPayload, parseSessionsPayload, parseSyncOverview, parseWorkspacesPayload,
  type ContentScope, type FilesPage, type SessionDetail, type SessionsPage, type SyncOverview, type SyncScope,
  type WorkspaceItem,
} from './sync-state.ts'

export const SYNC_API = {
  overview: '/api/threadharbor.sync.overview',
  start: '/api/threadharbor.sync.start',
  cancel: '/api/threadharbor.sync.cancel',
  retry: '/api/threadharbor.sync.retry',
  delete: '/api/threadharbor.sync.delete',
  workspaces: '/api/threadharbor.sync.workspaces',
  files: '/api/threadharbor.sync.files',
  mirror: '/api/threadharbor.sync.mirror',
  mirrorRemove: '/api/threadharbor.sync.mirror.remove',
  sessions: '/api/threadharbor.sync.sessions',
  session: '/api/threadharbor.sync.session',
} as const

export type ActionResult = { ok: boolean; error?: string }

export type SyncApi = {
  overview(signal?: AbortSignal): Promise<SyncOverview | undefined>
  start(nodeId: string, scopes: SyncScope[], content?: ContentScope, force?: boolean): Promise<ActionResult>
  cancel(nodeId: string): Promise<ActionResult>
  retry(nodeId: string): Promise<ActionResult>
  deleteSnapshot(nodeId: string, what: 'snapshot' | 'mirror' | 'all', workspaceId?: string): Promise<ActionResult>
  workspaces(nodeId: string): Promise<WorkspaceItem[] | undefined>
  files(nodeId: string, workspaceId: string, offset?: number, limit?: number): Promise<FilesPage | undefined>
  mirror(nodeId: string, workspaceId: string): Promise<ActionResult>
  mirrorRemove(nodeId: string, workspaceId: string): Promise<ActionResult>
  sessions(nodeId: string, offset?: number, limit?: number): Promise<SessionsPage | undefined>
  session(nodeId: string, sessionId: string, offset?: number, limit?: number): Promise<SessionDetail | undefined>
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, String(value))
  }
  const text = search.toString()
  return text === '' ? '' : `?${text}`
}

async function getJson(fetchImpl: typeof fetch, url: string, signal?: AbortSignal): Promise<unknown> {
  try {
    const init: RequestInit = {
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    }
    if (signal !== undefined) init.signal = signal
    const response = await fetchImpl(url, init)
    if (!response.ok) return undefined
    return await response.json() as unknown
  } catch {
    return undefined
  }
}

async function postJson(fetchImpl: typeof fetch, url: string, body: unknown): Promise<ActionResult> {
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
    })
    let payload: unknown
    try {
      payload = await response.json() as unknown
    } catch {
      payload = undefined
    }
    if (response.ok) return { ok: true }
    const error = isRecord(payload) && typeof payload['error'] === 'string' && payload['error'] !== ''
      ? payload['error'] : undefined
    return error === undefined ? { ok: false } : { ok: false, error }
  } catch {
    return { ok: false }
  }
}

export function createSyncApi(fetchImpl: typeof fetch): SyncApi {
  return {
    async overview(signal) {
      return parseSyncOverview(await getJson(fetchImpl, SYNC_API.overview, signal))
    },
    start(nodeId, scopes, content, force) {
      const body: Record<string, unknown> = { nodeId, scopes }
      if (content !== undefined) body['content'] = content
      if (force === true) body['force'] = true
      return postJson(fetchImpl, SYNC_API.start, body)
    },
    cancel(nodeId) {
      return postJson(fetchImpl, SYNC_API.cancel, { nodeId })
    },
    retry(nodeId) {
      return postJson(fetchImpl, SYNC_API.retry, { nodeId })
    },
    deleteSnapshot(nodeId, what, workspaceId) {
      const body: Record<string, unknown> = { nodeId, what }
      if (workspaceId !== undefined) body['workspaceId'] = workspaceId
      return postJson(fetchImpl, SYNC_API.delete, body)
    },
    async workspaces(nodeId) {
      return parseWorkspacesPayload(await getJson(fetchImpl, `${SYNC_API.workspaces}${query({ nodeId })}`))
    },
    async files(nodeId, workspaceId, offset, limit) {
      return parseFilesPayload(await getJson(fetchImpl,
        `${SYNC_API.files}${query({ nodeId, workspaceId, offset, limit })}`))
    },
    mirror(nodeId, workspaceId) {
      return postJson(fetchImpl, SYNC_API.mirror, { nodeId, workspaceId })
    },
    mirrorRemove(nodeId, workspaceId) {
      return postJson(fetchImpl, SYNC_API.mirrorRemove, { nodeId, workspaceId })
    },
    async sessions(nodeId, offset, limit) {
      return parseSessionsPayload(await getJson(fetchImpl,
        `${SYNC_API.sessions}${query({ nodeId, offset, limit })}`))
    },
    async session(nodeId, sessionId, offset, limit) {
      return parseSessionPayload(await getJson(fetchImpl,
        `${SYNC_API.session}${query({ nodeId, sessionId, offset, limit })}`))
    },
  }
}
