/**
 * Sync engine: per-node serial jobs (global concurrency 1), rate limiting,
 * background queue with persisted state and restart recovery. Implements the
 * P1 warm proxy, P2 metadata snapshot, P3 read-only export snapshot and P4
 * workspace listing / one-way small-workspace mirror.
 */
import { createHash, randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  SyncClient,
  SyncClientError,
  SyncTooLargeError,
  SyncUnsupportedError,
  type FetchLike,
  type WarmStatus,
  type WorkspaceBaseline,
  type WorkspaceListing,
} from './sync-client.ts'
import {
  DEFAULT_SYNC_LIMITS,
  emptySyncManifest,
  idleScopeStatus,
  isValidSyncId,
  mirrorExclusionReason,
  normalizeSyncRelPath,
  type SyncContentRequest,
  type SyncDeleteWhat,
  type SyncJob,
  type SyncJobState,
  type SyncLimits,
  type SyncManifest,
  type SyncManifestSessionEntry,
  type SyncManifestWorkspaceFile,
  type SyncMirrorFileEntry,
  type SyncMirrorManifest,
  type SyncNodeOverview,
  type SyncOverview,
  type SyncQuota,
  type SyncScope,
  type SyncScopeStatus,
  type SyncSessionSummary,
  type SyncStartRequest,
  type SyncState,
  type SyncWorkspaceFileEntry,
  type SyncWorkspaceFiles,
  type SyncWorkspaceMeta,
} from './sync-types.ts'
import { mirrorSlug, SyncStore } from './sync-store.ts'
import { buildSessionViewFromZip } from './session-view.ts'

export class SyncEngineError extends Error {
  readonly code: string
  readonly status: number
  constructor(code: string, status: number, message: string) {
    super(message)
    this.name = 'SyncEngineError'
    this.code = code
    this.status = status
  }
}

export type SyncEngineOptions = {
  readonly config: {
    readonly centralBaseUrl: string
    readonly sharedToken: string
    readonly nodeId: string
    readonly dshPort: number
  }
  readonly machineId?: () => string
  readonly snapshotRoot?: string
  readonly fetch?: FetchLike
  readonly now?: () => number
  readonly log?: (message: string) => void
  readonly limits?: Partial<SyncLimits>
  readonly enabled?: boolean
  readonly retryDelaysMs?: readonly number[]
  readonly warmStatusCacheMs?: number
}

type NodeMetadata = {
  readonly sessions: readonly SyncSessionSummary[]
  readonly baseline: WorkspaceBaseline | undefined
  readonly fetchedAt: number
}

type MutableJob = { -readonly [K in keyof SyncJob]: SyncJob[K] }

type ActiveJob = {
  readonly record: MutableJob
  readonly controller: AbortController
  readonly force: boolean
  readonly deferred: { promise: Promise<void>; resolve: () => void }
  metadata?: NodeMetadata
  readonly errors: string[]
  readonly completed: Set<SyncScope>
}

export class RateLimiter {
  readonly #rate: number
  readonly #capacity: number
  readonly #now: () => number
  readonly #sleep: (ms: number) => Promise<void>
  #tokens: number
  #last: number

  constructor(bytesPerSec: number, now: () => number = Date.now, sleep: (ms: number) => Promise<void> = defaultSleep) {
    this.#rate = Math.max(1, bytesPerSec)
    this.#capacity = Math.max(this.#rate, 64 * 1024)
    this.#now = now
    this.#sleep = sleep
    this.#tokens = this.#capacity
    this.#last = this.#now()
  }

