/**
 * Validation cache for cache-hit authentication.
 *
 * A cache hit is only served when the browser presents a node cookie that the
 * node still accepts. The gateway restores the prefixed cookie to the node's own
 * cookie header, hashes it (never stores plaintext), and probes a cheap node
 * endpoint `/api/threadharbor.central.tunnel`. Results are cached: positive for
 * `cacheAuthCheckTtlSec` (default 300s), negative for 10s. Invalid/unavailable
 * results simply miss the cache and fall through to the normal node path.
 */

import { createHash } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import type { NodeRecord } from './registry.ts'

export type CacheAuthOptions = {
  readonly publicHost: string
  readonly now: () => number
  readonly positiveTtlMs: number
  readonly negativeTtlMs: number
  readonly timeoutMs?: number
  readonly maxEntries?: number
  /** Test hook; resolves to the probe HTTP status (or undefined on network error). */
  readonly probe?: (record: NodeRecord, webPort: number, restoredCookie: string) => Promise<number | undefined>
}

type AuthResult = { readonly valid: boolean; readonly expiresAt: number }

const DEFAULT_TIMEOUT_MS = 3_000
const DEFAULT_MAX_ENTRIES = 1_024

export class CacheAuthChecker {
  readonly #options: CacheAuthOptions
  readonly #entries = new Map<string, AuthResult>()
  readonly #inflight = new Map<string, Promise<boolean>>()
  readonly #timeoutMs: number
  readonly #maxEntries: number

  constructor(options: CacheAuthOptions) {
    this.#options = options
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.#maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES
  }

  /** True when the node accepts `restoredCookie`; cached true/false within TTLs. */
  async check(record: NodeRecord, webPort: number, restoredCookie: string): Promise<boolean> {
    if (restoredCookie.trim() === '') return false
    const key = this.#key(record.nodeId, restoredCookie)
    const now = this.#options.now()
    const cached = this.#entries.get(key)
    if (cached !== undefined) {
      if (cached.expiresAt > now) return cached.valid
      this.#entries.delete(key)
    }
    const pending = this.#inflight.get(key)
    if (pending !== undefined) return pending
    const check = this.#probe(record, webPort, restoredCookie)
      .catch(() => ({ valid: false, cacheable: false }))
      .then(result => {
        this.#inflight.delete(key)
        if (result.valid) {
          this.#store(key, true, this.#options.positiveTtlMs)
        } else if (result.cacheable) {
          this.#store(key, false, this.#options.negativeTtlMs)
        }
        return result.valid
      }).finally(() => {
        this.#inflight.delete(key)
      })
    this.#inflight.set(key, check)
    return check
  }

  get size(): number {
    return this.#entries.size
  }

  #key(nodeId: string, cookie: string): string {
    return `${nodeId}\0${createHash('sha256').update(cookie).digest('hex')}`
  }

  #store(key: string, valid: boolean, ttlMs: number): void {
    const now = this.#options.now()
    this.#entries.delete(key)
    if (ttlMs <= 0) return
    this.#entries.set(key, { valid, expiresAt: now + ttlMs })
    while (this.#entries.size > this.#maxEntries) {
      const oldest = this.#entries.keys().next().value
      if (oldest === undefined) break
      this.#entries.delete(oldest)
    }
  }

  async #probe(record: NodeRecord, webPort: number, cookie: string): Promise<{ valid: boolean; cacheable: boolean }> {
    if (this.#options.probe !== undefined) {
      const status = await this.#options.probe(record, webPort, cookie)
      if (status === 200) return { valid: true, cacheable: true }
      if (status === 401 || status === 403) return { valid: false, cacheable: true }
      return { valid: false, cacheable: false }
    }
    return new Promise(resolve => {
      let settled = false
      const finish = (result: { valid: boolean; cacheable: boolean }): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(result)
      }
      const req = httpRequest({
        host: '127.0.0.1',
        port: record.listenPort,
        method: 'GET',
        path: '/api/threadharbor.central.tunnel',
        agent: false,
        headers: {
          host: `${this.#options.publicHost}:${webPort}`,
          cookie,
          accept: '*/*',
        },
      }, res => {
        const status = res.statusCode ?? 0
        res.resume()
        if (status === 200) finish({ valid: true, cacheable: true })
        else if (status === 401 || status === 403) finish({ valid: false, cacheable: true })
        else finish({ valid: false, cacheable: false })
        req.destroy()
      })
      req.on('error', () => finish({ valid: false, cacheable: false }))
      const timer = setTimeout(() => {
        req.destroy()
        finish({ valid: false, cacheable: false })
      }, this.#timeoutMs)
      req.end()
    })
  }
}
