/**
 * Local snapshot storage under `~/.dsh/threadharbor/`:
 *   snapshots/<machineId>/<nodeId>/manifest.json
 *   snapshots/<machineId>/<nodeId>/sessions/...
 *   snapshots/<machineId>/<nodeId>/workspaces/...
 *   snapshots/<machineId>/<nodeId>/mirrors/<workspaceId>/<slug>/...
 *   state/jobs.json
 *
 * Every write is atomic (temp file + rename), directories are 0700 and files
 * 0600. Snapshot data never touches `~/.dsh/sessions`, settings or profiles.
 */
import { randomBytes } from 'node:crypto'
import { chmod, lstat, mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  emptySyncManifest,
  isValidSyncId,
  normalizeSyncRelPath,
  type SyncJob,
  type SyncManifest,
  type SyncMirrorManifest,
  type SyncSessionSummary,
  type SyncWorkspaceFiles,
  type SyncWorkspaceMeta,
} from './sync-types.ts'

export class SyncStoreError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'SyncStoreError'
    this.code = code
  }
}

export type SyncSessionsIndex = {
  readonly nodeId: string
  readonly fetchedAt: number
  readonly count: number
  readonly sessions: readonly SyncSessionSummary[]
  readonly archivedSessionIds?: readonly string[]
  readonly pinnedSessionIds?: readonly string[]
}

export type SyncWorkspacesIndex = {
  readonly nodeId: string
  readonly fetchedAt: number
  readonly workspaces: readonly SyncWorkspaceMeta[]
  readonly archivedSessionIds?: readonly string[]
  readonly pinnedSessionIds?: readonly string[]
  readonly unsupported?: boolean
}

export type SyncSessionMetaFile = {
  readonly sessionId: string
  readonly title: string
  readonly updatedAt: number
  readonly state: string
  readonly sha256: string
  readonly bytes: number
  readonly syncedAt: number
  readonly error: string | null
  readonly sourceMissing?: boolean
}

export type SyncJobsFile = { readonly jobs: readonly SyncJob[] }

export type SyncStoreOptions = {
  /** Root directory (default `~/.dsh/threadharbor`). */
  readonly root?: string
  readonly machineId: () => string
}

const MACHINE_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/

function safeMachineId(value: string): string {
  return MACHINE_ID_PATTERN.test(value) && value !== '.' && value !== '..' ? value : 'local'
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined
}

export function defaultSyncRoot(): string {
  return join(homedir(), '.dsh', 'threadharbor')
}

export class SyncStore {
  readonly root: string
  readonly #machineId: () => string

  constructor(options: SyncStoreOptions) {
    this.root = resolve(options.root ?? defaultSyncRoot())
    this.#machineId = options.machineId
  }

