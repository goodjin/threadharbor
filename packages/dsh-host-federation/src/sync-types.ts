/**
 * Pure vocabulary for the local "sync data" feature: same-origin route paths,
 * request/response shapes, manifest/overview schemas, id/path validation and
 * default limits. No I/O lives here so the browser bundle and the host half can
 * share one source of truth.
 */

/** Same-origin routes mounted on the local DSH host. */
export const SYNC_OVERVIEW_PATH = '/api/threadharbor.sync.overview'
export const SYNC_START_PATH = '/api/threadharbor.sync.start'
export const SYNC_CANCEL_PATH = '/api/threadharbor.sync.cancel'
export const SYNC_RETRY_PATH = '/api/threadharbor.sync.retry'
export const SYNC_DELETE_PATH = '/api/threadharbor.sync.delete'
export const SYNC_WORKSPACES_PATH = '/api/threadharbor.sync.workspaces'
export const SYNC_FILES_PATH = '/api/threadharbor.sync.files'
export const SYNC_MIRROR_PATH = '/api/threadharbor.sync.mirror'
export const SYNC_MIRROR_REMOVE_PATH = '/api/threadharbor.sync.mirror.remove'
export const SYNC_SESSIONS_PATH = '/api/threadharbor.sync.sessions'
export const SYNC_SESSION_PATH = '/api/threadharbor.sync.session'

/** Every sync route path, for registration and tests. */
export const SYNC_ROUTE_PATHS = [
  SYNC_OVERVIEW_PATH,
  SYNC_START_PATH,
  SYNC_CANCEL_PATH,
  SYNC_RETRY_PATH,
  SYNC_DELETE_PATH,
  SYNC_WORKSPACES_PATH,
  SYNC_FILES_PATH,
  SYNC_MIRROR_PATH,
  SYNC_MIRROR_REMOVE_PATH,
  SYNC_SESSIONS_PATH,
  SYNC_SESSION_PATH,
] as const

/** Center warm endpoints. */
export const CENTRAL_WARM_API_PATH = '/central/v1/warm'
export const CENTRAL_WARM_STATUS_API_PATH = '/central/v1/warm/status'
export const CENTRAL_WARM_CANCEL_API_PATH = '/central/v1/warm/cancel'

export const SYNC_SCOPES = ['frontend', 'sessionsMeta', 'sessionsContent', 'workspaces'] as const
export type SyncScope = (typeof SYNC_SCOPES)[number]

export type SyncState = 'idle' | 'queued' | 'running' | 'ready' | 'partial' | 'failed' | 'unsupported' | 'cancelled'
export type SyncContentMode = 'workspace' | 'all' | 'selected'
export type SyncJobState = 'queued' | 'running' | 'done' | 'partial' | 'failed' | 'cancelled'
export type SyncDeleteWhat = 'snapshot' | 'mirror' | 'all'
export type SyncSessionState = 'ready' | 'failed' | 'too-large' | 'unsupported'
export type SyncWorkspaceFileState = 'listed' | 'truncated' | 'mirroring' | 'mirrored' | 'failed'

export type SyncContentRequest = {
  readonly mode: SyncContentMode
  readonly workspaceIds?: readonly string[]
  readonly sessionIds?: readonly string[]
}

/** Unified per-scope status shape exposed in overview. */
export type SyncScopeStatus = {
  readonly state: SyncState
  readonly percent: number
  readonly done: number
  readonly total: number
  readonly bytes: number
  readonly totalBytes: number
  readonly message?: string
  readonly error?: string
  readonly updatedAt?: number
  readonly startedAt?: number
  readonly finishedAt?: number
}

export type SyncJob = {
  readonly jobId: string
  readonly nodeId: string
  readonly scopes: readonly SyncScope[]
  readonly contentScope?: SyncContentRequest
  readonly mirrorWorkspaces?: readonly string[]
  readonly state: SyncJobState
  readonly phase: string
  readonly done: number
  readonly total: number
  readonly bytes: number
  readonly totalBytes: number
  readonly percent: number
  readonly current?: string
  readonly error?: string
  readonly startedAt: number
  readonly updatedAt: number
  readonly finishedAt?: number
}

export type SyncManifestSessionEntry = {
  readonly updatedAt: number
  readonly sha256: string
  readonly bytes: number
  readonly syncedAt: number
  readonly state: SyncSessionState
  readonly error: string | null
  readonly sourceMissing?: boolean
  readonly title?: string
}

export type SyncManifest = {
  readonly schemaVersion: 1
  readonly machineId: string
  readonly nodeId: string
  nodeTitle: string
  updatedAt: number
  frontend: {
    rev: string | null
    assets: number
    bytes: number
    state: SyncState
    cachedAt: number | null
    error: string | null
  }
  sessionsMeta: {
    state: SyncState
    updatedAt: number
    count: number
    hash: string
  }
  sessionsContent: {
    state: SyncState
    lastRunAt: number
    scope: { mode: SyncContentMode }
    sessions: Record<string, SyncManifestSessionEntry>
  }
  workspaces: {
    state: SyncState
    updatedAt: number
    count: number
    files: Record<string, SyncManifestWorkspaceFile>
  }
  lastError: string | null
}

