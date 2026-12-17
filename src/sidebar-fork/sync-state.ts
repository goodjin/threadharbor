/**
 * 同步数据的纯状态层：把主机侧 `/api/threadharbor.sync.*` 的应答归一成
 * 界面能直接用的形状，并给出按钮/门禁的判定与进度格式化。
 *
 * 这里不碰 DOM、不发请求：HostRow / SyncPanel / SnapshotViewer 只做渲染与
 * 调用。字段口径对齐设计报告（task 7ff5617e report 755866c9）第七节；
 * 后端缺字段时按「没记录」降级，不猜。
 */
import type { ClientLocaleKey, RuntimeT } from '../locales.ts'

export const SYNC_SCOPES: readonly SyncScope[] = ['frontend', 'sessionsMeta', 'sessionsContent', 'workspaces']

export type SyncScope = 'frontend' | 'sessionsMeta' | 'sessionsContent' | 'workspaces'

export type ScopeState =
  | 'idle'
  | 'queued'
  | 'running'
  | 'ready'
  | 'partial'
  | 'failed'
  | 'unsupported'
  | 'cancelled'

export type ScopeStatus = {
  state: ScopeState
  percent: number
  done: number
  total: number
  bytes: number
  totalBytes: number
  message?: string
  error?: string
  updatedAt?: number
  startedAt?: number
  finishedAt?: number
}

export type ContentMode = 'workspace' | 'all' | 'selected'

export type ContentScope = {
  mode: ContentMode
  workspaceIds?: string[]
  sessionIds?: string[]
}

export type SyncJob = {
  jobId?: string
  nodeId?: string
  scopes?: SyncScope[]
  state?: string
  phase?: string
  done?: number
  total?: number
  bytes?: number
  totalBytes?: number
  percent?: number
  current?: string
  error?: string
  startedAt?: number
  updatedAt?: number
  finishedAt?: number
}

export type SyncQuota = {
  usedBytes?: number
  maxBytes?: number
  mirrorsBytes?: number
  mirrorsMaxBytes?: number
}

export type NodeSyncState = {
  frontend: ScopeStatus
  sessionsMeta: ScopeStatus
  sessionsContent: ScopeStatus
  workspaces: ScopeStatus
  files: ScopeStatus
  activeJob?: SyncJob
  updatedAt?: number
  quota?: SyncQuota
}

export type SyncOverview = {
  machineId?: string
  enabled: boolean
  snapshotRoot?: string
  nodes: Record<string, NodeSyncState>
  quota?: SyncQuota
}

export type WorkspaceFileState =
  | 'idle'
  | 'listed'
  | 'truncated'
  | 'mirroring'
  | 'mirrored'
  | 'failed'
  | 'unsupported'

export type WorkspaceItem = {
  workspaceId: string
  title: string
  path: string
  sessionCount?: number
  filesState: WorkspaceFileState
  entries: number
  bytes: number
  truncated: boolean
  mirroredAt?: number
  error?: string
}

export type FileEntry = {
  relPath: string
  kind: 'file' | 'dir'
  size?: number
  mtime?: number
}

export type FilesPage = { files: FileEntry[]; truncated: boolean; total: number }

export type SessionRow = {
  sessionId: string
  title: string
  updatedAt?: number
  state?: string
  archived: boolean
  workspaceId?: string
  error?: string
}

export type SessionsPage = { sessions: SessionRow[]; total: number }