  async consume(bytes: number, signal?: AbortSignal): Promise<void> {
    if (bytes <= 0) return
    for (;;) {
      if (signal?.aborted === true) throw abortError()
      const now = this.#now()
      const elapsed = Math.max(0, now - this.#last)
      this.#last = now
      this.#tokens = Math.min(this.#capacity, this.#tokens + (elapsed * this.#rate) / 1000)
      if (this.#tokens >= bytes) {
        this.#tokens -= bytes
        return
      }
      const deficit = bytes - this.#tokens
      const waitMs = Math.max(1, Math.ceil((deficit / this.#rate) * 1000))
      await abortableSleep(this.#sleep, waitMs, signal)
    }
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise(resolve => { setTimeout(resolve, ms) })
}

async function abortableSleep(sleep: (ms: number) => Promise<void>, ms: number, signal?: AbortSignal): Promise<void> {
  if (signal === undefined) { await sleep(ms); return }
  if (signal.aborted) throw abortError()
  let onAbort: (() => void) | undefined
  try {
    await Promise.race([
      sleep(ms),
      new Promise<never>((_resolve, reject) => {
        onAbort = () => { reject(abortError()) }
        signal.addEventListener('abort', onAbort, { once: true })
      }),
    ])
  } finally {
    if (onAbort !== undefined) signal.removeEventListener('abort', onAbort)
  }
}

function abortError(): Error {
  const error = new Error('aborted')
  error.name = 'AbortError'
  return error
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex')
}

function copyJob(job: SyncJob): SyncJob {
  return { ...job, scopes: [...job.scopes], ...(job.mirrorWorkspaces === undefined ? {} : { mirrorWorkspaces: [...job.mirrorWorkspaces] }) }
}

function percentOf(done: number, total: number): number {
  if (total <= 0) return 0
  return Math.max(0, Math.min(100, Math.round((done / total) * 100)))
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function parseWarmStatus(value: unknown): WarmStatus {
  const record = isRecord(value) ? value : {}
  const state = typeof record['state'] === 'string' ? record['state'] : 'running'
  const num = (key: string): number | undefined => {
    const raw = record[key]
    return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined
  }
  const str = (key: string): string | undefined => {
    const raw = record[key]
    return typeof raw === 'string' && raw !== '' ? raw : undefined
  }
  const phase = str('phase')
  const done = num('done')
  const total = num('total')
  const bytes = num('bytes')
  const totalBytes = num('totalBytes')
  const percent = num('percent')
  const rev = str('rev')
  const cachedAt = num('cachedAt')
  const startedAt = num('startedAt')
  const finishedAt = num('finishedAt')
  const error = str('error')
  return {
    state,
    ...(phase === undefined ? {} : { phase }),
    ...(done === undefined ? {} : { done }),
    ...(total === undefined ? {} : { total }),
    ...(bytes === undefined ? {} : { bytes }),
    ...(totalBytes === undefined ? {} : { totalBytes }),
    ...(percent === undefined ? {} : { percent }),
    ...(rev === undefined ? {} : { rev }),
    ...(cachedAt === undefined ? {} : { cachedAt }),
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(finishedAt === undefined ? {} : { finishedAt }),
    ...(error === undefined ? {} : { error }),
  }
}

function warmStateToSync(state: string): SyncState {
  if (state === 'ready') return 'ready'
  if (state === 'partial') return 'partial'
  if (state === 'failed') return 'failed'
  if (state === 'running' || state === 'queued') return 'running'
  return 'idle'
}

function statusFromManifestState(state: SyncState, patch: Partial<SyncScopeStatus> = {}): SyncScopeStatus {
  return {
    state,
    percent: state === 'ready' ? 100 : state === 'partial' ? 50 : 0,
    done: 0,
    total: 0,
    bytes: 0,
    totalBytes: 0,
    ...patch,
  }
}

export class SyncEngine {
  readonly #store: SyncStore
  readonly #client: SyncClient
  readonly #limits: SyncLimits
  readonly #now: () => number
  readonly #log: (message: string) => void
  readonly #enabled: boolean
  readonly #retryDelays: readonly number[]
  readonly #limiter: RateLimiter
  readonly #warmCacheMs: number
  readonly #active = new Map<string, ActiveJob>()
  readonly #queue: ActiveJob[] = []
  #current: ActiveJob | undefined
  #running = false
  #idleWaiters: Array<() => void> = []
  #history: SyncJob[] = []
  #lastByNode = new Map<string, SyncJob>()
  #persistChain: Promise<void> = Promise.resolve()
  #warmCache = new Map<string, { at: number; status: SyncScopeStatus }>()
  readonly ready: Promise<void>

  constructor(options: SyncEngineOptions) {
    this.#limits = { ...DEFAULT_SYNC_LIMITS, ...(options.limits ?? {}) }
    this.#now = options.now ?? Date.now
    this.#log = options.log ?? (() => {})
    this.#enabled = options.enabled !== false
    this.#retryDelays = options.retryDelaysMs ?? [1000, 3000]
    this.#warmCacheMs = options.warmStatusCacheMs ?? 2000
    this.#store = new SyncStore({
      ...(options.snapshotRoot === undefined ? {} : { root: options.snapshotRoot }),
      machineId: options.machineId ?? (() => 'local'),
    })
    this.#client = new SyncClient({
      centralBaseUrl: options.config.centralBaseUrl,
      sharedToken: options.config.sharedToken,
      selfNodeId: options.config.nodeId === '' ? 'local' : options.config.nodeId,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    })
    this.#limiter = new RateLimiter(this.#limits.syncRateBytesPerSec, this.#now)
    this.ready = this.#init()
  }

  get store(): SyncStore {
    return this.#store
  }

  get client(): SyncClient {
    return this.#client
  }

  async #init(): Promise<void> {
    await this.#store.cleanupTemps().catch(() => {})
    const persisted = await this.#store.readJobs().catch(() => undefined)
    if (persisted !== undefined && Array.isArray(persisted.jobs)) {
      let changed = false
      const jobs: SyncJob[] = []
      for (const raw of persisted.jobs) {
        if (!isRecord(raw)) continue
        const job = raw as unknown as SyncJob
        if (job.state === 'running' || job.state === 'queued') {
          jobs.push({ ...job, state: 'failed', error: 'interrupted', finishedAt: this.#now(), updatedAt: this.#now() })
          changed = true
        } else {
          jobs.push(job)
        }
      }
      this.#history = jobs.slice(-50)
      for (const job of this.#history) {
        const prev = this.#lastByNode.get(job.nodeId)
        if (prev === undefined || prev.updatedAt <= job.updatedAt) this.#lastByNode.set(job.nodeId, job)
      }
      if (changed) await this.#persistJobs()
    }
  }

  dispose(): void {
    for (const active of this.#active.values()) active.controller.abort()
    this.#client.clear()
  }

  /** Resolve once no job is queued or running. */
  waitForIdle(): Promise<void> {
    if (!this.#running && this.#queue.length === 0 && this.#active.size === 0) return Promise.resolve()
    return new Promise(resolve => { this.#idleWaiters.push(resolve) })
  }

  #resolveIdle(): void {
    if (this.#running || this.#queue.length > 0 || this.#active.size > 0) return
    const waiters = this.#idleWaiters.splice(0)
    for (const resolve of waiters) resolve()
  }

  #persistJobs(): Promise<void> {
    const snapshot = this.#history.map(copyJob)
    this.#persistChain = this.#persistChain.then(() => this.#store.writeJobs(snapshot)).catch(() => {})
    return this.#persistChain
  }

  #rememberJob(job: SyncJob): void {
    const copy = copyJob(job)
    const index = this.#history.findIndex(item => item.jobId === copy.jobId)
    if (index >= 0) this.#history[index] = copy
    else this.#history.push(copy)
    if (this.#history.length > 50) this.#history.splice(0, this.#history.length - 50)
    this.#lastByNode.set(copy.nodeId, copy)
    void this.#persistJobs()
  }

  #updateJob(active: ActiveJob, patch: Partial<MutableJob>): void {
    Object.assign(active.record, patch, { updatedAt: this.#now() })
    this.#rememberJob(active.record)
  }

  #assertEnabled(): void {
    if (!this.#enabled) throw new SyncEngineError('sync-disabled', 403, 'sync is disabled')
  }

  #newJob(
    nodeId: string,
    scopes: readonly SyncScope[],
    extra: {
      contentScope?: SyncContentRequest
      mirrorWorkspaces?: readonly string[]
    },
    force: boolean,
  ): ActiveJob {
    const now = this.#now()
    let resolve: () => void = () => {}
    const promise = new Promise<void>(res => { resolve = res })
    const record: MutableJob = {
      jobId: randomUUID(),
      nodeId,
      scopes: [...scopes],
      ...(extra.contentScope === undefined ? {} : { contentScope: extra.contentScope }),
      ...(extra.mirrorWorkspaces === undefined ? {} : { mirrorWorkspaces: [...extra.mirrorWorkspaces] }),
      state: 'queued',
      phase: 'queued',
      done: 0,
      total: 0,
      bytes: 0,
      totalBytes: 0,
      percent: 0,
      startedAt: now,
      updatedAt: now,
    }
    return { record, controller: new AbortController(), force, deferred: { promise, resolve }, errors: [], completed: new Set() }
  }

  #enqueue(active: ActiveJob): void {
    this.#active.set(active.record.nodeId, active)
    this.#queue.push(active)
    this.#rememberJob(active.record)
    void this.#pump()
  }

  async #pump(): Promise<void> {
    if (this.#running) return
    this.#running = true
    try {
      for (;;) {
        const active = this.#queue.shift()
        if (active === undefined) break
        if (active.record.state === 'cancelled') {
          this.#active.delete(active.record.nodeId)
          active.deferred.resolve()
          continue
        }
        this.#current = active
        await this.#runJob(active)
        this.#current = undefined
        this.#active.delete(active.record.nodeId)
        active.deferred.resolve()
      }
    } finally {
      this.#running = false
      this.#resolveIdle()
    }
  }

  async #runJob(active: ActiveJob): Promise<void> {
    const job = active.record
    this.#updateJob(active, { state: 'running', phase: 'prepare' })
    const outcomes: SyncState[] = []
    try {
      if ((job.mirrorWorkspaces?.length ?? 0) > 0) {
        outcomes.push(await this.#runMirror(active))
      }
      for (const scope of job.scopes) {
        if (active.controller.signal.aborted) throw abortError()
        let outcome: SyncState
        if (scope === 'frontend') outcome = await this.#runFrontend(active)
        else if (scope === 'sessionsMeta') outcome = await this.#runSessionsMeta(active)
        else if (scope === 'sessionsContent') outcome = await this.#runSessionsContent(active)
        else outcome = await this.#runWorkspaces(active)
        active.completed.add(scope)
        outcomes.push(outcome)
      }
      if (active.controller.signal.aborted) throw abortError()
      const finalState: SyncJobState = outcomes.length === 0
        ? 'done'
        : outcomes.every(state => state === 'ready') ? 'done'
          : outcomes.some(state => state === 'ready' || state === 'partial' || state === 'unsupported') ? 'partial'
            : outcomes.every(state => state === 'unsupported') ? 'partial' : 'failed'
      const error = active.errors.length > 0 ? active.errors[0] : outcomes.every(state => state === 'ready') ? undefined : undefined
      this.#finishJob(active, finalState, error)
    } catch (error) {
      if (isAbortError(error) || active.controller.signal.aborted) {
        await this.#markScopesCancelled(active)
        this.#finishJob(active, 'cancelled', undefined)
      } else if (error instanceof SyncEngineError) {
        active.errors.push(error.code)
        this.#finishJob(active, 'failed', error.code)
      } else if (error instanceof SyncClientError || error instanceof SyncUnsupportedError || error instanceof SyncTooLargeError) {
        active.errors.push(error.code)
        this.#finishJob(active, 'failed', error.code)
      } else {
        const code = error instanceof Error && error.message !== '' ? error.message.slice(0, 200) : 'sync-failed'
        active.errors.push(code)
        this.#log(`sync: node=${job.nodeId} job=${job.jobId} failed: ${code}`)
        this.#finishJob(active, 'failed', code)
      }
    } finally {
      await this.#store.cleanupTemps().catch(() => {})
      await this.#persistChain
      this.#resolveIdle()
    }
  }

  #finishJob(active: ActiveJob, state: SyncJobState, error: string | undefined): void {
    this.#updateJob(active, {
      state,
      percent: state === 'done' ? 100 : active.record.percent,
      finishedAt: this.#now(),
      ...(error === undefined ? {} : { error }),
    })
  }

  async #markScopesCancelled(active: ActiveJob): Promise<void> {
    const job = active.record
    const manifest = await this.#store.readManifest(job.nodeId)
    let changed = false
    const next: SyncManifest = {
      ...manifest,
      updatedAt: this.#now(),
      sessionsMeta: job.scopes.includes('sessionsMeta') && !active.completed.has('sessionsMeta')
        ? { ...manifest.sessionsMeta, state: 'cancelled' } : manifest.sessionsMeta,
      sessionsContent: job.scopes.includes('sessionsContent') && !active.completed.has('sessionsContent')
        ? { ...manifest.sessionsContent, state: 'cancelled' } : manifest.sessionsContent,
      workspaces: job.scopes.includes('workspaces') && !active.completed.has('workspaces')
        ? { ...manifest.workspaces, state: 'cancelled' } : manifest.workspaces,
    }
    changed = next.sessionsMeta !== manifest.sessionsMeta || next.sessionsContent !== manifest.sessionsContent || next.workspaces !== manifest.workspaces
    if (changed) await this.#store.writeManifest(job.nodeId, next).catch(() => {})
  }

  // ------------------------------------------------------------------ public API

  async overview(): Promise<SyncOverview> {
    await this.ready
    const nodeIds = new Set<string>()
    const center = await this.#client.centralJson('GET', '/central/v1/nodes')
    let titles = new Map<string, string>()
    if (center.ok && isRecord(center.value)) {
      const rows = Array.isArray(center.value['nodes']) ? center.value['nodes'] : []
      for (const row of rows) {
        if (isRecord(row) && isValidSyncId(row['nodeId'])) {
          nodeIds.add(row['nodeId'])
          if (typeof row['title'] === 'string') titles.set(row['nodeId'], row['title'])
        }
      }
    }
    for (const nodeId of await this.#store.listNodeIds()) nodeIds.add(nodeId)
    for (const nodeId of this.#lastByNode.keys()) nodeIds.add(nodeId)
    const nodes: Record<string, SyncNodeOverview> = {}
    let totalUsedBytes = 0
    let totalMirrorsBytes = 0
    for (const nodeId of [...nodeIds].sort()) {
      const manifest = await this.#store.readManifest(nodeId)
      const active = this.#active.get(nodeId)
      const frontend = await this.#frontendStatus(nodeId, manifest)
      const usedBytes = await this.#store.nodeBytes(nodeId).catch(() => 0)
      const mirrorsBytes = await this.#store.directoryBytes(this.#store.mirrorsDir(nodeId)).catch(() => 0)
      totalUsedBytes += usedBytes
      totalMirrorsBytes += mirrorsBytes
      const quota: SyncQuota = {
        usedBytes,
        maxBytes: this.#limits.snapshotMaxBytes,
        mirrorsBytes,
        mirrorsMaxBytes: this.#limits.mirrorsMaxBytes,
      }
      const sessionsContentState = manifest.sessionsContent.state
      const contentEntries = Object.values(manifest.sessionsContent.sessions)
      const contentBytes = contentEntries.reduce((sum, entry) => sum + entry.bytes, 0)
      const contentDone = contentEntries.filter(entry => entry.state === 'ready').length
      const workspaceFiles = Object.values(manifest.workspaces.files)
      const filesEntries = workspaceFiles.reduce((sum, entry) => sum + entry.entries, 0)
      const filesBytes = workspaceFiles.reduce((sum, entry) => sum + entry.bytes, 0)
      const base: SyncNodeOverview = {
        frontend,
        sessionsMeta: statusFromManifestState(manifest.sessionsMeta.state, {
          ...(manifest.sessionsMeta.updatedAt === 0 ? {} : { updatedAt: manifest.sessionsMeta.updatedAt }),
          done: manifest.sessionsMeta.count,
          total: manifest.sessionsMeta.count,
          percent: manifest.sessionsMeta.state === 'ready' ? 100 : 0,
        }),
        sessionsContent: statusFromManifestState(sessionsContentState, {
          ...(manifest.sessionsContent.lastRunAt === 0 ? {} : { updatedAt: manifest.sessionsContent.lastRunAt }),
          done: contentDone,
          total: contentEntries.length,
          bytes: contentBytes,
          percent: percentOf(contentDone, contentEntries.length),
        }),
        workspaces: statusFromManifestState(manifest.workspaces.state, {
          ...(manifest.workspaces.updatedAt === 0 ? {} : { updatedAt: manifest.workspaces.updatedAt }),
          done: manifest.workspaces.count,
          total: manifest.workspaces.count,
          percent: manifest.workspaces.state === 'ready' ? 100 : 0,
        }),
        files: statusFromManifestState(manifest.workspaces.state === 'idle' ? 'idle' : manifest.workspaces.state, {
          done: filesEntries,
          total: filesEntries,
          bytes: filesBytes,
          percent: manifest.workspaces.state === 'ready' ? 100 : 0,
        }),
        quota,
        updatedAt: manifest.updatedAt,
      }
      const merged = this.#mergeActiveJob(base, active)
      nodes[nodeId] = titles.has(nodeId) ? merged : merged
    }
    return {
      machineId: this.#store.machineId,
      enabled: this.#enabled,
      snapshotRoot: this.#store.machineDir(),
      nodes,
      quota: {
        usedBytes: totalUsedBytes,
        maxBytes: this.#limits.snapshotMaxBytes,
        mirrorsBytes: totalMirrorsBytes,
        mirrorsMaxBytes: this.#limits.mirrorsMaxBytes,
      },
    }
  }

  #mergeActiveJob(node: SyncNodeOverview, active: ActiveJob | undefined): SyncNodeOverview {
    if (active === undefined) return node
    const job = copyJob(active.record)
    const state: SyncState = job.state === 'running' ? 'running' : 'queued'
    const patch: Partial<SyncScopeStatus> = {
      state,
      done: job.done,
      total: job.total,
      bytes: job.bytes,
      totalBytes: job.totalBytes,
      percent: job.percent,
      startedAt: job.startedAt,
      updatedAt: job.updatedAt,
      ...(job.current === undefined ? {} : { message: job.current }),
    }
    const next: SyncNodeOverview = {
      ...node,
      frontend: job.scopes.includes('frontend') ? { ...node.frontend, ...patch } : node.frontend,
      sessionsMeta: job.scopes.includes('sessionsMeta') ? { ...node.sessionsMeta, ...patch } : node.sessionsMeta,
      sessionsContent: job.scopes.includes('sessionsContent') ? { ...node.sessionsContent, ...patch } : node.sessionsContent,
      workspaces: job.scopes.includes('workspaces') ? { ...node.workspaces, ...patch } : node.workspaces,
      files: job.scopes.includes('workspaces') ? { ...node.files, ...patch } : node.files,
      activeJob: job,
    }
    return next
  }

  async #frontendStatus(nodeId: string, manifest: SyncManifest): Promise<SyncScopeStatus> {
    const now = this.#now()
    const cached = this.#warmCache.get(nodeId)
    if (cached !== undefined && now - cached.at < this.#warmCacheMs) return cached.status
    const reply = await this.#client.warmStatus(nodeId)
    let status: SyncScopeStatus
    if (reply.ok) {
      const warm = parseWarmStatus(reply.value)
      const state = warmStateToSync(warm.state)
      status = {
        state,
        percent: warm.percent ?? percentOf(warm.done ?? 0, warm.total ?? 0),
        done: warm.done ?? 0,
        total: warm.total ?? 0,
        bytes: warm.bytes ?? 0,
        totalBytes: warm.totalBytes ?? 0,
        ...(warm.rev === undefined ? {} : { message: warm.rev }),
        ...(warm.error === undefined ? {} : { error: warm.error }),
        ...(warm.startedAt === undefined ? {} : { startedAt: warm.startedAt }),
        ...(warm.finishedAt === undefined ? {} : { finishedAt: warm.finishedAt }),
        ...(warm.cachedAt === undefined ? {} : { updatedAt: warm.cachedAt }),
      }
    } else if (reply.status === 403 || reply.status === 404 || reply.status === 405 || reply.status === 501) {
      status = statusFromManifestState('unsupported', { error: reply.error ?? 'warm-unsupported' })
    } else {
      // Center unreachable/broken: fall back to the last local snapshot state.
      const fallback = manifest.frontend.state
      status = statusFromManifestState(fallback === 'idle' ? 'idle' : fallback, {
        done: manifest.frontend.assets,
        total: manifest.frontend.assets,
        bytes: manifest.frontend.bytes,
        ...(manifest.frontend.error === null ? {} : { error: manifest.frontend.error }),
        ...(manifest.frontend.cachedAt === null ? {} : { updatedAt: manifest.frontend.cachedAt }),
      })
    }
    this.#warmCache.set(nodeId, { at: now, status })
    return status
  }

  async start(request: SyncStartRequest): Promise<{ jobId: string; state: SyncJobState }> {
    await this.ready
    this.#assertEnabled()
    if (!isValidSyncId(request.nodeId)) throw new SyncEngineError('bad-request', 400, 'invalid node id')
    if (request.scopes.length === 0) throw new SyncEngineError('bad-request', 400, 'no scopes selected')
    this.#assertNoActiveJob(request.nodeId)
    const active = this.#newJob(request.nodeId, request.scopes, {
      ...(request.content === undefined ? {} : { contentScope: request.content }),
    }, request.force === true)
    const jobId = active.record.jobId
    this.#enqueue(active)
    return { jobId, state: 'queued' }
  }

  async mirror(nodeId: string, workspaceId: string): Promise<{ jobId: string; state: SyncJobState }> {
    await this.ready
    this.#assertEnabled()
    if (!isValidSyncId(nodeId) || !isValidSyncId(workspaceId)) throw new SyncEngineError('bad-request', 400, 'invalid id')
    this.#assertNoActiveJob(nodeId)
    const active = this.#newJob(nodeId, [], { mirrorWorkspaces: [workspaceId] }, false)
    const jobId = active.record.jobId
    this.#enqueue(active)
    return { jobId, state: 'queued' }
  }

  #assertNoActiveJob(nodeId: string): void {
    const current = this.#active.get(nodeId)
    if (current !== undefined && (current.record.state === 'queued' || current.record.state === 'running')) {
      throw new SyncEngineError('job-active', 409, 'a sync job is already active for this node')
    }
  }