export type SyncManifestWorkspaceFile = {
  readonly path: string
  readonly state: SyncWorkspaceFileState
  readonly entries: number
  readonly bytes: number
  readonly truncated: boolean
  readonly mirroredAt: number
  readonly error: string | null
}

export type SyncSessionSummary = {
  readonly sessionId: string
  readonly title: string
  readonly updatedAt: number
  readonly running: boolean
  readonly blank: boolean
  readonly parentSessionId?: string
  readonly origin?: string
  readonly cwd?: string
  readonly archived?: boolean
  readonly pinned?: boolean
}

export type SyncWorkspaceMeta = {
  readonly workspaceId: string
  readonly path: string
  readonly title: string
  readonly sessionIds: readonly string[]
  readonly createdAt?: string
  readonly updatedAt?: string
}

export type SyncWorkspaceFileEntry = {
  readonly relPath: string
  readonly kind: 'file' | 'dir'
  readonly size?: number
  readonly mtime?: number
}

export type SyncWorkspaceFiles = {
  readonly workspaceId: string
  readonly path: string
  readonly fetchedAt: number
  readonly truncated: boolean
  readonly entries: readonly SyncWorkspaceFileEntry[]
}

export type SyncMirrorFileEntry = {
  readonly size: number
  readonly sha256: string
  readonly bytes: number
  readonly syncedAt: number
  readonly mtime?: number
}

export type SyncMirrorManifest = {
  readonly workspaceId: string
  readonly slug: string
  readonly path: string
  readonly updatedAt: number
  readonly files: Record<string, SyncMirrorFileEntry>
  readonly sourceMissing: readonly string[]
  readonly skipped: readonly { readonly relPath: string; readonly reason: string }[]
}

export type SyncQuota = {
  readonly usedBytes: number
  readonly maxBytes: number
  readonly mirrorsBytes: number
  readonly mirrorsMaxBytes: number
}

export type SyncNodeOverview = {
  readonly frontend: SyncScopeStatus
  readonly sessionsMeta: SyncScopeStatus
  readonly sessionsContent: SyncScopeStatus
  readonly workspaces: SyncScopeStatus
  readonly files: SyncScopeStatus
  readonly quota?: SyncQuota
  readonly activeJob?: SyncJob
  readonly updatedAt: number
}

export type SyncOverview = {
  readonly machineId: string
  readonly enabled: boolean
  readonly snapshotRoot: string
  readonly nodes: Record<string, SyncNodeOverview>
  /** Aggregate usage across this machine's node snapshots (client-compatible names). */
  readonly quota?: SyncQuota
}

export type SyncStartRequest = {
  readonly nodeId: string
  readonly scopes: readonly SyncScope[]
  readonly content?: SyncContentRequest
  readonly force?: boolean
}

export type SyncStartResponse = { readonly jobId: string; readonly state: SyncJobState }

/** Limits with defaults from the design report. */
export type SyncLimits = {
  readonly snapshotMaxBytes: number
  readonly mirrorsMaxBytes: number
  readonly maxSessionZipBytes: number
  readonly syncRateBytesPerSec: number
  readonly workspaceListMaxEntries: number
  readonly workspaceListMaxDepth: number
  readonly mirrorMaxFiles: number
  readonly mirrorMaxTotalBytes: number
  readonly mirrorMaxFileBytes: number
  readonly zipMaxEntries: number
  readonly zipMaxEntryBytes: number
  readonly zipMaxTotalBytes: number
  readonly warmPollMs: number
}

export const DEFAULT_SYNC_LIMITS: SyncLimits = {
  snapshotMaxBytes: 2 * 1024 * 1024 * 1024,
  mirrorsMaxBytes: 1024 * 1024 * 1024,
  maxSessionZipBytes: 64 * 1024 * 1024,
  syncRateBytesPerSec: 512 * 1024,
  workspaceListMaxEntries: 2000,
  workspaceListMaxDepth: 6,
  mirrorMaxFiles: 500,
  mirrorMaxTotalBytes: 200 * 1024 * 1024,
  mirrorMaxFileBytes: 32 * 1024 * 1024,
  zipMaxEntries: 2000,
  zipMaxEntryBytes: 64 * 1024 * 1024,
  zipMaxTotalBytes: 256 * 1024 * 1024,
  warmPollMs: 500,
}

const SYNC_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/

/** Validate a nodeId/sessionId/workspaceId used as one path segment. */
export function isValidSyncId(value: unknown): value is string {
  return typeof value === 'string' && SYNC_ID_PATTERN.test(value) && value !== '.' && value !== '..'
}