  get machineId(): string {
    return safeMachineId(this.#machineId())
  }

  /** `snapshots/<machineId>` — the directory holding per-node folders. */
  machineDir(): string {
    return join(this.root, 'snapshots', this.machineId)
  }

  nodeDir(nodeId: string): string {
    if (!isValidSyncId(nodeId)) throw new SyncStoreError('bad-id', 'invalid node id')
    return join(this.machineDir(), nodeId)
  }

  stateDir(): string {
    return join(this.root, 'state')
  }

  jobsFile(): string {
    return join(this.stateDir(), 'jobs.json')
  }

  manifestPath(nodeId: string): string {
    return join(this.nodeDir(nodeId), 'manifest.json')
  }

  sessionsIndexPath(nodeId: string): string {
    return join(this.nodeDir(nodeId), 'sessions', 'index.json')
  }

  workspacesIndexPath(nodeId: string): string {
    return join(this.nodeDir(nodeId), 'workspaces', 'index.json')
  }

  sessionDir(nodeId: string, sessionId: string): string {
    if (!isValidSyncId(sessionId)) throw new SyncStoreError('bad-id', 'invalid session id')
    return join(this.nodeDir(nodeId), 'sessions', sessionId)
  }

  sessionMetaPath(nodeId: string, sessionId: string): string {
    return join(this.sessionDir(nodeId, sessionId), 'meta.json')
  }

  sessionExportPath(nodeId: string, sessionId: string): string {
    return join(this.sessionDir(nodeId, sessionId), 'export.zip')
  }

  sessionViewerPath(nodeId: string, sessionId: string): string {
    return join(this.sessionDir(nodeId, sessionId), 'viewer.json')
  }

  workspaceDir(nodeId: string, workspaceId: string): string {
    if (!isValidSyncId(workspaceId)) throw new SyncStoreError('bad-id', 'invalid workspace id')
    return join(this.nodeDir(nodeId), 'workspaces', workspaceId)
  }

  workspaceFilesPath(nodeId: string, workspaceId: string): string {
    return join(this.workspaceDir(nodeId, workspaceId), 'files.json')
  }

  mirrorsDir(nodeId: string): string {
    return join(this.nodeDir(nodeId), 'mirrors')
  }

  mirrorWorkspaceDir(nodeId: string, workspaceId: string): string {
    if (!isValidSyncId(workspaceId)) throw new SyncStoreError('bad-id', 'invalid workspace id')
    return join(this.mirrorsDir(nodeId), workspaceId)
  }

  mirrorRoot(nodeId: string, workspaceId: string, slug: string): string {
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(slug) || slug === '.' || slug === '..') {
      throw new SyncStoreError('bad-id', 'invalid mirror slug')
    }
    return join(this.mirrorWorkspaceDir(nodeId, workspaceId), slug)
  }

  mirrorManifestPath(nodeId: string, workspaceId: string): string {
    return join(this.mirrorWorkspaceDir(nodeId, workspaceId), 'manifest.json')
  }

  async ensureDir(dir: string): Promise<void> {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await chmod(dir, 0o700).catch(() => {})
  }

  /** Atomic file write with 0600 permissions, temp file in the same directory. */
  async atomicWrite(file: string, data: string | Uint8Array): Promise<void> {
    const dir = dirname(file)
    await this.ensureDir(dir)
    const tmp = `${file}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`
    try {
      await writeFile(tmp, data, { mode: 0o600 })
      await chmod(tmp, 0o600).catch(() => {})
      await rename(tmp, file)
    } catch (error) {
      await unlink(tmp).catch(() => {})
      throw error
    }
  }

  async readJson<T>(file: string): Promise<T | undefined> {
    let raw: string
    try {
      raw = await readFile(file, 'utf8')
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return undefined
      throw error
    }
    try {
      return JSON.parse(raw) as T
    } catch {
      return undefined
    }
  }

  async writeJson(file: string, value: unknown): Promise<void> {
    await this.atomicWrite(file, `${JSON.stringify(value, null, 2)}\n`)
  }

  async readManifest(nodeId: string): Promise<SyncManifest> {
    const stored = await this.readJson<Partial<SyncManifest>>(this.manifestPath(nodeId))
    if (stored === undefined || stored.schemaVersion !== 1) return emptySyncManifest(this.machineId, nodeId)
    return { ...emptySyncManifest(this.machineId, nodeId), ...stored } as SyncManifest
  }

  async writeManifest(nodeId: string, manifest: SyncManifest): Promise<void> {
    await this.ensureDir(this.nodeDir(nodeId))
    await this.writeJson(this.manifestPath(nodeId), manifest)
  }

  readSessionsIndex(nodeId: string): Promise<SyncSessionsIndex | undefined> {
    return this.readJson<SyncSessionsIndex>(this.sessionsIndexPath(nodeId))
  }

  writeSessionsIndex(nodeId: string, index: SyncSessionsIndex): Promise<void> {
    return this.writeJson(this.sessionsIndexPath(nodeId), index)
  }

  readWorkspacesIndex(nodeId: string): Promise<SyncWorkspacesIndex | undefined> {
    return this.readJson<SyncWorkspacesIndex>(this.workspacesIndexPath(nodeId))
  }

  writeWorkspacesIndex(nodeId: string, index: SyncWorkspacesIndex): Promise<void> {
    return this.writeJson(this.workspacesIndexPath(nodeId), index)
  }