  async cancel(nodeId: string): Promise<{ state: SyncJobState | 'idle' }> {
    await this.ready
    if (!isValidSyncId(nodeId)) throw new SyncEngineError('bad-request', 400, 'invalid node id')
    const active = this.#active.get(nodeId)
    if (active === undefined) return { state: 'idle' }
    if (active.record.scopes.includes('frontend')) {
      await this.#client.warmCancel(nodeId).catch(() => {})
    }
    if (active.record.state === 'queued') {
      const index = this.#queue.indexOf(active)
      if (index >= 0) this.#queue.splice(index, 1)
      this.#finishJob(active, 'cancelled', undefined)
      this.#active.delete(nodeId)
      active.deferred.resolve()
      this.#resolveIdle()
      return { state: 'cancelled' }
    }
    active.controller.abort()
    await active.deferred.promise
    return { state: active.record.state }
  }

  async retry(nodeId: string): Promise<{ jobId: string; state: SyncJobState }> {
    await this.ready
    this.#assertEnabled()
    if (!isValidSyncId(nodeId)) throw new SyncEngineError('bad-request', 400, 'invalid node id')
    this.#assertNoActiveJob(nodeId)
    const last = this.#lastByNode.get(nodeId)
    if (last === undefined) throw new SyncEngineError('no-job', 404, 'no previous job to retry')
    const active = this.#newJob(nodeId, last.scopes, {
      ...(last.contentScope === undefined ? {} : { contentScope: last.contentScope }),
      ...(last.mirrorWorkspaces === undefined ? {} : { mirrorWorkspaces: last.mirrorWorkspaces }),
    }, false)
    const jobId = active.record.jobId
    this.#enqueue(active)
    return { jobId, state: 'queued' }
  }

  async remove(nodeId: string, what: SyncDeleteWhat, workspaceId?: string): Promise<{ ok: true }> {
    await this.ready
    if (!isValidSyncId(nodeId)) throw new SyncEngineError('bad-request', 400, 'invalid node id')
    if (workspaceId !== undefined && !isValidSyncId(workspaceId)) throw new SyncEngineError('bad-request', 400, 'invalid workspace id')
    if (what !== 'snapshot' && what !== 'mirror' && what !== 'all') throw new SyncEngineError('bad-request', 400, 'invalid delete target')
    const active = this.#active.get(nodeId)
    if (active !== undefined) {
      active.controller.abort()
      if (active.record.state === 'queued') {
        const index = this.#queue.indexOf(active)
        if (index >= 0) this.#queue.splice(index, 1)
        active.deferred.resolve()
      } else {
        await active.deferred.promise.catch(() => {})
      }
      this.#active.delete(nodeId)
    }
    if (what === 'all') {
      await this.#store.removeNode(nodeId)
    } else if (what === 'snapshot') {
      await this.#store.removeSnapshotData(nodeId)
    } else {
      await this.#store.removeMirror(nodeId, workspaceId)
      await this.#clearMirrorState(nodeId, workspaceId)
    }
    return { ok: true }
  }

  async #clearMirrorState(nodeId: string, workspaceId?: string): Promise<void> {
    const manifest = await this.#store.readManifest(nodeId)
    if (manifest.workspaces.files === undefined || Object.keys(manifest.workspaces.files).length === 0) return
    const files: Record<string, SyncManifestWorkspaceFile> = { ...manifest.workspaces.files }
    let changed = false
    for (const [wid, entry] of Object.entries(files)) {
      if (workspaceId !== undefined && wid !== workspaceId) continue
      if (entry.mirroredAt === 0 && entry.state !== 'mirrored' && entry.state !== 'mirroring') continue
      files[wid] = {
        ...entry,
        state: entry.truncated ? 'truncated' : 'listed',
        mirroredAt: 0,
        error: null,
      }
      changed = true
    }
    if (changed) {
      await this.#store.writeManifest(nodeId, {
        ...manifest,
        updatedAt: this.#now(),
        workspaces: { ...manifest.workspaces, files },
      })
    }
  }

  async workspaces(nodeId: string): Promise<{ workspaces: unknown[]; quota: SyncQuota }> {
    await this.ready
    if (!isValidSyncId(nodeId)) throw new SyncEngineError('bad-request', 400, 'invalid node id')
    const index = await this.#store.readWorkspacesIndex(nodeId)
    const manifest = await this.#store.readManifest(nodeId)
    const list = index?.workspaces ?? []
    const workspaces = []
    for (const workspace of list) {
      const fileEntry = manifest.workspaces.files[workspace.workspaceId]
      const mirrorManifest = await this.#store.readMirrorManifest(nodeId, workspace.workspaceId)
      const mirror = mirrorManifest === undefined ? null : {
        slug: mirrorManifest.slug,
        files: Object.keys(mirrorManifest.files).length,
        bytes: Object.values(mirrorManifest.files).reduce((sum, item) => sum + item.bytes, 0),
        updatedAt: mirrorManifest.updatedAt,
        sourceMissing: mirrorManifest.sourceMissing,
        skipped: mirrorManifest.skipped,
      }
      const files = fileEntry === undefined ? null : {
        state: fileEntry.state,
        entries: fileEntry.entries,
        bytes: fileEntry.bytes,
        truncated: fileEntry.truncated,
        ...(fileEntry.mirroredAt > 0 ? { mirroredAt: fileEntry.mirroredAt } : {}),
        error: fileEntry.error,
      }
      workspaces.push({
        ...workspace,
        sessionCount: workspace.sessionIds.length,
        files,
        mirror,
      })
    }
    const usedBytes = await this.#store.nodeBytes(nodeId).catch(() => 0)
    const mirrorsBytes = await this.#store.directoryBytes(this.#store.mirrorsDir(nodeId)).catch(() => 0)
    return {
      workspaces,
      quota: {
        usedBytes,
        maxBytes: this.#limits.snapshotMaxBytes,
        mirrorsBytes,
        mirrorsMaxBytes: this.#limits.mirrorsMaxBytes,
      },
    }
  }

  async files(nodeId: string, workspaceId: string, offset: number, limit: number): Promise<{
    files: readonly SyncWorkspaceFileEntry[]
    truncated: boolean
    total: number
    workspaceId: string
  }> {
    await this.ready
    if (!isValidSyncId(nodeId) || !isValidSyncId(workspaceId)) throw new SyncEngineError('bad-request', 400, 'invalid id')
    const data = await this.#store.readWorkspaceFiles(nodeId, workspaceId)
    if (data === undefined) return { files: [], truncated: false, total: 0, workspaceId }
    const all = data.entries
    const page = all.slice(offset, offset + limit)
    return { files: page, truncated: data.truncated, total: all.length, workspaceId }
  }

  async sessions(nodeId: string, offset: number, limit: number): Promise<{ sessions: unknown[]; total: number }> {
    await this.ready
    if (!isValidSyncId(nodeId)) throw new SyncEngineError('bad-request', 400, 'invalid node id')
    const index = await this.#store.readSessionsIndex(nodeId)
    const workspacesIndex = await this.#store.readWorkspacesIndex(nodeId)
    const manifest = await this.#store.readManifest(nodeId)
    const all = index?.sessions ?? []
    const workspaceOf = new Map<string, string>()
    for (const workspace of workspacesIndex?.workspaces ?? []) {
      for (const sessionId of workspace.sessionIds) {
        if (!workspaceOf.has(sessionId)) workspaceOf.set(sessionId, workspace.workspaceId)
      }
    }
    const page = all.slice(offset, offset + limit).map(session => {
      const snapshot = manifest.sessionsContent.sessions[session.sessionId]
      const workspaceId = workspaceOf.get(session.sessionId)
      return {
        ...session,
        archived: session.archived === true,
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(snapshot === undefined ? {} : { state: snapshot.state }),
        ...(snapshot !== undefined && snapshot.error !== null ? { error: snapshot.error } : {}),
        snapshot: snapshot ?? null,
      }
    })
    return { sessions: page, total: all.length }
  }

  async session(nodeId: string, sessionId: string, offset: number, limit: number): Promise<{
    meta: Record<string, unknown>
    events: readonly unknown[]
    nextOffset: number | null
    total: number
  }> {
    await this.ready
    if (!isValidSyncId(nodeId) || !isValidSyncId(sessionId)) throw new SyncEngineError('bad-request', 400, 'invalid id')
    const manifest = await this.#store.readManifest(nodeId)
    const entry = manifest.sessionsContent.sessions[sessionId]
    const metaFile = await this.#store.readSessionMeta(nodeId, sessionId)
    if (entry === undefined && metaFile === undefined) throw new SyncEngineError('session-not-found', 404, 'session snapshot not found')
    let viewer = await this.#store.readSessionViewer<{
      header?: unknown
      title?: string
      events?: unknown[]
      total?: number
      files?: unknown[]
      media?: unknown[]
    }>(nodeId, sessionId)
    if (viewer === undefined) {
      const zip = await this.#store.readSessionExport(nodeId, sessionId)
      if (zip === undefined) throw new SyncEngineError('session-not-found', 404, 'session export not found')
      const built = buildSessionViewFromZip(zip, {
        maxEntries: this.#limits.zipMaxEntries,
        maxEntryBytes: this.#limits.zipMaxEntryBytes,
        maxTotalBytes: this.#limits.zipMaxTotalBytes,
      })
      viewer = { header: built.header, title: built.title, events: [...built.events], total: built.total, files: [...built.files], media: [...built.media] }
      await this.#store.writeSessionViewer(nodeId, sessionId, viewer).catch(() => {})
    }
    const events = viewer.events ?? []
    const total = viewer.total ?? events.length
    const page = events.slice(offset, offset + limit)
    const nextOffset = offset + page.length < total ? offset + page.length : null
    const viewerTitle = typeof viewer.title === 'string' ? viewer.title.trim() : ''
    const meta = {
      sessionId,
      title: viewerTitle !== '' ? viewerTitle : (metaFile?.title ?? entry?.title ?? ''),
      updatedAt: metaFile?.updatedAt ?? entry?.updatedAt ?? 0,
      state: metaFile?.state ?? entry?.state ?? 'unknown',
      sha256: metaFile?.sha256 ?? entry?.sha256 ?? '',
      bytes: metaFile?.bytes ?? entry?.bytes ?? 0,
      syncedAt: metaFile?.syncedAt ?? entry?.syncedAt ?? 0,
      error: metaFile?.error ?? entry?.error ?? null,
      ...(entry?.sourceMissing === true ? { sourceMissing: true } : {}),
      header: viewer.header ?? null,
      files: viewer.files ?? [],
      media: viewer.media ?? [],
    }
    return { meta, events: page, nextOffset, total }
  }

  // ------------------------------------------------------------------ helpers

  async #withRetry<T>(fn: () => Promise<T>, signal: AbortSignal): Promise<T> {
    let lastError: unknown
    for (let attempt = 0; attempt <= this.#retryDelays.length; attempt += 1) {
      if (signal.aborted) throw abortError()
      try {
        return await fn()
      } catch (error) {
        if (signal.aborted) throw abortError()
        if (!isRetryable(error)) throw error
        lastError = error
        const delay = this.#retryDelays[attempt]
        if (delay === undefined) break
        await abortableSleep(defaultSleep, delay, signal)
      }
    }
    throw lastError instanceof Error ? lastError : new SyncClientError('node-request-failed', 'request failed', 0)
  }

  async #ensureMetadata(active: ActiveJob): Promise<NodeMetadata> {
    if (active.metadata !== undefined) return active.metadata
    const nodeId = active.record.nodeId
    const signal = active.controller.signal
    const sessions = await this.#withRetry(() => this.#client.listSessions(nodeId, signal), signal)
    let baseline: WorkspaceBaseline | undefined
    try {
      baseline = await this.#client.workspaceBaseline(nodeId, signal)
    } catch (error) {
      if (signal.aborted) throw abortError()
      if (error instanceof SyncUnsupportedError || error instanceof SyncClientError) baseline = undefined
      else throw error
    }
    const archived = new Set(baseline?.archivedSessionIds ?? [])
    const pinned = new Set(baseline?.pinnedSessionIds ?? [])
    const normalizedSessions: SyncSessionSummary[] = sessions.map(session => ({
      ...session,
      archived: archived.has(session.sessionId),
      pinned: pinned.has(session.sessionId),
    }))
    const now = this.#now()
    const manifest = await this.#store.readManifest(nodeId)
    const hash = sha256Hex(JSON.stringify(normalizedSessions.map(session => [session.sessionId, session.updatedAt]))).slice(0, 16)
    await this.#store.writeSessionsIndex(nodeId, {
      nodeId,
      fetchedAt: now,
      count: normalizedSessions.length,
      sessions: normalizedSessions,
      ...(baseline === undefined ? {} : {
        archivedSessionIds: baseline.archivedSessionIds,
        pinnedSessionIds: baseline.pinnedSessionIds,
      }),
    })
    if (baseline !== undefined) {
      await this.#store.writeWorkspacesIndex(nodeId, {
        nodeId,
        fetchedAt: now,
        workspaces: baseline.items,
        archivedSessionIds: baseline.archivedSessionIds,
        pinnedSessionIds: baseline.pinnedSessionIds,
      })
    } else {
      await this.#store.writeWorkspacesIndex(nodeId, { nodeId, fetchedAt: now, workspaces: [], unsupported: true })
    }
    const nextManifest: SyncManifest = {
      ...manifest,
      updatedAt: now,
      sessionsMeta: { state: 'ready', updatedAt: now, count: normalizedSessions.length, hash },
      workspaces: baseline === undefined
        ? { ...manifest.workspaces, state: manifest.workspaces.state === 'ready' || manifest.workspaces.state === 'partial' ? manifest.workspaces.state : 'unsupported' }
        : { ...manifest.workspaces, count: baseline.items.length },
    }
    await this.#store.writeManifest(nodeId, nextManifest)
    const metadata: NodeMetadata = { sessions: normalizedSessions, baseline, fetchedAt: now }
    active.metadata = metadata
    return metadata
  }

  async #runSessionsMeta(active: ActiveJob): Promise<SyncState> {
    const nodeId = active.record.nodeId
    this.#updateJob(active, { phase: 'sessionsMeta', current: 'session/list + workspaces' })
    try {
      const metadata = await this.#ensureMetadata(active)
      this.#updateJob(active, {
        phase: 'sessionsMeta',
        done: metadata.sessions.length,
        total: metadata.sessions.length,
        percent: 100,
      })
      return 'ready'
    } catch (error) {
      if (isAbortError(error) || active.controller.signal.aborted) throw abortError()
      if (error instanceof SyncUnsupportedError) {
        const manifest = await this.#store.readManifest(nodeId)
        await this.#store.writeManifest(nodeId, {
          ...manifest,
          updatedAt: this.#now(),
          sessionsMeta: { ...manifest.sessionsMeta, state: 'unsupported' },
        })
        return 'unsupported'
      }
      const code = error instanceof SyncClientError ? error.code : 'metadata-failed'
      const manifest = await this.#store.readManifest(nodeId)
      await this.#store.writeManifest(nodeId, {
        ...manifest,
        updatedAt: this.#now(),
        sessionsMeta: { ...manifest.sessionsMeta, state: 'failed' },
        lastError: code,
      })
      active.errors.push(code)
      return 'failed'
    }
  }

  async #runFrontend(active: ActiveJob): Promise<SyncState> {
    const nodeId = active.record.nodeId
    const signal = active.controller.signal
    this.#updateJob(active, { phase: 'frontend', current: 'warm' })
    const setFrontend = async (patch: Partial<SyncManifest['frontend']>): Promise<void> => {
      const manifest = await this.#store.readManifest(nodeId)
      await this.#store.writeManifest(nodeId, {
        ...manifest,
        updatedAt: this.#now(),
        frontend: { ...manifest.frontend, ...patch },
      })
    }
    try {
      const started = await this.#client.warmStart(nodeId, active.force, signal)
      if (!started.ok) {
        if (started.status === 403 || started.status === 404 || started.status === 405 || started.status === 501) {
          await setFrontend({ state: 'unsupported', error: started.error ?? 'warm-unsupported' })
          return 'unsupported'
        }
        const code = started.error ?? `warm-http-${String(started.status)}`
        await setFrontend({ state: 'failed', error: code })
        active.errors.push(code)
        return 'failed'
      }
      let status = parseWarmStatus(started.value)
      for (;;) {
        if (signal.aborted) throw abortError()
        const done = status.done ?? 0
        const total = status.total ?? 0
        this.#updateJob(active, {
          phase: 'frontend',
          current: status.phase ?? 'warm',
          done,
          total,
          bytes: status.bytes ?? 0,
          totalBytes: status.totalBytes ?? 0,
          percent: status.percent ?? percentOf(done, total),
        })
        if (status.state !== 'running' && status.state !== 'queued') break
        await abortableSleep(defaultSleep, this.#limits.warmPollMs, signal)
        const polled = await this.#client.warmStatus(nodeId, signal)
        if (!polled.ok) {
          if (polled.status === 403 || polled.status === 404 || polled.status === 405 || polled.status === 501) {
            await setFrontend({ state: 'unsupported', error: polled.error ?? 'warm-unsupported' })
            return 'unsupported'
          }
          const code = polled.error ?? `warm-http-${String(polled.status)}`
          await setFrontend({ state: 'failed', error: code })
          active.errors.push(code)
          return 'failed'
        }
        status = parseWarmStatus(polled.value)
      }
      const state = warmStateToSync(status.state)
      const now = this.#now()
      await setFrontend({
        rev: status.rev ?? null,
        assets: status.done ?? status.total ?? 0,
        bytes: status.bytes ?? 0,
        state,
        cachedAt: state === 'ready' ? (status.cachedAt ?? now) : null,
        error: status.error ?? null,
      })
      this.#updateJob(active, {
        done: status.done ?? status.total ?? 0,
        total: status.total ?? status.done ?? 0,
        bytes: status.bytes ?? 0,
        totalBytes: status.totalBytes ?? 0,
        percent: state === 'ready' ? 100 : (status.percent ?? 0),
      })
      if (state === 'failed' && status.error !== undefined) active.errors.push(status.error)
      return state === 'running' ? 'failed' : state
    } catch (error) {
      if (isAbortError(error) || signal.aborted) throw abortError()
      const code = error instanceof SyncClientError ? error.code : 'warm-failed'
      await setFrontend({ state: 'failed', error: code }).catch(() => {})
      active.errors.push(code)
      return 'failed'
    }
  }

  async #runSessionsContent(active: ActiveJob): Promise<SyncState> {
    const nodeId = active.record.nodeId
    const signal = active.controller.signal
    const limits = this.#limits
    this.#updateJob(active, { phase: 'sessionsContent', current: 'metadata' })
    let metadata: NodeMetadata
    try {
      metadata = await this.#ensureMetadata(active)
    } catch (error) {
      if (isAbortError(error) || signal.aborted) throw abortError()
      const code = error instanceof SyncClientError ? error.code : 'metadata-failed'
      const manifest = await this.#store.readManifest(nodeId)
      await this.#store.writeManifest(nodeId, {
        ...manifest,
        updatedAt: this.#now(),
        sessionsContent: { ...manifest.sessionsContent, state: 'failed', lastRunAt: this.#now() },
        lastError: code,
      })
      active.errors.push(code)
      return 'failed'
    }
    const content: SyncContentRequest = active.record.contentScope ?? { mode: 'workspace' }
    const mode = content.mode
    let targets: SyncSessionSummary[]
    if (mode === 'all') {
      targets = [...metadata.sessions]
    } else if (mode === 'selected') {
      const wantedWorkspaces = new Set(content.workspaceIds ?? [])
      const wantedSessions = new Set(content.sessionIds ?? [])
      for (const workspace of metadata.baseline?.items ?? []) {
        if (wantedWorkspaces.has(workspace.workspaceId)) for (const sid of workspace.sessionIds) wantedSessions.add(sid)
      }
      targets = metadata.sessions.filter(session => wantedSessions.has(session.sessionId))
    } else {
      if (metadata.baseline === undefined) {
        const manifest = await this.#store.readManifest(nodeId)
        await this.#store.writeManifest(nodeId, {
          ...manifest,
          updatedAt: this.#now(),
          sessionsContent: { ...manifest.sessionsContent, state: 'unsupported', lastRunAt: this.#now(), scope: { mode } },
          lastError: 'workspace-baseline-unavailable',
        })
        return 'unsupported'
      }
      const ids = new Set<string>()
      for (const workspace of metadata.baseline.items) for (const sid of workspace.sessionIds) ids.add(sid)
      targets = metadata.sessions.filter(session => ids.has(session.sessionId))
    }

    const manifest0 = await this.#store.readManifest(nodeId)
    const manifestSessions: Record<string, SyncManifestSessionEntry> = { ...manifest0.sessionsContent.sessions }
    let failureCount = 0
    let readyCount = 0
    let quotaError: string | undefined
    let unsupported = false
    let usedBytes = await this.#store.nodeBytes(nodeId).catch(() => 0)
    this.#updateJob(active, { phase: 'sessionsContent', current: 'session.export', done: 0, total: targets.length, percent: 0, bytes: 0, totalBytes: 0 })

    try {
      for (let index = 0; index < targets.length; index += 1) {
        if (signal.aborted) throw abortError()
        const session = targets[index]
        if (session === undefined) continue
        const existing = manifestSessions[session.sessionId]
        const now = this.#now()
        if (!active.force && existing !== undefined && existing.state === 'ready' && existing.updatedAt === session.updatedAt) {
          readyCount += 1
          this.#updateJob(active, { done: index + 1, total: targets.length, percent: percentOf(index + 1, targets.length), current: session.sessionId })
          continue
        }
        if (usedBytes >= limits.snapshotMaxBytes) {
          quotaError = 'quota-exceeded'
          break
        }
        this.#updateJob(active, { current: session.sessionId })
        let outcome: SyncManifestSessionEntry
        try {
          const data = await this.#withRetry(() => this.#client.fetchExport(nodeId, session.sessionId, {
            maxBytes: limits.maxSessionZipBytes,
            signal,
            onBytes: async (bytes) => {
              await this.#limiter.consume(bytes, signal)
              active.record.bytes += bytes
              this.#updateJob(active, { bytes: active.record.bytes })
            },
          }), signal)
          if (usedBytes + data.length > limits.snapshotMaxBytes) {
            quotaError = 'quota-exceeded'
            break
          }
          const sha256 = sha256Hex(data)
          await this.#store.writeSessionExport(nodeId, session.sessionId, data)
          let viewerOk = true
          try {
            const built = buildSessionViewFromZip(data, {
              maxEntries: limits.zipMaxEntries,
              maxEntryBytes: limits.zipMaxEntryBytes,
              maxTotalBytes: limits.zipMaxTotalBytes,
            })
            await this.#store.writeSessionViewer(nodeId, session.sessionId, {
              header: built.header,
              title: built.title,
              events: built.events,
              total: built.total,
              files: built.files,
              media: built.media,
              descendants: built.descendants,
            })
          } catch {
            viewerOk = false
          }
          outcome = {
            updatedAt: session.updatedAt,
            sha256,
            bytes: data.length,
            syncedAt: now,
            state: viewerOk ? 'ready' : 'failed',
            error: viewerOk ? null : 'zip-invalid',
            ...(session.title === '' ? {} : { title: session.title }),
          }
          if (viewerOk) readyCount += 1
          else failureCount += 1
          usedBytes += data.length
        } catch (error) {
          if (isAbortError(error) || signal.aborted) throw abortError()
          if (error instanceof SyncTooLargeError) {
            outcome = {
              updatedAt: session.updatedAt,
              sha256: '',
              bytes: 0,
              syncedAt: now,
              state: 'too-large',
              error: 'too-large',
              ...(session.title === '' ? {} : { title: session.title }),
            }
            failureCount += 1
          } else if (error instanceof SyncUnsupportedError) {
            outcome = {
              updatedAt: session.updatedAt,
              sha256: '',
              bytes: 0,
              syncedAt: now,
              state: 'unsupported',
              error: 'unsupported',
              ...(session.title === '' ? {} : { title: session.title }),
            }
            unsupported = true
            failureCount += 1
          } else {
            const code = error instanceof SyncClientError ? error.code : 'export-failed'
            outcome = {
              updatedAt: session.updatedAt,
              sha256: '',
              bytes: 0,
              syncedAt: now,
              state: 'failed',
              error: code,
              ...(session.title === '' ? {} : { title: session.title }),
            }
            failureCount += 1
          }
        }
        manifestSessions[session.sessionId] = outcome
        await this.#store.writeSessionMeta(nodeId, session.sessionId, {
          sessionId: session.sessionId,
          title: session.title,
          updatedAt: outcome.updatedAt,
          state: outcome.state,
          sha256: outcome.sha256,
          bytes: outcome.bytes,
          syncedAt: outcome.syncedAt,
          error: outcome.error,
          ...(outcome.sourceMissing === true ? { sourceMissing: true } : {}),
        })
        this.#updateJob(active, {
          done: index + 1,
          total: targets.length,
          percent: percentOf(index + 1, targets.length),
          current: session.sessionId,
        })
      }

      // Keep snapshots for sessions that disappeared from the source list.
      const liveIds = new Set(metadata.sessions.map(session => session.sessionId))
      for (const [sid, entry] of Object.entries(manifestSessions)) {
        if (liveIds.has(sid)) continue
        if (entry.sourceMissing === true) continue
        const marked: SyncManifestSessionEntry = { ...entry, sourceMissing: true }
        manifestSessions[sid] = marked
        const oldMeta = await this.#store.readSessionMeta(nodeId, sid).catch(() => undefined)
        if (oldMeta !== undefined) {
          await this.#store.writeSessionMeta(nodeId, sid, { ...oldMeta, sourceMissing: true }).catch(() => {})
        }
      }

      const finishedAt = this.#now()
      let state: SyncState
      if (unsupported && readyCount === 0 && failureCount > 0) state = 'unsupported'
      else if (quotaError !== undefined) state = readyCount > 0 ? 'partial' : 'failed'
      else if (failureCount > 0) state = readyCount > 0 ? 'partial' : 'failed'
      else state = 'ready'
      const manifest = await this.#store.readManifest(nodeId)
      await this.#store.writeManifest(nodeId, {
        ...manifest,
        updatedAt: finishedAt,
        sessionsContent: {
          state,
          lastRunAt: finishedAt,
          scope: { mode },
          sessions: manifestSessions,
        },
        lastError: quotaError ?? (failureCount > 0 ? 'session-failures' : manifest.lastError),
      })
      if (quotaError !== undefined) active.errors.push(quotaError)
      return state
    } catch (error) {
      if (isAbortError(error) || signal.aborted) {
        const manifest = await this.#store.readManifest(nodeId)
        await this.#store.writeManifest(nodeId, {
          ...manifest,
          updatedAt: this.#now(),
          sessionsContent: { state: 'cancelled', lastRunAt: this.#now(), scope: { mode }, sessions: manifestSessions },
        }).catch(() => {})
        throw abortError()
      }
      const code = error instanceof SyncEngineError ? error.code : error instanceof SyncClientError ? error.code : undefined
      const manifest = await this.#store.readManifest(nodeId)
      await this.#store.writeManifest(nodeId, {
        ...manifest,
        updatedAt: this.#now(),
        sessionsContent: { state: 'failed', lastRunAt: this.#now(), scope: { mode }, sessions: manifestSessions },
        lastError: typeof code === 'string' ? code : 'sessions-content-failed',
      }).catch(() => {})
      throw error
    }
  }

  async #listWorkspaceFiles(nodeId: string, workspace: SyncWorkspaceMeta, signal: AbortSignal): Promise<{
    entries: SyncWorkspaceFileEntry[]
    truncated: boolean
  }> {
    const scopeSessionId = workspace.sessionIds[0]
    if (scopeSessionId === undefined) throw new SyncClientError('no-session', 'workspace has no session to scope file listing')
    const limits = this.#limits
    const entries: SyncWorkspaceFileEntry[] = []
    let truncated = false
    const queue: Array<{ path: string; rel: string; depth: number }> = [{ path: '.', rel: '', depth: 0 }]
    while (queue.length > 0) {
      if (signal.aborted) throw abortError()
      const item = queue.shift()
      if (item === undefined) break
      const listing: WorkspaceListing = await this.#withRetry(
        () => this.#client.listWorkspaceFiles(nodeId, scopeSessionId, item.path, signal),
        signal,
      )
      if (listing.truncated) truncated = true
      for (const entry of listing.entries) {
        const rel = normalizeSyncRelPath(item.rel === '' ? entry.name : `${item.rel}/${entry.name}`)
        if (rel === undefined) continue
        if (entry.type === 'other') continue
        if (entries.length >= limits.workspaceListMaxEntries) { truncated = true; break }
        entries.push({
          relPath: rel,
          kind: entry.type === 'directory' ? 'dir' : 'file',
          ...(entry.size === undefined ? {} : { size: entry.size }),
          ...(entry.mtime === undefined ? {} : { mtime: entry.mtime }),
        })
        if (entry.type === 'directory' && item.depth + 1 < limits.workspaceListMaxDepth) {
          const exclusion = mirrorExclusionReason(rel)
          if (exclusion !== undefined && exclusion.startsWith('excluded-dir:')) continue
          queue.push({ path: rel, rel, depth: item.depth + 1 })
        }
        if (entries.length >= limits.workspaceListMaxEntries) truncated = true
      }
      if (truncated && entries.length >= limits.workspaceListMaxEntries) break
    }
    return { entries, truncated }
  }

  async #runWorkspaces(active: ActiveJob): Promise<SyncState> {
    const nodeId = active.record.nodeId
    const signal = active.controller.signal
    this.#updateJob(active, { phase: 'workspaces', current: 'workspaces baseline' })
    let metadata: NodeMetadata
    try {
      metadata = await this.#ensureMetadata(active)
    } catch (error) {
      if (isAbortError(error) || signal.aborted) throw abortError()
      const manifest = await this.#store.readManifest(nodeId)
      await this.#store.writeManifest(nodeId, {
        ...manifest,
        updatedAt: this.#now(),
        workspaces: { ...manifest.workspaces, state: 'failed' },
        lastError: error instanceof SyncClientError ? error.code : 'metadata-failed',
      })
      active.errors.push(error instanceof SyncClientError ? error.code : 'metadata-failed')
      return 'failed'
    }
    if (metadata.baseline === undefined) {
      const manifest = await this.#store.readManifest(nodeId)
      await this.#store.writeManifest(nodeId, {
        ...manifest,
        updatedAt: this.#now(),
        workspaces: { ...manifest.workspaces, state: 'unsupported' },
      })
      return 'unsupported'
    }
    const workspaces = metadata.baseline.items
    const manifest0 = await this.#store.readManifest(nodeId)
    const filesMap: Record<string, SyncManifestWorkspaceFile> = { ...manifest0.workspaces.files }
    let failedCount = 0
    this.#updateJob(active, { phase: 'workspaces', done: 0, total: workspaces.length, percent: 0 })
    for (let index = 0; index < workspaces.length; index += 1) {
      if (signal.aborted) throw abortError()
      const workspace = workspaces[index]
      if (workspace === undefined) continue
      this.#updateJob(active, { current: workspace.workspaceId })
      const previous = filesMap[workspace.workspaceId]
      try {
        const listing = await this.#listWorkspaceFiles(nodeId, workspace, signal)
        const bytes = listing.entries.reduce((sum, entry) => sum + (entry.size ?? 0), 0)
        const filesData: SyncWorkspaceFiles = {
          workspaceId: workspace.workspaceId,
          path: workspace.path,
          fetchedAt: this.#now(),
          truncated: listing.truncated,
          entries: listing.entries,
        }
        await this.#store.writeWorkspaceFiles(nodeId, workspace.workspaceId, filesData)
        filesMap[workspace.workspaceId] = {
          path: workspace.path,
          state: listing.truncated ? 'truncated' : 'listed',
          entries: listing.entries.length,
          bytes,
          truncated: listing.truncated,
          mirroredAt: previous?.mirroredAt ?? 0,
          error: null,
        }
      } catch (error) {
        if (isAbortError(error) || signal.aborted) throw abortError()
        if (error instanceof SyncUnsupportedError) {
          const manifest = await this.#store.readManifest(nodeId)
          await this.#store.writeManifest(nodeId, {
            ...manifest,
            updatedAt: this.#now(),
            workspaces: { ...manifest.workspaces, state: 'unsupported', files: filesMap },
          })
          return 'unsupported'
        }
        failedCount += 1
        const code = error instanceof SyncClientError ? error.code : 'workspace-list-failed'
        filesMap[workspace.workspaceId] = {
          path: workspace.path,
          state: 'failed',
          entries: 0,
          bytes: 0,
          truncated: false,
          mirroredAt: previous?.mirroredAt ?? 0,
          error: code,
        }
        active.errors.push(code)
      }
      this.#updateJob(active, { done: index + 1, total: workspaces.length, percent: percentOf(index + 1, workspaces.length) })
    }
    const finishedAt = this.#now()
    const state: SyncState = failedCount === 0 ? 'ready' : workspaces.length > failedCount ? 'partial' : 'failed'
    const manifest = await this.#store.readManifest(nodeId)
    await this.#store.writeManifest(nodeId, {
      ...manifest,
      updatedAt: finishedAt,
      workspaces: { state, updatedAt: finishedAt, count: workspaces.length, files: filesMap },
    })
    return state
  }

  async #runMirror(active: ActiveJob): Promise<SyncState> {
    const nodeId = active.record.nodeId
    const signal = active.controller.signal
    const ids = active.record.mirrorWorkspaces ?? []
    this.#updateJob(active, { phase: 'mirror', current: 'metadata', done: 0, total: ids.length, percent: 0 })
    let metadata: NodeMetadata
    try {
      metadata = await this.#ensureMetadata(active)
    } catch (error) {
      if (isAbortError(error) || signal.aborted) throw abortError()
      active.errors.push(error instanceof SyncClientError ? error.code : 'metadata-failed')
      return 'failed'
    }
    if (metadata.baseline === undefined) {
      active.errors.push('workspaces-unsupported')
      return 'unsupported'
    }
    const manifest0 = await this.#store.readManifest(nodeId)
    const filesMap: Record<string, SyncManifestWorkspaceFile> = { ...manifest0.workspaces.files }
    let failedCount = 0
    let doneCount = 0
    for (let index = 0; index < ids.length; index += 1) {
      const workspaceId = ids[index]
      if (workspaceId === undefined) continue
      if (signal.aborted) throw abortError()
      const workspace = metadata.baseline.items.find(item => item.workspaceId === workspaceId)
      if (workspace === undefined) {
        failedCount += 1
        active.errors.push('workspace-not-found')
        this.#updateJob(active, { done: index + 1, percent: percentOf(index + 1, ids.length) })
        continue
      }
      const existingEntry = filesMap[workspaceId]
      const baseUpdate = (patch: Partial<SyncManifestWorkspaceFile>): SyncManifestWorkspaceFile => ({
        path: workspace.path,
        state: existingEntry?.state ?? 'listed',
        entries: existingEntry?.entries ?? 0,
        bytes: existingEntry?.bytes ?? 0,
        truncated: existingEntry?.truncated ?? false,
        mirroredAt: existingEntry?.mirroredAt ?? 0,
        error: existingEntry?.error ?? null,
        ...patch,
      })
      try {
        const scopeSessionId = workspace.sessionIds[0]
        if (scopeSessionId === undefined) throw new SyncEngineError('no-session', 400, 'workspace has no session scope')
        let listingData = await this.#store.readWorkspaceFiles(nodeId, workspaceId)
        if (listingData === undefined) {
          const listing = await this.#listWorkspaceFiles(nodeId, workspace, signal)
          listingData = {
            workspaceId,
            path: workspace.path,
            fetchedAt: this.#now(),
            truncated: listing.truncated,
            entries: listing.entries,
          }
          await this.#store.writeWorkspaceFiles(nodeId, workspaceId, listingData)
        }
        const fileEntries = listingData.entries.filter(entry => entry.kind === 'file')
        const skipped: { relPath: string; reason: string }[] = []
        const candidates: { relPath: string; size?: number; mtime?: number }[] = []
        const listedFiles = new Set<string>()
        for (const entry of fileEntries) {
          const normalized = normalizeSyncRelPath(entry.relPath)
          if (normalized === undefined) { skipped.push({ relPath: entry.relPath, reason: 'invalid-path' }); continue }
          listedFiles.add(normalized)
          const reason = mirrorExclusionReason(normalized)
          if (reason !== undefined) { skipped.push({ relPath: normalized, reason }); continue }
          if (entry.size !== undefined && entry.size > this.#limits.mirrorMaxFileBytes) {
            skipped.push({ relPath: normalized, reason: 'too-large' })
            continue
          }
          candidates.push({
            relPath: normalized,
            ...(entry.size === undefined ? {} : { size: entry.size }),
            ...(entry.mtime === undefined ? {} : { mtime: entry.mtime }),
          })
        }
        const candidateBytes = candidates.reduce((sum, item) => sum + (item.size ?? 0), 0)
        if (candidates.length > this.#limits.mirrorMaxFiles || candidateBytes > this.#limits.mirrorMaxTotalBytes) {
          throw new SyncEngineError('workspace-too-large', 413, 'workspace exceeds mirror limits')
        }
        const prevManifest = await this.#store.readMirrorManifest(nodeId, workspaceId)
        const prevFiles: Record<string, SyncMirrorFileEntry> = prevManifest?.files ?? {}
        const keptSourceMissing = Object.keys(prevFiles).filter(rel => !listedFiles.has(rel))
        const keptBytes = keptSourceMissing.reduce((sum, rel) => sum + (prevFiles[rel]?.bytes ?? 0), 0)
        const existingMirrorBytes = await this.#store.directoryBytes(this.#store.mirrorWorkspaceDir(nodeId, workspaceId)).catch(() => 0)
        const totalNodeMirrorsBytes = await this.#store.directoryBytes(this.#store.mirrorsDir(nodeId)).catch(() => 0)
        const otherMirrorsBytes = Math.max(0, totalNodeMirrorsBytes - existingMirrorBytes)
        const prevTotal = Object.values(prevFiles).reduce((sum, item) => sum + item.bytes, 0)
        const projectedMirrorBytes = existingMirrorBytes - prevTotal + keptBytes + candidateBytes
        if (projectedMirrorBytes > this.#limits.mirrorsMaxBytes) throw new SyncEngineError('mirror-quota-exceeded', 507, 'mirror quota exceeded')
        const slug = mirrorSlug(workspace.path !== '' ? workspace.path : workspaceId)
        filesMap[workspaceId] = baseUpdate({ state: 'mirroring', error: null })
        const manifestStart = await this.#store.readManifest(nodeId)
        await this.#store.writeManifest(nodeId, {
          ...manifestStart,
          updatedAt: this.#now(),
          workspaces: { ...manifestStart.workspaces, files: filesMap },
        })
        const resultFiles: Record<string, SyncMirrorFileEntry> = {}
        let fileErrors = 0
        this.#updateJob(active, { total: ids.length, current: workspaceId })
        for (const candidate of candidates) {
          if (signal.aborted) throw abortError()
          const prev = prevFiles[candidate.relPath]
          // Only skip when size AND mtime are both known and unchanged; a
          // missing mtime on either side forces a conservative re-download.
          const mtimeComparable = candidate.mtime !== undefined && prev?.mtime !== undefined
          if (prev !== undefined && candidate.size !== undefined && prev.size === candidate.size && prev.bytes === candidate.size
            && mtimeComparable && prev.mtime === candidate.mtime) {
            const local = join(this.#store.mirrorRoot(nodeId, workspaceId, slug), ...candidate.relPath.split('/'))
            const ok = await stat(local).then(info => info.isFile() && info.size === prev.size).catch(() => false)
            if (ok) { resultFiles[candidate.relPath] = prev; continue }
          }
          try {
            const data = await this.#withRetry(
              () => this.#client.readWorkspaceFile(nodeId, scopeSessionId, candidate.relPath, signal),
              signal,
            )
            await this.#limiter.consume(data.length, signal)
            // Enforce per-file / total / mirror quotas against the real bytes,
            // never trusting the node-reported listing size.
            if (data.length > this.#limits.mirrorMaxFileBytes) {
              skipped.push({ relPath: candidate.relPath, reason: 'too-large' })
              continue
            }
            const resultBytes = keptBytes + Object.values(resultFiles).reduce((sum, item) => sum + item.bytes, 0)
            if (resultBytes + data.length > this.#limits.mirrorMaxTotalBytes) {
              throw new SyncEngineError('workspace-too-large', 413, 'workspace exceeds mirror limits')
            }
            if (otherMirrorsBytes + resultBytes + data.length > this.#limits.mirrorsMaxBytes) {
              throw new SyncEngineError('mirror-quota-exceeded', 507, 'mirror quota exceeded')
            }
            await this.#store.writeMirrorFile(nodeId, workspaceId, slug, candidate.relPath, data)
            resultFiles[candidate.relPath] = {
              size: data.length,
              sha256: sha256Hex(data),
              bytes: data.length,
              syncedAt: this.#now(),
              ...(candidate.mtime === undefined ? {} : { mtime: candidate.mtime }),
            }
            active.record.bytes += data.length
            this.#updateJob(active, { bytes: active.record.bytes })
          } catch (error) {
            if (isAbortError(error) || signal.aborted) throw abortError()
            if (error instanceof SyncEngineError) throw error
            fileErrors += 1
            const code = error instanceof SyncClientError ? error.code : 'read-failed'
            skipped.push({ relPath: candidate.relPath, reason: `failed:${code}` })
          }
        }
        const sourceMissing = keptSourceMissing
        for (const rel of sourceMissing) {
          const kept = prevFiles[rel]
          if (kept !== undefined) resultFiles[rel] = kept
        }
        const mirrorManifest: SyncMirrorManifest = {
          workspaceId,
          slug,
          path: workspace.path,
          updatedAt: this.#now(),
          files: resultFiles,
          sourceMissing,
          skipped,
        }
        await this.#store.writeMirrorManifest(nodeId, workspaceId, mirrorManifest)
        const totalBytes = Object.values(resultFiles).reduce((sum, item) => sum + item.bytes, 0)
        filesMap[workspaceId] = baseUpdate({
          state: fileErrors > 0 ? 'failed' : 'mirrored',
          entries: listingData.entries.length,
          bytes: totalBytes,
          truncated: listingData.truncated,
          mirroredAt: this.#now(),
          error: fileErrors > 0 ? 'file-errors' : null,
        })
        if (fileErrors > 0) {
          failedCount += 1
          active.errors.push('mirror-file-errors')
        } else {
          doneCount += 1
        }
        const manifestAfter = await this.#store.readManifest(nodeId)
        await this.#store.writeManifest(nodeId, {
          ...manifestAfter,
          updatedAt: this.#now(),
          workspaces: {
            ...manifestAfter.workspaces,
            files: filesMap,
            state: manifestAfter.workspaces.state === 'idle' ? 'ready' : manifestAfter.workspaces.state,
          },
        })
      } catch (error) {
        if (isAbortError(error) || signal.aborted) throw abortError()
        failedCount += 1
        const code = error instanceof SyncEngineError ? error.code : error instanceof SyncClientError ? error.code : 'mirror-failed'
        active.errors.push(code)
        filesMap[workspaceId] = baseUpdate({
          state: 'failed',
          error: code,
          mirroredAt: existingEntry?.mirroredAt ?? 0,
        })
        const manifestAfter = await this.#store.readManifest(nodeId)
        await this.#store.writeManifest(nodeId, {
          ...manifestAfter,
          updatedAt: this.#now(),
          workspaces: { ...manifestAfter.workspaces, files: filesMap, state: 'partial' },
        }).catch(() => {})
      }
      this.#updateJob(active, { done: index + 1, total: ids.length, percent: percentOf(index + 1, ids.length) })
    }
    if (doneCount > 0 && failedCount === 0) return 'ready'
    if (doneCount > 0) return 'partial'
    if (failedCount === 0) return 'ready'
    return 'failed'
  }
}

function isRetryable(error: unknown): boolean {
  if (error instanceof SyncClientError) {
    const status = error.status
    if (status === undefined || status === 0 || status >= 500) return true
    return error.code === 'node-request-failed'
  }
  return false
}