export type SessionDetail = {
  meta: Record<string, unknown>
  events: unknown[]
  nextOffset?: number
  total?: number
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

const textField = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined

const numField = (value: unknown, fallback = 0): number =>
  isFiniteNumber(value) && value >= 0 ? value : fallback

const SCOPE_STATES: readonly ScopeState[] = [
  'idle', 'queued', 'running', 'ready', 'partial', 'failed', 'unsupported', 'cancelled',
]

function scopeState(value: unknown): ScopeState {
  return typeof value === 'string' && (SCOPE_STATES as readonly string[]).includes(value)
    ? value as ScopeState
    : 'idle'
}

export const idleScope = (): ScopeStatus => ({
  state: 'idle', percent: 0, done: 0, total: 0, bytes: 0, totalBytes: 0,
})

/** 单个分项状态归一：缺字段按 0/idle，非法值不猜。 */
export function parseScopeStatus(value: unknown): ScopeStatus {
  if (!isRecord(value)) return idleScope()
  const status: ScopeStatus = {
    state: scopeState(value['state']),
    percent: clampPercent(value['percent']),
    done: numField(value['done']),
    total: numField(value['total']),
    bytes: numField(value['bytes']),
    totalBytes: numField(value['totalBytes']),
  }
  const message = textField(value['message'])
  if (message !== undefined) status.message = message
  const error = textField(value['error'])
  if (error !== undefined) status.error = error
  for (const key of ['updatedAt', 'startedAt', 'finishedAt'] as const) {
    const at = value[key]
    if (isFiniteNumber(at)) status[key] = at
  }
  return status
}

function clampPercent(value: unknown): number {
  if (!isFiniteNumber(value)) return 0
  return Math.max(0, Math.min(100, Math.round(value)))
}

function parseJob(value: unknown): SyncJob | undefined {
  if (!isRecord(value)) return undefined
  const job: SyncJob = {}
  const jobId = textField(value['jobId'])
  if (jobId !== undefined) job.jobId = jobId
  const nodeId = textField(value['nodeId'])
  if (nodeId !== undefined) job.nodeId = nodeId
  if (Array.isArray(value['scopes'])) {
    job.scopes = value['scopes'].filter((item): item is SyncScope =>
      typeof item === 'string' && (SYNC_SCOPES as readonly string[]).includes(item))
  }
  const state = textField(value['state'])
  if (state !== undefined) job.state = state
  const phase = textField(value['phase'])
  if (phase !== undefined) job.phase = phase
  for (const key of ['done', 'total', 'bytes', 'totalBytes'] as const) {
    const field = value[key]
    if (isFiniteNumber(field) && field >= 0) job[key] = field
  }
  if (isFiniteNumber(value['percent'])) job.percent = clampPercent(value['percent'])
  const current = textField(value['current'])
  if (current !== undefined) job.current = current
  const error = textField(value['error'])
  if (error !== undefined) job.error = error
  for (const key of ['startedAt', 'updatedAt', 'finishedAt'] as const) {
    const at = value[key]
    if (isFiniteNumber(at)) job[key] = at
  }
  return job
}

function parseQuota(value: unknown): SyncQuota | undefined {
  if (!isRecord(value)) return undefined
  const quota: SyncQuota = {}
  for (const key of ['usedBytes', 'maxBytes', 'mirrorsBytes', 'mirrorsMaxBytes'] as const) {
    const field = value[key]
    if (isFiniteNumber(field) && field >= 0) quota[key] = field
  }
  return Object.keys(quota).length === 0 ? undefined : quota
}

function parseNodeSync(value: unknown): NodeSyncState {
  const record = isRecord(value) ? value : {}
  const state: NodeSyncState = {
    frontend: parseScopeStatus(record['frontend']),
    sessionsMeta: parseScopeStatus(record['sessionsMeta']),
    sessionsContent: parseScopeStatus(record['sessionsContent']),
    workspaces: parseScopeStatus(record['workspaces']),
    files: parseScopeStatus(record['files']),
  }
  const activeJob = parseJob(record['activeJob'])
  if (activeJob !== undefined) state.activeJob = activeJob
  if (isFiniteNumber(record['updatedAt'])) state.updatedAt = record['updatedAt']
  const quota = parseQuota(record['quota'])
  if (quota !== undefined) state.quota = quota
  return state
}

/** overview 应答归一；形状不像 overview 时返回 undefined（按接口缺失降级）。 */
export function parseSyncOverview(body: unknown): SyncOverview | undefined {
  if (!isRecord(body)) return undefined
  const rawNodes = body['nodes']
  if (!isRecord(rawNodes)) return undefined
  const nodes: Record<string, NodeSyncState> = {}
  for (const [nodeId, value] of Object.entries(rawNodes)) {
    nodes[nodeId] = parseNodeSync(value)
  }
  const overview: SyncOverview = { enabled: body['enabled'] === true, nodes }
  const machineId = textField(body['machineId'])
  if (machineId !== undefined) overview.machineId = machineId
  const snapshotRoot = textField(body['snapshotRoot'])
  if (snapshotRoot !== undefined) overview.snapshotRoot = snapshotRoot
  const quota = parseQuota(body['quota'])
  if (quota !== undefined) overview.quota = quota
  return overview
}

/** 一页应答里的对象数组；形状不对返回 undefined。 */
function rowsOf(body: unknown, key: string): Record<string, unknown>[] | undefined {
  if (!isRecord(body)) return undefined
  const rows = body[key]
  if (!Array.isArray(rows)) return undefined
  return rows.filter(isRecord)
}

const FILE_STATES: readonly WorkspaceFileState[] = [
  'idle', 'listed', 'truncated', 'mirroring', 'mirrored', 'failed', 'unsupported',
]

function fileState(value: unknown): WorkspaceFileState {
  if (typeof value === 'string' && (FILE_STATES as readonly string[]).includes(value)) {
    return value as WorkspaceFileState
  }
  return 'idle'
}

/** 工作区快照列表归一；应答缺 workspaces 数组时按「拿不到」处理。 */
export function parseWorkspacesPayload(body: unknown): WorkspaceItem[] | undefined {
  const rows = rowsOf(body, 'workspaces')
  if (rows === undefined) return undefined
  const items: WorkspaceItem[] = []
  for (const row of rows) {
    const workspaceId = textField(row['workspaceId']) ?? textField(row['id'])
    if (workspaceId === undefined) continue
    const path = textField(row['path']) ?? ''
    const nested = isRecord(row['files']) ? row['files'] : undefined
    const mirror = isRecord(row['mirror']) ? row['mirror'] : undefined
    const rawState = nested?.['state'] ?? mirror?.['state'] ?? row['filesState'] ?? row['state']
    const rawTruncated = nested?.['truncated'] ?? row['truncated']
    const rawMirroredAt = nested?.['mirroredAt'] ?? mirror?.['mirroredAt'] ?? row['mirroredAt']
    const rawError = nested?.['error'] ?? mirror?.['error'] ?? row['error']
    const sessionCount = row['sessionCount']
    const sessionIds = row['sessionIds']
    const item: WorkspaceItem = {
      workspaceId,
      title: textField(row['title']) ?? textField(row['name']) ?? path.split('/').filter(Boolean).at(-1) ?? workspaceId,
      path,
      filesState: fileState(rawState),
      entries: numField(nested?.['entries'] ?? row['entries']),
      bytes: numField(nested?.['bytes'] ?? mirror?.['bytes'] ?? row['bytes']),
      truncated: rawTruncated === true || fileState(rawState) === 'truncated',
    }
    if (isFiniteNumber(sessionCount) && sessionCount >= 0) item.sessionCount = sessionCount
    else if (Array.isArray(sessionIds)) item.sessionCount = sessionIds.length
    if (isFiniteNumber(rawMirroredAt)) item.mirroredAt = rawMirroredAt
    const error = textField(rawError)
    if (error !== undefined) item.error = error
    items.push(item)
  }
  return items
}

export function parseFilesPayload(body: unknown): FilesPage | undefined {
  const rows = rowsOf(body, 'files')
  if (rows === undefined) return undefined
  const files: FileEntry[] = []
  for (const row of rows) {
    const relPath = textField(row['relPath']) ?? textField(row['path'])
    if (relPath === undefined) continue
    const kind = row['kind'] === 'dir' ? 'dir' : 'file'
    const entry: FileEntry = { relPath, kind }
    if (isFiniteNumber(row['size']) && row['size'] >= 0) entry.size = row['size']
    if (isFiniteNumber(row['mtime']) && row['mtime'] >= 0) entry.mtime = row['mtime']
    files.push(entry)
  }
  const record: Record<string, unknown> = isRecord(body) ? body : {}
  const total = isFiniteNumber(record['total']) && record['total'] >= 0 ? record['total'] : files.length
  return { files, truncated: record['truncated'] === true, total }
}

export function parseSessionsPayload(body: unknown): SessionsPage | undefined {
  const rows = rowsOf(body, 'sessions')
  if (rows === undefined) return undefined
  const sessions: SessionRow[] = []
  for (const row of rows) {
    const sessionId = textField(row['sessionId']) ?? textField(row['id'])
    if (sessionId === undefined) continue
    const session: SessionRow = {
      sessionId,
      title: textField(row['title']) ?? sessionId,
      archived: row['archived'] === true,
    }
    if (isFiniteNumber(row['updatedAt'])) session.updatedAt = row['updatedAt']
    const state = textField(row['state'])
    if (state !== undefined) session.state = state
    const workspaceId = textField(row['workspaceId'])
    if (workspaceId !== undefined) session.workspaceId = workspaceId
    const error = textField(row['error'])
    if (error !== undefined) session.error = error
    sessions.push(session)
  }
  const record: Record<string, unknown> = isRecord(body) ? body : {}
  const total = isFiniteNumber(record['total']) && record['total'] >= 0 ? record['total'] : sessions.length
  return { sessions, total }
}

export function parseSessionPayload(body: unknown): SessionDetail | undefined {
  if (!isRecord(body)) return undefined
  const events = Array.isArray(body['events']) ? body['events'] : []
  const detail: SessionDetail = { meta: isRecord(body['meta']) ? body['meta'] : {}, events }
  if (isFiniteNumber(body['nextOffset'])) detail.nextOffset = body['nextOffset']
  if (isFiniteNumber(body['total'])) detail.total = body['total']
  return detail
}

/** 页面是否本机页面：回环地址、不在 /h/ 转发路径下、不在 iframe 里。 */
export function isLocalPage(
  location: Pick<Location, 'hostname' | 'pathname'> = window.location,
  inFrame = typeof window !== 'undefined' && window.parent !== window,
): boolean {
  if (inFrame) return false
  if (location.pathname.startsWith('/h/')) return false
  return ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(location.hostname)
}

/** P1 前端预热是否对这台主机适用（离线/隧道未通/非 port 模式/旧中心/未开启都不适用）。 */
export function p1Applicable(
  webMode: 'path' | 'port' | undefined,
  online: boolean | null,
  tunnelUp: boolean,
  overview: SyncOverview | undefined,
  nodeState: NodeSyncState | undefined,
): boolean {
  if (webMode !== 'port') return false
  if (overview === undefined || !overview.enabled) return false
  if (online !== true || !tunnelUp) return false
  if (nodeState?.frontend.state === 'unsupported') return false
  return true
}

/** 点行是否需要门禁：P1 可用，但 frontend 尚未 ready/partial。 */
export function needsGate(applicable: boolean, frontend: ScopeStatus | undefined): boolean {
  if (!applicable) return false
  const state = frontend?.state ?? 'idle'
  return state !== 'ready' && state !== 'partial' && state !== 'unsupported'
}

export type SyncButtonKind = 'unsupported' | 'idle' | 'warming' | 'syncing' | 'synced' | 'partial' | 'failed'

export type SyncButtonView = {
  kind: SyncButtonKind
  labelKey: ClientLocaleKey
  percent: number
  time?: number
}

const running = (state: ScopeState | undefined): boolean => state === 'running' || state === 'queued'

/** 行右侧按钮的状态映射：前端预热优先，其次后台分项与失败/部分。 */
export function syncButtonView(applicable: boolean, state: NodeSyncState | undefined): SyncButtonView {
  if (!applicable) return { kind: 'unsupported', labelKey: 'sync.state.unsupported', percent: 0 }
  if (state === undefined) return { kind: 'idle', labelKey: 'sync.state.idle', percent: 0 }
  const frontend = state.frontend
  const job = state.activeJob
  const background = [state.sessionsMeta, state.sessionsContent, state.workspaces, state.files]
  if (running(frontend.state)) {
    const percent = frontend.state === 'running' ? frontend.percent : 0
    return { kind: 'warming', labelKey: 'sync.state.warming', percent }
  }
  if (running(job?.state as ScopeState | undefined)) {
    return { kind: 'syncing', labelKey: 'sync.state.syncing', percent: clampPercent(job?.percent ?? 0) }
  }
  const backgroundRunning = background.find(scope => running(scope.state))
  if (backgroundRunning !== undefined) {
    return { kind: 'syncing', labelKey: 'sync.state.syncing', percent: backgroundRunning.percent }
  }
  if (background.some(scope => scope.state === 'failed')) {
    return { kind: 'failed', labelKey: 'sync.state.failed', percent: 0 }
  }
  if (frontend.state === 'failed') {
    return { kind: 'failed', labelKey: 'sync.state.failed', percent: 0 }
  }
  if (frontend.state === 'partial' || background.some(scope => scope.state === 'partial' || scope.state === 'cancelled')) {
    return { kind: 'partial', labelKey: 'sync.state.partial', percent: 0 }
  }
  const all = [frontend, ...background]
  if (all.some(scope => scope.state === 'ready')) {
    const times = all.flatMap(scope => [scope.finishedAt, scope.updatedAt])
      .filter((time): time is number => isFiniteNumber(time))
    const latest = times.length === 0 ? state.updatedAt : Math.max(...times)
    const view: SyncButtonView = { kind: 'synced', labelKey: 'sync.state.synced', percent: 0 }
    if (latest !== undefined) view.time = latest
    return view
  }
  return { kind: 'idle', labelKey: 'sync.state.idle', percent: 0 }
}

/** 最近同步时间：取本节点各分项 updatedAt/finishedAt 的最大值。 */
export function lastSyncTime(state: NodeSyncState | undefined): number | undefined {
  if (state === undefined) return undefined
  const times = [state.frontend, state.sessionsMeta, state.sessionsContent, state.workspaces, state.files]
    .flatMap(scope => [scope.finishedAt, scope.updatedAt])
    .filter((time): time is number => isFiniteNumber(time))
  if (state.updatedAt !== undefined) times.push(state.updatedAt)
  return times.length === 0 ? undefined : Math.max(...times)
}

/** 当前任务/分项里最值得展示的一条进度（面板与门禁用）。 */
export function activeProgress(state: NodeSyncState | undefined, scope?: SyncScope): ScopeStatus | undefined {
  if (state === undefined) return undefined
  const job = state.activeJob
  if (job !== undefined && running(job.state as ScopeState | undefined)) {
    return {
      state: 'running',
      percent: clampPercent(job.percent ?? 0),
      done: job.done ?? 0,
      total: job.total ?? 0,
      bytes: job.bytes ?? 0,
      totalBytes: job.totalBytes ?? 0,
      ...(job.phase === undefined ? {} : { message: job.phase }),
    }
  }
  if (scope !== undefined) return state[scope]
  return [state.frontend, state.sessionsMeta, state.sessionsContent, state.workspaces, state.files]
    .find(item => running(item.state))
}

export function formatBytes(bytes: number, t: RuntimeT): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return t('sync.bytes.b', { n: 0 })
  if (bytes < 1024) return t('sync.bytes.b', { n: Math.round(bytes) })
  if (bytes < 1024 * 1024) return t('sync.bytes.kb', { n: (bytes / 1024).toFixed(1) })
  if (bytes < 1024 * 1024 * 1024) return t('sync.bytes.mb', { n: (bytes / (1024 * 1024)).toFixed(1) })
  return t('sync.bytes.gb', { n: (bytes / (1024 * 1024 * 1024)).toFixed(2) })
}