/**
 * Validate and normalize a workspace-relative path for snapshots/mirrors.
 * Returns undefined for absolute paths, empty segments, `.`/`..`, backslash,
 * NUL/control characters, or overly long paths.
 */
export function normalizeSyncRelPath(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  if (value === '' || value.length > 4096) return undefined
  if (value.startsWith('/') || value.includes('\\') || /[\u0000-\u001f\u007f]/.test(value)) return undefined
  if (/^[A-Za-z]:/.test(value)) return undefined
  const segments = value.split('/')
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..' || segment.length > 255) return undefined
  }
  return segments.join('/')
}

const EXCLUDED_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', 'dist', 'build', 'out', '.cache', '__pycache__'])
const EXCLUDED_FILES = new Set(['.DS_Store', 'Thumbs.db'])
const SENSITIVE_FILE_PATTERNS = [
  /^\.env(?:\.|$)/,
  /\.pem$/i,
  /\.key$/i,
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?$/,
  /\.log$/i,
  /\.tmp$/i,
  /~$/,
  /^\.npmrc$/,
  /^\.netrc$/,
  /^\.git-credentials$/,
]

/** Whether a mirror path is excluded; returns the reason or undefined. */
export function mirrorExclusionReason(relPath: string): string | undefined {
  const normalized = normalizeSyncRelPath(relPath)
  if (normalized === undefined) return 'invalid-path'
  const segments = normalized.split('/')
  for (const segment of segments) {
    if (EXCLUDED_DIRS.has(segment)) return `excluded-dir:${segment}`
    if (EXCLUDED_FILES.has(segment)) return `excluded-file:${segment}`
  }
  const name = segments[segments.length - 1] ?? ''
  for (const pattern of SENSITIVE_FILE_PATTERNS) {
    if (pattern.test(name)) return `sensitive:${name}`
  }
  return undefined
}

/** Default manifest for a node. */
export function emptySyncManifest(machineId: string, nodeId: string): SyncManifest {
  return {
    schemaVersion: 1,
    machineId,
    nodeId,
    nodeTitle: '',
    updatedAt: 0,
    frontend: { rev: null, assets: 0, bytes: 0, state: 'idle', cachedAt: null, error: null },
    sessionsMeta: { state: 'idle', updatedAt: 0, count: 0, hash: '' },
    sessionsContent: { state: 'idle', lastRunAt: 0, scope: { mode: 'workspace' }, sessions: {} },
    workspaces: { state: 'idle', updatedAt: 0, count: 0, files: {} },
    lastError: null,
  }
}

/** Empty unified status. */
export function idleScopeStatus(): SyncScopeStatus {
  return { state: 'idle', percent: 0, done: 0, total: 0, bytes: 0, totalBytes: 0 }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Parse a start request body. */
export function parseSyncStartRequest(body: unknown): SyncStartRequest | undefined {
  if (!isRecord(body)) return undefined
  const nodeId = body['nodeId']
  if (!isValidSyncId(nodeId)) return undefined
  const scopesRaw = body['scopes']
  if (!Array.isArray(scopesRaw) || scopesRaw.length === 0) return undefined
  const scopes: SyncScope[] = []
  for (const raw of scopesRaw) {
    if (typeof raw !== 'string' || !(SYNC_SCOPES as readonly string[]).includes(raw)) return undefined
    if (!scopes.includes(raw as SyncScope)) scopes.push(raw as SyncScope)
  }
  let content: SyncContentRequest | undefined
  const rawContent = body['content']
  if (rawContent !== undefined) {
    if (!isRecord(rawContent)) return undefined
    const mode = rawContent['mode']
    if (mode !== 'workspace' && mode !== 'all' && mode !== 'selected') return undefined
    const workspaceIds = parseIdList(rawContent['workspaceIds'])
    const sessionIds = parseIdList(rawContent['sessionIds'])
    if (workspaceIds === null || sessionIds === null) return undefined
    content = {
      mode,
      ...(workspaceIds === undefined ? {} : { workspaceIds }),
      ...(sessionIds === undefined ? {} : { sessionIds }),
    }
  }
  const force = body['force']
  if (force !== undefined && typeof force !== 'boolean') return undefined
  return { nodeId, scopes, ...(content === undefined ? {} : { content }), ...(force === undefined ? {} : { force }) }
}

function parseIdList(value: unknown): readonly string[] | null | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) return null
  const ids: string[] = []
  for (const raw of value) {
    if (!isValidSyncId(raw)) return null
    if (!ids.includes(raw)) ids.push(raw)
  }
  return ids
}

/** Parse a positive integer query/body value. */
export function parseNonNegInt(value: unknown, fallback: number, max?: number): number {
  const num = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  if (typeof num !== 'number' || !Number.isInteger(num) || num < 0) return fallback
  return max === undefined ? num : Math.min(num, max)
}