  readSessionMeta(nodeId: string, sessionId: string): Promise<SyncSessionMetaFile | undefined> {
    return this.readJson<SyncSessionMetaFile>(this.sessionMetaPath(nodeId, sessionId))
  }

  writeSessionMeta(nodeId: string, sessionId: string, meta: SyncSessionMetaFile): Promise<void> {
    return this.writeJson(this.sessionMetaPath(nodeId, sessionId), meta)
  }

  writeSessionExport(nodeId: string, sessionId: string, data: Uint8Array): Promise<void> {
    return this.atomicWrite(this.sessionExportPath(nodeId, sessionId), data)
  }

  async readSessionExport(nodeId: string, sessionId: string): Promise<Buffer | undefined> {
    try {
      return await readFile(this.sessionExportPath(nodeId, sessionId))
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return undefined
      throw error
    }
  }

  readSessionViewer<T = unknown>(nodeId: string, sessionId: string): Promise<T | undefined> {
    return this.readJson<T>(this.sessionViewerPath(nodeId, sessionId))
  }

  writeSessionViewer(nodeId: string, sessionId: string, viewer: unknown): Promise<void> {
    return this.writeJson(this.sessionViewerPath(nodeId, sessionId), viewer)
  }

  readWorkspaceFiles(nodeId: string, workspaceId: string): Promise<SyncWorkspaceFiles | undefined> {
    return this.readJson<SyncWorkspaceFiles>(this.workspaceFilesPath(nodeId, workspaceId))
  }

  writeWorkspaceFiles(nodeId: string, workspaceId: string, files: SyncWorkspaceFiles): Promise<void> {
    return this.writeJson(this.workspaceFilesPath(nodeId, workspaceId), files)
  }

  readMirrorManifest(nodeId: string, workspaceId: string): Promise<SyncMirrorManifest | undefined> {
    return this.readJson<SyncMirrorManifest>(this.mirrorManifestPath(nodeId, workspaceId))
  }

  writeMirrorManifest(nodeId: string, workspaceId: string, manifest: SyncMirrorManifest): Promise<void> {
    return this.writeJson(this.mirrorManifestPath(nodeId, workspaceId), manifest)
  }

  readJobs(): Promise<SyncJobsFile | undefined> {
    return this.readJson<SyncJobsFile>(this.jobsFile())
  }

  writeJobs(jobs: readonly SyncJob[]): Promise<void> {
    return this.writeJson(this.jobsFile(), { jobs })
  }