export function formatTime(time: number | undefined): string | undefined {
  if (time === undefined || !Number.isFinite(time)) return undefined
  try {
    return new Date(time).toLocaleString()
  } catch {
    return undefined
  }
}

/** 查看器事件归一：只读文本，绝不信任事件里的 HTML。 */
export function eventKind(event: unknown): 'user' | 'assistant' | 'tool' | 'toolResult' | 'system' | 'other' {
  if (!isRecord(event)) return 'other'
  const raw = textField(event['kind']) ?? textField(event['role']) ?? textField(event['type']) ?? ''
  const kind = raw.toLowerCase()
  if (kind === 'user' || kind === 'human') return 'user'
  if (kind === 'assistant' || kind === 'model') return 'assistant'
  if (kind === 'tool' || kind === 'toolcall' || kind === 'tool_call' || kind === 'tool-call') return 'tool'
  if (kind === 'toolresult' || kind === 'tool_result' || kind === 'tool-result' || kind === 'result') return 'toolResult'
  if (kind === 'system' || kind === 'turn' || kind === 'step') return 'system'
  return 'other'
}

/** 事件里的可读文本：字符串直接用；对象按常见字段拼，全是文本，不当 HTML。 */
export function eventText(event: unknown): string {
  if (typeof event === 'string') return event
  if (!isRecord(event)) return ''
  const fromValue = (value: unknown): string => {
    if (typeof value === 'string') return value
    if (Array.isArray(value)) return value.map(fromValue).filter(part => part !== '').join('\n')
    if (isRecord(value)) {
      if (typeof value['text'] === 'string' && value['text'] !== '') return value['text']
      return eventText(value)
    }
    return ''
  }
  for (const key of ['text', 'content', 'message', 'summary', 'toolName', 'name']) {
    const nested = fromValue(event[key])
    if (nested !== '') return nested
  }
  const data = fromValue(event['data'])
  if (data !== '') return data
  try {
    const json = JSON.stringify(event)
    return json === undefined ? '' : json
  } catch {
    return ''
  }
}

/** 从纯文本里拆出 http(s) 链接片段；其它协议（javascript: 等）只是文本。 */
export function splitLinks(text: string): Array<{ kind: 'text' | 'link'; value: string }> {
  const parts: Array<{ kind: 'text' | 'link'; value: string }> = []
  const pattern = /https?:\/\/[^\s<>"']+/g
  let index = 0
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0
    if (start > index) parts.push({ kind: 'text', value: text.slice(index, start) })
    parts.push({ kind: 'link', value: match[0] })
    index = start + match[0].length
  }
  if (index < text.length) parts.push({ kind: 'text', value: text.slice(index) })
  return parts
}
