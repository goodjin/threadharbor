/**
 * Static asset cache for the port gateway (P1).
 *
 * Only cacheable assets under `/plugins/` and `/assets/` are stored; HTML, API
 * responses, WebSocket traffic and any response carrying Set-Cookie never enter
 * the cache. Entries are keyed by nodeId + method + raw path+search, so a node
 * upgrade that changes `rev` naturally misses and LRU handles old entries.
 *
 * Files live under a 0700 directory with 0600 files and atomic tmp+rename writes.
 */

import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { IncomingHttpHeaders } from 'node:http'

export type CacheEntry = {
  readonly key: string
  readonly nodeId: string
  readonly method: 'GET' | 'HEAD'
  /** Raw path+search as requested from the node (includes `rev`). */
  readonly url: string
  readonly rev?: string
  readonly status: number
  readonly contentType?: string
  readonly cacheControl?: string
  readonly etag?: string
  readonly contentEncoding?: string
  readonly contentLength: number
  readonly bytes: number
  readonly sha256: string
  readonly storedAt: number
  readonly lastHitAt: number
}

export type AssetCacheOptions = {
  readonly dir: string
  readonly maxBytes: number
  readonly maxObjectBytes: number
  readonly ttlMs: number
  readonly now?: () => number
  readonly log?: (message: string) => void
  readonly enabled?: boolean
}

type StoredEntry = CacheEntry & { readonly file: string }

const FORBIDDEN_QUERY = /(?:^|[?&;])(?:token|switch|embed)=/i

/** Reject absolute URLs, traversal, secrets in query, and non-static paths. */
export function isCacheableAssetPath(rawUrl: string): boolean {
  if (!rawUrl.startsWith('/') || rawUrl.startsWith('//')) return false
  if (rawUrl.includes('..') || rawUrl.includes('\\') || rawUrl.includes('\0')) return false
  if (/%2e|%2f|%5c|%00/i.test(rawUrl)) return false
  if (/[\r\n]/.test(rawUrl)) return false
  const pathname = rawUrl.split('?', 1)[0] ?? ''
  if (!(pathname.startsWith('/plugins/') || pathname.startsWith('/assets/'))) return false
  if (pathname.includes('/api/')) return false
  if (FORBIDDEN_QUERY.test(rawUrl)) return false
  return true
}

export function isCacheableAssetRequest(method: string, rawUrl: string): boolean {
  const upper = method.toUpperCase()
  return (upper === 'GET' || upper === 'HEAD') && isCacheableAssetPath(rawUrl)
}

export function cacheKey(nodeId: string, method: string, rawUrl: string): string {
  return `${nodeId}\0${method.toUpperCase()}\0${rawUrl}`
}

export function cacheStatsShape(cache: AssetCache): {
  entries: number
  bytes: number
  maxBytes: number
  nodes: Record<string, { entries: number; bytes: number }>
} {
  return cache.stats()
}

function contentTypeOf(headers: IncomingHttpHeaders): string | undefined {
  const value = headers['content-type']
  return Array.isArray(value) ? value[0] : value
}

function headerValue(headers: IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name]
  return Array.isArray(value) ? value[0] : value
}

function hasSetCookie(headers: IncomingHttpHeaders): boolean {
  const value = headers['set-cookie']
  if (value === undefined) return false
  return Array.isArray(value) ? value.length > 0 : value !== ''
}

export class AssetCache {
  readonly #dir: string
  readonly #objectsDir: string
  readonly #indexFile: string
  readonly #maxBytes: number
  readonly #maxObjectBytes: number
  readonly #ttlMs: number
  readonly #now: () => number
  readonly #log: (message: string) => void
  readonly #enabled: boolean
  readonly #entries = new Map<string, StoredEntry>()
  #persistTimer: ReturnType<typeof setTimeout> | undefined
  #tmpCounter = 0

