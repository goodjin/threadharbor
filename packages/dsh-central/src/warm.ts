/**
 * WarmManager (P1): pre-fetch a node's shell HTML, parse its static
 * `/plugins/` and `/assets/` references, and sequentially warm them into the
 * AssetCache at a configurable rate.
 *
 * Each node has at most one job; jobs are globally serial. Cookies obtained by
 * the launch-token exchange stay in memory only and never appear in logs or
 * status responses. A cancelled job keeps whatever was already cached.
 */

import { createHash, randomUUID } from 'node:crypto'
import { request as httpRequest, type IncomingHttpHeaders, type ClientRequest, type IncomingMessage } from 'node:http'
import { isCacheableAssetPath, type AssetCache } from './asset-cache.ts'
import { CacheAuthChecker } from './cache-auth.ts'
import { publicPortOf } from './gateway-ports.ts'
import { isValidNodeId, type NodeRecord, type NodeRegistry } from './registry.ts'
import { cookieHeaderFromSetCookie, exchangeCookie as realExchangeCookie, type ExchangeResult } from './switch.ts'

export { CacheAuthChecker } from './cache-auth.ts'

export type WarmJobState = 'running' | 'ready' | 'partial' | 'failed'
export type WarmState = 'idle' | WarmJobState
export type WarmPhase = 'fetch-html' | 'fetch-assets' | 'done'

export type WarmFailure = {
  readonly path: string
  readonly error: string
  readonly status?: number
}

export type WarmStatus = {
  readonly nodeId: string
  readonly state: WarmState
  readonly phase: WarmPhase
  readonly done: number
  readonly total: number
  readonly bytes: number
  readonly totalBytes: number
  readonly percent: number
  readonly rev?: string
  readonly cachedAt?: number
  readonly startedAt?: number
  readonly finishedAt?: number
  readonly error?: string
  readonly failures?: readonly WarmFailure[]
}

export type WarmStartResult = {
  readonly jobId: string
  readonly nodeId: string
  readonly state: WarmJobState
  readonly startedAt: number
}

export type WarmManagerOptions = {
  readonly publicHost: string
  readonly gatewayPortOffset: number
  readonly registry: NodeRegistry
  readonly cache: AssetCache
  readonly now: () => number
  readonly log: (message: string) => void
  readonly rateBytesPerSec: number
  readonly timeoutMs: number
  readonly maxObjectBytes: number
  /** Test hook; defaults to the real launch-token exchange. */
  readonly exchange?: (port: number, launchToken: string, host: string) => Promise<ExchangeResult>
}

const MAX_HTML_BYTES = 2 * 1024 * 1024

type InternalJob = {
  readonly jobId: string
  readonly nodeId: string
  readonly force: boolean
  state: WarmJobState
  phase: WarmPhase
  done: number
  total: number
  bytes: number
  totalBytes: number
  rev?: string
  cachedAt?: number
  startedAt: number
  finishedAt?: number
  error?: string
  failures: WarmFailure[]
  readonly control: JobControl
}

class JobControl {
  cancelled = false
  #request: ClientRequest | undefined
  readonly #timers = new Map<ReturnType<typeof setTimeout>, (ok: boolean) => void>()

  setRequest(req: ClientRequest): boolean {
    if (this.cancelled) {
      req.destroy()
      return false
    }
    this.#request = req
    return true
  }

  clearRequest(req: ClientRequest): void {
    if (this.#request === req) this.#request = undefined
  }

  wait(ms: number): Promise<boolean> {
    if (this.cancelled || ms <= 0) return Promise.resolve(!this.cancelled)
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        this.#timers.delete(timer)
        resolve(!this.cancelled)
      }, ms)
      this.#timers.set(timer, resolve)
    })
  }

  abort(): void {
    this.cancelled = true
    this.#request?.destroy()
    this.#request = undefined
    for (const [timer, resolve] of this.#timers) {
      clearTimeout(timer)
      resolve(false)
    }
    this.#timers.clear()
  }
}