  /**
   * Write one mirrored file under the workspace mirror root. Rejects invalid
   * relative paths, symlinks in the destination chain and any escape from the
   * mirror root.
   */
  async writeMirrorFile(
    nodeId: string,
    workspaceId: string,
    slug: string,
    relPath: string,
    data: Uint8Array,
  ): Promise<string> {
    const normalized = normalizeSyncRelPath(relPath)
    if (normalized === undefined) throw new SyncStoreError('bad-path', 'invalid mirror path')
    const base = this.mirrorRoot(nodeId, workspaceId, slug)
    const target = resolve(base, ...normalized.split('/'))
    const rel = relative(base, target)
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel) || rel.split(sep).includes('..')) {
      throw new SyncStoreError('bad-path', 'mirror path escapes the mirror root')
    }
    // Verify/create the whole root chain level by level (root → snapshots →
    // machine → node → mirrors → workspace → slug), refusing any symlink or
    // non-directory component before creating anything below it.
    await this.ensureSafeDirChain(this.root, base)
    const segments = normalized.split('/')
    let current = base
    for (let i = 0; i < segments.length - 1; i += 1) {
      current = join(current, segments[i] ?? '')
      await this.ensureSafeDir(current)
    }
    await this.ensureNoSymlink(target)
    await this.atomicWrite(target, data)
    return target
  }

  /** Create each missing directory from base to target; lstat every existing component. */
  private async ensureSafeDirChain(root: string, target: string): Promise<void> {
    const rel = relative(root, target)
    if (rel.startsWith('..') || isAbsolute(rel)) throw new SyncStoreError('bad-path', 'mirror root escapes the store root')
    const parts = rel === '' ? [] : rel.split(sep)
    let current = root
    await this.ensureSafeDir(current)
    for (const part of parts) {
      current = join(current, part)
      await this.ensureSafeDir(current)
    }
  }

  private async ensureSafeDir(path: string): Promise<void> {
    try {
      const info = await lstat(path)
      if (info.isSymbolicLink()) throw new SyncStoreError('symlink', 'refusing to follow a symlink in the snapshot root chain')
      if (!info.isDirectory()) throw new SyncStoreError('not-directory', 'snapshot root component is not a directory')
      return
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error
    }
    await mkdir(path, { mode: 0o700 })
    await chmod(path, 0o700).catch(() => {})
  }

  private async ensureNoSymlink(path: string): Promise<void> {
    try {
      const info = await lstat(path)
      if (info.isSymbolicLink()) throw new SyncStoreError('symlink', 'refusing to follow a symlink inside snapshots')
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return
      throw error
    }
  }

  private async pathWithinNode(nodeId: string, candidate: string): Promise<void> {
    const base = resolve(this.nodeDir(nodeId))
    const target = resolve(candidate)
    const rel = relative(base, target)
    if (rel.startsWith('..') || isAbsolute(rel)) throw new SyncStoreError('bad-path', 'path escapes the node snapshot')
  }

  /** List node ids that have a snapshot directory for this machine. */
  async listNodeIds(): Promise<string[]> {
    let entries
    try {
      entries = await readdir(this.machineDir(), { withFileTypes: true })
    } catch {
      return []
    }
    return entries
      .filter(entry => entry.isDirectory() && isValidSyncId(entry.name))
      .map(entry => entry.name)
      .sort()
  }

  /** Remove a node snapshot subtree (sessions/workspaces/manifest/mirrors). */
  async removeNode(nodeId: string): Promise<void> {
    const dir = this.nodeDir(nodeId)
    await this.pathWithinNode(nodeId, dir)
    await rm(dir, { recursive: true, force: true })
  }

  async removeSnapshotData(nodeId: string): Promise<void> {
    for (const dir of [
      join(this.nodeDir(nodeId), 'sessions'),
      join(this.nodeDir(nodeId), 'workspaces'),
      this.manifestPath(nodeId),
    ]) {
      await this.pathWithinNode(nodeId, dir)
      await rm(dir, { recursive: true, force: true })
    }
  }

  async removeMirror(nodeId: string, workspaceId?: string): Promise<void> {
    const target = workspaceId === undefined
      ? this.mirrorsDir(nodeId)
      : this.mirrorWorkspaceDir(nodeId, workspaceId)
    await this.pathWithinNode(nodeId, target)
    await rm(target, { recursive: true, force: true })
  }

  /** Recursively delete pending `.tmp-*` files under the snapshot root. */
  async cleanupTemps(): Promise<void> {
    await this.walk(this.root, async (path, name, isDir) => {
      if (!isDir && name.includes('.tmp-')) await rm(path, { force: true })
    })
  }

  /** Total bytes of regular files under a directory (0 when absent). */
  async directoryBytes(dir: string): Promise<number> {
    let total = 0
    await this.walk(dir, async (path, _name, isDir) => {
      if (isDir) return
      try {
        const info = await stat(path)
        total += info.size
      } catch { /* vanished */ }
    })
    return total
  }

  nodeBytes(nodeId: string): Promise<number> {
    return this.directoryBytes(this.nodeDir(nodeId))
  }

  private async walk(
    dir: string,
    visit: (path: string, name: string, isDir: boolean) => Promise<void>,
  ): Promise<void> {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const path = join(dir, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        await visit(path, entry.name, true)
        await this.walk(path, visit)
      } else if (entry.isFile()) {
        await visit(path, entry.name, false)
      }
    }
  }
}

/** Derive a safe mirror slug from a workspace directory basename. */
export function mirrorSlug(path: string): string {
  const base = path.split(/[\\/]/).filter(Boolean).at(-1) ?? 'workspace'
  if (base === '.' || base === '..') return 'workspace'
  const slug = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '_').slice(0, 64)
  return slug === '' || slug === '.' || slug === '..' ? 'workspace' : slug
}