  constructor(options: AssetCacheOptions) {
    this.#dir = options.dir
    this.#objectsDir = join(options.dir, 'objects')
    this.#indexFile = join(options.dir, 'index.json')
    this.#maxBytes = Math.max(0, Math.floor(options.maxBytes))
    this.#maxObjectBytes = Math.max(0, Math.floor(options.maxObjectBytes))
    this.#ttlMs = Math.max(0, Math.floor(options.ttlMs))
    this.#now = options.now ?? (() => Date.now())
    this.#log = options.log ?? (() => {})
    this.#enabled = options.enabled ?? true
    if (this.#enabled) this.#load()
  }

  get enabled(): boolean {
    return this.#enabled
  }

  get dir(): string {
    return this.#dir
  }

  get maxBytes(): number {
    return this.#maxBytes
  }

  get ttlMs(): number {
    return this.#ttlMs
  }

  /** Metadata for a still-fresh entry (does not read the body). */
  lookup(nodeId: string, method: string, rawUrl: string, now: number = this.#now()): CacheEntry | undefined {
    const entry = this.#lookupStored(nodeId, method, rawUrl, now)
    if (entry === undefined) return undefined
    const { file: _file, ...meta } = entry
    return meta
  }

  #lookupStored(nodeId: string, method: string, rawUrl: string, now: number): StoredEntry | undefined {
    if (!this.#enabled) return undefined
    const upper = method.toUpperCase()
    if (upper !== 'GET' && upper !== 'HEAD') return undefined
    if (!isCacheableAssetPath(rawUrl)) return undefined
    const key = cacheKey(nodeId, upper, rawUrl)
    const entry = this.#entries.get(key)
    if (entry === undefined) return undefined
    if (entry.storedAt + this.#ttlMs <= now) {
      this.#remove(key)
      this.#persistSoon()
      return undefined
    }
    return entry
  }

  /** Read a cached entry and refresh its LRU timestamp. */
  get(
    nodeId: string,
    method: string,
    rawUrl: string,
    now: number = this.#now(),
  ): { entry: CacheEntry; body: Buffer } | undefined {
    const entry = this.#lookupStored(nodeId, method, rawUrl, now)
    if (entry === undefined) return undefined
    let body: Buffer
    try {
      body = readFileSync(entry.file)
    } catch {
      this.#remove(entry.key)
      this.#persist()
      return undefined
    }
    if (body.length !== entry.bytes) {
      this.#remove(entry.key)
      this.#persist()
      return undefined
    }
    const updated: StoredEntry = { ...entry, lastHitAt: now }
    this.#entries.set(entry.key, updated)
    this.#persistSoon()
    return { entry: updated, body }
  }

  /**
   * Cache one asset response. Returns false (and stores nothing) for non-200,
   * HTML, Set-Cookie, oversize, or uncacheable requests.
   */
  put(input: {
    nodeId: string
    method: string
    url: string
    status?: number
    headers: IncomingHttpHeaders
    body: Buffer
    rev?: string
  }, now: number = this.#now()): boolean {
    if (!this.#enabled) return false
    const method = input.method.toUpperCase()
    if (method !== 'GET' && method !== 'HEAD') return false
    if (!isCacheableAssetPath(input.url)) return false
    if ((input.status ?? 200) !== 200) return false
    if (hasSetCookie(input.headers)) return false
    const contentType = contentTypeOf(input.headers)
    if (contentType !== undefined && contentType.trim().toLowerCase().startsWith('text/html')) return false
    const bytes = input.body.length
    if (bytes > this.#maxObjectBytes || bytes > this.#maxBytes) return false

    const key = cacheKey(input.nodeId, method, input.url)
    const existing = this.#entries.get(key)
    if (existing !== undefined) this.#entries.delete(key)
    const totalBefore = this.#totalBytes()
    // If replacing an entry that fits separately, the new total must fit too.
    const projected = totalBefore + bytes
    if (projected > this.#maxBytes) {
      const target = Math.floor(this.#maxBytes * 0.8)
      const candidates = [...this.#entries.values()]
        .sort((left, right) => left.lastHitAt - right.lastHitAt || left.storedAt - right.storedAt)
      let total = projected
      for (const candidate of candidates) {
        if (total <= target) break
        this.#entries.delete(candidate.key)
        this.#unlink(candidate.file)
        total -= candidate.bytes
      }
      // If evicting everything older still leaves us over max (e.g. a disabled
      // tiny maxBytes), refuse rather than overflow the quota.
      let checkTotal = this.#totalBytes()
      if (checkTotal + bytes > this.#maxBytes) {
        if (existing !== undefined) this.#entries.set(key, existing)
        return false
      }
      void checkTotal
    }

    const sha256 = createHash('sha256').update(input.body).digest('hex')
    const file = this.#objectFile(key)
    try {
      this.#ensureDirs()
      this.#atomicWrite(file, input.body)
    } catch (error) {
      this.#log(`asset cache write failed for ${input.nodeId}: ${error instanceof Error ? error.message : String(error)}`)
      if (existing !== undefined) this.#entries.set(key, existing)
      return false
    }
    const cacheControl = headerValue(input.headers, 'cache-control')
    const etag = headerValue(input.headers, 'etag')
    const contentEncoding = headerValue(input.headers, 'content-encoding')
    const entry: StoredEntry = {
      key,
      nodeId: input.nodeId,
      method,
      url: input.url,
      ...(input.rev === undefined ? {} : { rev: input.rev }),
      status: 200,
      ...(contentType === undefined ? {} : { contentType }),
      ...(cacheControl === undefined ? {} : { cacheControl }),
      ...(etag === undefined ? {} : { etag }),
      ...(contentEncoding === undefined ? {} : { contentEncoding }),
      contentLength: bytes,
      bytes,
      sha256,
      storedAt: now,
      lastHitAt: now,
      file,
    }
    this.#entries.set(key, entry)
    this.#persist()
    return true
  }

  delete(nodeId: string, method: string, rawUrl: string): boolean {
    const entry = this.#entries.get(cacheKey(nodeId, method.toUpperCase(), rawUrl))
    if (entry === undefined) return false
    this.#remove(entry.key)
    this.#persist()
    return true
  }

  stats(): { entries: number; bytes: number; maxBytes: number; nodes: Record<string, { entries: number; bytes: number }> } {
    const nodes: Record<string, { entries: number; bytes: number }> = {}
    let bytes = 0
    for (const entry of this.#entries.values()) {
      bytes += entry.bytes
      const node = nodes[entry.nodeId] ??= { entries: 0, bytes: 0 }
      node.entries += 1
      node.bytes += entry.bytes
    }
    return { entries: this.#entries.size, bytes, maxBytes: this.#maxBytes, nodes }
  }

  /** Remove expired entries; called by status/reporting code and tests. */
  prune(now: number = this.#now()): number {
    let removed = 0
    for (const [key, entry] of [...this.#entries]) {
      if (entry.storedAt + this.#ttlMs <= now) {
        this.#remove(key)
        removed += 1
      }
    }
    if (removed > 0) this.#persist()
    return removed
  }

  /** Persist any debounced LRU hit updates; safe to call on shutdown. */
  flush(): void {
    if (this.#persistTimer !== undefined) {
      clearTimeout(this.#persistTimer)
      this.#persistTimer = undefined
      this.#persist()
    }
  }

  #load(): void {
    try {
      if (!existsSync(this.#indexFile)) return
      const parsed = JSON.parse(readFileSync(this.#indexFile, 'utf8')) as unknown
      if (typeof parsed !== 'object' || parsed === null) return
      const entries = (parsed as { entries?: unknown }).entries
      if (!Array.isArray(entries)) return
      for (const raw of entries) {
        if (typeof raw !== 'object' || raw === null) continue
        const entry = raw as Partial<CacheEntry>
        if (typeof entry.key !== 'string' || typeof entry.nodeId !== 'string'
          || (entry.method !== 'GET' && entry.method !== 'HEAD')
          || typeof entry.url !== 'string' || typeof entry.bytes !== 'number'
          || typeof entry.sha256 !== 'string' || typeof entry.storedAt !== 'number'
          || typeof entry.lastHitAt !== 'number' || !isCacheableAssetPath(entry.url)) continue
        const file = typeof (raw as { file?: unknown }).file === 'string'
          ? (raw as { file: string }).file
          : this.#objectFile(entry.key)
        try {
          if (!statSync(file).isFile() || statSync(file).size !== entry.bytes) continue
        } catch {
          continue
        }
        this.#entries.set(entry.key, { ...(entry as CacheEntry), file })
      }
    } catch (error) {
      this.#log(`asset cache index unreadable: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  #persistSoon(): void {
    if (this.#persistTimer !== undefined) return
    this.#persistTimer = setTimeout(() => {
      this.#persistTimer = undefined
      this.#persist()
    }, 50)
    this.#persistTimer.unref?.()
  }

  #persist(): void {
    try {
      this.#ensureDirs()
      const entries = [...this.#entries.values()].map(entry => ({
        ...entry,
        file: undefined,
      }))
      this.#atomicWrite(this.#indexFile, Buffer.from(`${JSON.stringify({ version: 1, entries }, null, 2)}\n`, 'utf8'))
    } catch (error) {
      this.#log(`asset cache index write failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  #totalBytes(): number {
    let total = 0
    for (const entry of this.#entries.values()) total += entry.bytes
    return total
  }

  #objectFile(key: string): string {
    const digest = createHash('sha256').update(key).digest('hex')
    return join(this.#objectsDir, `${digest}.bin`)
  }

  #remove(key: string): void {
    const entry = this.#entries.get(key)
    if (entry === undefined) return
    this.#entries.delete(key)
    this.#unlink(entry.file)
  }

  #unlink(file: string): void {
    try {
      rmSync(file, { force: true })
    } catch {
      // ignore cleanup failures
    }
  }

  #ensureDirs(): void {
    mkdirSync(this.#dir, { recursive: true, mode: 0o700 })
    mkdirSync(this.#objectsDir, { recursive: true, mode: 0o700 })
    try {
      chmodSync(this.#dir, 0o700)
      chmodSync(this.#objectsDir, 0o700)
    } catch {
      // best effort on filesystems without chmod
    }
  }

  #atomicWrite(file: string, body: Buffer): void {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    this.#tmpCounter += 1
    const tmp = `${file}.tmp-${process.pid}-${this.#tmpCounter}`
    try {
      writeFileSync(tmp, body, { mode: 0o600 })
      renameSync(tmp, file)
      try { chmodSync(file, 0o600) } catch { /* best effort */ }
    } catch (error) {
      try { rmSync(tmp, { force: true }) } catch { /* ignore */ }
      throw error
    }
  }
}