class RateLimiter {
  readonly #rate: number
  #nextAt = 0

  constructor(bytesPerSec: number) {
    this.#rate = Math.max(1, bytesPerSec)
  }

  /** Milliseconds to wait so this many bytes stays under the configured rate. */
  take(bytes: number): number {
    const now = Date.now()
    const start = Math.max(now, this.#nextAt)
    const scheduled = start + (bytes / this.#rate) * 1000
    this.#nextAt = scheduled
    return Math.max(0, Math.ceil(scheduled - now))
  }
}

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&#x2f;|&#47;/gi, '/')
}

const WARM_BASE_ORIGIN = 'https://warm.invalid'

/**
 * Extract same-origin static asset URLs from shell HTML.
 *
 * Real DSH shell HTML uses page-root-relative references (`plugins/??...`,
 * `./assets/index-*.js`, `./assets/index-*.css`, `/plugins/...`). Resolve every
 * attribute against the page root `/`, keep only `/plugins/` and `/assets/`
 * paths (query preserved verbatim, including `??` merged parameters and `rev`),
 * and reject external origins, schemes, traversal, API paths and secret queries.
 */
export function extractAssetUrls(html: string): string[] {
  const urls = new Set<string>()
  const attr = /(?<![A-Za-z0-9_-])(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi
  let match: RegExpExecArray | null
  while ((match = attr.exec(html)) !== null) {
    let raw = decodeEntities(match[1] ?? match[2] ?? match[3] ?? '').trim()
    if (raw === '') continue
    if (/[\s"'<>\\]/.test(raw) || raw.includes('\0')) continue
    const hash = raw.indexOf('#')
    if (hash !== -1) raw = raw.slice(0, hash)
    if (raw === '' || raw.includes('..')) continue
    if (raw.startsWith('//') || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(raw)) continue
    let url: URL
    try {
      url = new URL(raw, `${WARM_BASE_ORIGIN}/`)
    } catch {
      continue
    }
    if (url.origin !== WARM_BASE_ORIGIN || url.username !== '' || url.password !== '') continue
    if (!(url.pathname.startsWith('/plugins/') || url.pathname.startsWith('/assets/'))) continue
    const resolved = `${url.pathname}${url.search}`
    if (!isCacheableAssetPath(resolved)) continue
    urls.add(resolved)
  }
  return [...urls]
}

export function revFingerprint(assets: readonly string[]): string {
  const revs: string[] = []
  for (const asset of assets) {
    const query = asset.split('?', 2)[1]
    if (query === undefined) continue
    for (const part of query.split('&')) {
      const at = part.indexOf('=')
      if (at === -1) continue
      if (part.slice(0, at) === 'rev') {
        let value = part.slice(at + 1)
        try {
          value = decodeURIComponent(value)
        } catch {
          // malformed escape: use the raw value as the fingerprint input
        }
        if (value !== '' && !revs.includes(value)) revs.push(value)
      }
    }
  }
  const material = `${revs.join(',')}\n${assets.join('\n')}`
  return createHash('sha256').update(material).digest('hex').slice(0, 16)
}

function pathnameOf(rawUrl: string): string {
  return rawUrl.split('?', 1)[0] ?? '/'
}

type DownloadResult =
  | { readonly ok: true; readonly headers: IncomingHttpHeaders; readonly body: Buffer }
  | { readonly ok: false; readonly error: string; readonly status?: number }

export class WarmManager {
  readonly #options: WarmManagerOptions
  readonly #jobs = new Map<string, InternalJob>()
  readonly #exchange: (port: number, launchToken: string, host: string) => Promise<ExchangeResult>
  #chain: Promise<void> = Promise.resolve()
  #closed = false

  constructor(options: WarmManagerOptions) {
    this.#options = options
    this.#exchange = options.exchange ?? realExchangeCookie
  }

  /** Start or reuse a warm job for one node. Unknown/invalid ids are rejected by callers. */
  start(nodeId: string, force = false): WarmStartResult {
    const existing = this.#jobs.get(nodeId)
    if (existing !== undefined && existing.state === 'running') {
      return { jobId: existing.jobId, nodeId, state: existing.state, startedAt: existing.startedAt }
    }
    const now = this.#options.now()
    const job: InternalJob = {
      jobId: randomUUID(),
      nodeId,
      force,
      state: 'running',
      phase: 'fetch-html',
      done: 0,
      total: 0,
      bytes: 0,
      totalBytes: 0,
      startedAt: now,
      failures: [],
      control: new JobControl(),
    }
    this.#jobs.set(nodeId, job)
    this.#options.log(`warm node ${nodeId}: started${force ? ' (force)' : ''}`)
    const run = async (): Promise<void> => {
      try {
        await this.#run(job)
      } catch {
        this.#fail(job, 'internal-error')
      }
    }
    this.#chain = this.#chain.then(run, run).catch(() => {})
    return { jobId: job.jobId, nodeId, state: job.state, startedAt: job.startedAt }
  }

  status(nodeId: string): WarmStatus {
    const job = this.#jobs.get(nodeId)
    if (job === undefined) {
      return {
        nodeId,
        state: 'idle',
        phase: 'done',
        done: 0,
        total: 0,
        bytes: 0,
        totalBytes: 0,
        percent: 0,
      }
    }
    return this.#snapshot(job)
  }

  /** Cancel the running job for one node; cached assets stay. Returns the current status. */
  cancel(nodeId: string): WarmStatus {
    const job = this.#jobs.get(nodeId)
    if (job === undefined) return this.status(nodeId)
    if (job.state === 'running') {
      job.control.cancelled = true
      job.control.abort()
      job.state = 'partial'
      job.phase = 'done'
      job.finishedAt = this.#options.now()
      job.cachedAt = job.cachedAt ?? job.finishedAt
      delete job.error
      this.#options.log(`warm node ${nodeId}: cancelled (${job.done}/${job.total}, ${job.bytes} bytes)`)
    }
    return this.#snapshot(job)
  }

  /** Stop all jobs and abort in-flight requests; used by server shutdown. */
  close(): void {
    if (this.#closed) return
    this.#closed = true
    for (const job of this.#jobs.values()) {
      if (job.state === 'running') {
        job.control.cancelled = true
        job.control.abort()
        job.state = 'partial'
        job.phase = 'done'
        job.finishedAt = this.#options.now()
      }
    }
  }

  #snapshot(job: InternalJob): WarmStatus {
    let percent: number
    if (job.state === 'ready') percent = 100
    else if (job.total > 0) percent = Math.min(100, Math.floor((job.done / job.total) * 100))
    else percent = 0
    if (job.state === 'partial' && job.done >= job.total && job.total > 0) percent = 100
    return {
      nodeId: job.nodeId,
      state: job.state,
      phase: job.phase,
      done: job.done,
      total: job.total,
      bytes: job.bytes,
      totalBytes: job.totalBytes,
      percent,
      ...(job.rev === undefined ? {} : { rev: job.rev }),
      ...(job.cachedAt === undefined ? {} : { cachedAt: job.cachedAt }),
      startedAt: job.startedAt,
      ...(job.finishedAt === undefined ? {} : { finishedAt: job.finishedAt }),
      ...(job.error === undefined ? {} : { error: job.error }),
      ...(job.failures.length === 0 ? {} : { failures: job.failures.map(failure => ({ ...failure })) }),
    }
  }

  #fail(job: InternalJob, error: string): void {
    if (job.control.cancelled) return
    job.state = 'failed'
    job.phase = 'done'
    job.error = error
    job.finishedAt = this.#options.now()
    this.#options.log(`warm node ${job.nodeId}: failed (${error})`)
  }

  async #run(job: InternalJob): Promise<void> {
    if (job.control.cancelled || this.#closed) return
    const record = this.#options.registry.get(job.nodeId)
    if (record === undefined) {
      this.#fail(job, 'unknown-node')
      return
    }
    const webPort = publicPortOf(record.listenPort, this.#options.gatewayPortOffset)
    const host = `${this.#options.publicHost}:${webPort}`
    // Timeout/rate scheduling use the real clock; `options.now` is the server's
    // logical clock used for timestamps and cache TTLs (tests may freeze it).
    const deadline = Date.now() + this.#options.timeoutMs

    const exchanged = await this.#exchange(record.listenPort, record.launchToken, host)
    if (job.control.cancelled || this.#closed) return
    if (!exchanged.ok) {
      this.#fail(job, `exchange-${exchanged.reason}`)
      return
    }
    const cookie = cookieHeaderFromSetCookie(exchanged.setCookie)
    if (cookie === '') {
      this.#fail(job, 'exchange-no-cookie')
      return
    }

    job.phase = 'fetch-html'
    const htmlResult = await this.#download(record, host, '/', cookie, MAX_HTML_BYTES, deadline, job, undefined, {
      rejectSetCookie: false,
      rejectHtml: false,
      accept: 'text/html',
    })
    if (job.control.cancelled || this.#closed) return
    if (!htmlResult.ok) {
      this.#fail(job, `html-${htmlResult.error}`)
      return
    }
    const html = htmlResult.body.toString('utf8')
    const assets = extractAssetUrls(html)
    job.total = assets.length
    job.rev = revFingerprint(assets)
    job.phase = 'fetch-assets'

    if (assets.length === 0) {
      job.state = 'ready'
      job.phase = 'done'
      job.cachedAt = this.#options.now()
      job.finishedAt = job.cachedAt
      this.#options.log(`warm node ${job.nodeId}: ready (0/0, 0 bytes)`)
      return
    }

    const limiter = new RateLimiter(this.#options.rateBytesPerSec)
    let successes = 0
    let timedOut = false
    for (const asset of assets) {
      if (job.control.cancelled || this.#closed) return
      if (Date.now() > deadline) {
        job.failures.push({ path: pathnameOf(asset), error: 'timeout' })
        timedOut = true
        break
      }
      const cached = job.force
        ? undefined
        : this.#options.cache.lookup(job.nodeId, 'GET', asset, this.#options.now())
      if (cached !== undefined) {
        job.done += 1
        job.bytes += cached.bytes
        job.totalBytes += cached.bytes
        successes += 1
        continue
      }
      const result = await this.#download(record, host, asset, cookie, this.#options.maxObjectBytes, deadline, job, limiter, {
        rejectSetCookie: true,
        rejectHtml: true,
        accept: '*/*',
      })
      if (job.control.cancelled || this.#closed) return
      if (!result.ok) {
        job.failures.push({
          path: pathnameOf(asset),
          error: result.error,
          ...(result.status === undefined ? {} : { status: result.status }),
        })
        job.done += 1
        if (result.error === 'timeout') {
          timedOut = true
          break
        }
        continue
      }
      const stored = this.#options.cache.put({
        nodeId: job.nodeId,
        method: 'GET',
        url: asset,
        status: 200,
        headers: result.headers,
        body: result.body,
        ...(job.rev === undefined ? {} : { rev: job.rev }),
      }, this.#options.now())
      job.done += 1
      job.bytes += result.body.length
      job.totalBytes += result.body.length
      if (stored) {
        successes += 1
      } else {
        job.failures.push({ path: pathnameOf(asset), error: 'cache-rejected' })
      }
    }
    if (job.control.cancelled || this.#closed) return

    job.phase = 'done'
    job.cachedAt = this.#options.now()
    job.finishedAt = job.cachedAt
    const failed = job.failures.length
    if (failed === 0) {
      job.state = 'ready'
      this.#options.log(`warm node ${job.nodeId}: ready (${job.done}/${job.total}, ${job.bytes} bytes)`)
      return
    }
    job.error = timedOut ? 'timeout' : `${failed} asset(s) failed`
    if (successes > 0) {
      job.state = 'partial'
      this.#options.log(`warm node ${job.nodeId}: partial (${job.done}/${job.total}, ${job.bytes} bytes, ${failed} failed)`)
    } else {
      job.state = 'failed'
      this.#options.log(`warm node ${job.nodeId}: failed (${job.error})`)
    }
  }

  #download(
    record: NodeRecord,
    host: string,
    rawUrl: string,
    cookie: string,
    maxBytes: number,
    deadline: number,
    job: InternalJob,
    limiter: RateLimiter | undefined,
    options: { rejectSetCookie: boolean; rejectHtml: boolean; accept: string },
  ): Promise<DownloadResult> {
    return new Promise(resolve => {
      if (job.control.cancelled || this.#closed) {
        resolve({ ok: false, error: 'cancelled' })
        return
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        resolve({ ok: false, error: 'timeout' })
        return
      }
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = (result: DownloadResult): void => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        job.control.clearRequest(req)
        resolve(result)
      }
      const fail = (error: string, status?: number): void => {
        if (settled) return
        req.destroy()
        finish({ ok: false, error, ...(status === undefined ? {} : { status }) })
      }
      const req = httpRequest({
        host: '127.0.0.1',
        port: record.listenPort,
        method: 'GET',
        path: rawUrl,
        agent: false,
        headers: {
          host,
          cookie,
          accept: options.accept,
          'accept-encoding': 'identity',
        },
      }, res => {
        const status = res.statusCode ?? 0
        if (status !== 200) {
          res.resume()
          fail(`http-${status}`, status)
          return
        }
        if (options.rejectSetCookie && res.headers['set-cookie'] !== undefined) {
          res.resume()
          fail('set-cookie', status)
          return
        }
        const contentType = res.headers['content-type']
        const type = Array.isArray(contentType) ? contentType[0] : contentType
        if (options.rejectHtml && type !== undefined && type.toLowerCase().startsWith('text/html')) {
          res.resume()
          fail('html-response', status)
          return
        }
        const chunks: Buffer[] = []
        let total = 0
        let pending: Promise<boolean> = Promise.resolve(true)
        res.on('data', (chunk: Buffer) => {
          if (settled) return
          total += chunk.length
          if (total > maxBytes) {
            fail('too-large', status)
            return
          }
          chunks.push(chunk)
          if (limiter === undefined) return
          const delay = limiter.take(chunk.length)
          if (delay <= 0) return
          res.pause()
          pending = pending.then(async ok => {
            if (!ok || settled) return false
            const remainingNow = deadline - Date.now()
            if (remainingNow <= 0) return false
            const waited = await job.control.wait(Math.min(delay, remainingNow))
            if (!waited || settled) return false
            if (Date.now() > deadline) return false
            res.resume()
            return true
          })
        })
        res.on('end', () => {
          if (settled) return
          if (limiter === undefined) {
            finish({ ok: true, headers: res.headers, body: Buffer.concat(chunks) })
            req.destroy()
            return
          }
          void pending.then(ok => {
            if (settled) return
            if (!ok) {
              fail(job.control.cancelled ? 'cancelled' : Date.now() > deadline ? 'timeout' : 'network')
              return
            }
            if (Date.now() > deadline) {
              fail('timeout')
              return
            }
            finish({ ok: true, headers: res.headers, body: Buffer.concat(chunks) })
            req.destroy()
          })
        })
        res.on('aborted', () => fail('network'))
        res.on('error', () => fail('network'))
      })
      if (!job.control.setRequest(req)) {
        finish({ ok: false, error: 'cancelled' })
        return
      }
      req.on('error', () => fail('network'))
      timer = setTimeout(() => fail('timeout'), Math.max(1, remaining))
      timer.unref?.()
      req.end()
    })
  }
}

/** True when nodeId is one the registry could hold; convenience for endpoint validation. */
export function isWarmNodeId(value: unknown): value is string {
  return typeof value === 'string' && isValidNodeId(value)
}
