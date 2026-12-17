import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { extractAssetUrls, revFingerprint } from '../src/warm.ts'
import type { CentralConfig } from '../src/config.ts'
import { call, control, registerNode, startCenter, startUpstream, TOKEN } from './live-support.ts'

const dirs: string[] = []
const closers: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function getStatus(port: number, nodeId: string) {
  return call(port, 'GET', `/central/v1/warm/status?nodeId=${encodeURIComponent(nodeId)}`, {
    authorization: `Bearer ${TOKEN}`,
  })
}

async function waitForState(port: number, nodeId: string, wanted: string, timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs
  let last: any
  while (Date.now() < deadline) {
    const reply = await getStatus(port, nodeId)
    last = JSON.parse(reply.body)
    if (last.state === wanted) return last
    if (last.state === 'ready' || last.state === 'partial' || last.state === 'failed') return last
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error(`warm did not reach ${wanted}; last=${JSON.stringify(last)}`)
}

type WarmFixture = {
  readonly upstream: Awaited<ReturnType<typeof startUpstream>>
  readonly center: Awaited<ReturnType<typeof startCenter>>
  readonly cacheDir: string
  readonly listenPort: number
  readonly html: string
  readonly statuses: Map<string, number>
  readonly assetBodies: Map<string, Buffer>
}

const DEFAULT_HTML = `<!doctype html><html><head>
<link rel="modulepreload" href="./plugins/a.js?rev=r1">
<script type="module" src="plugins/b.js?rev=r1"></script>
<link rel="stylesheet" href="assets/c.css?rev=r1">
<script src="https://evil.example/plugins/evil.js"></script>
<script src="//evil.example/plugins/evil.js"></script>
<img src="/api/secret">
<link href="/plugins/../api/secret.js">
</head><body>shell</body></html>`

async function setupWarm(options: {
  overrides?: Partial<CentralConfig>
  html?: string
} = {}): Promise<WarmFixture> {
  const cacheDir = tempDir('central-warm-cache-')
  const statuses = new Map<string, number>()
  const assetBodies = new Map<string, Buffer>()
  const html = options.html ?? DEFAULT_HTML
  let upstream!: WarmFixture['upstream']
  upstream = await startUpstream((_req, res, seen) => {
    if (seen.url.startsWith('/?token=')) {
      res.writeHead(303, {
        'set-cookie': 'dsh-auth-test=warm-cookie; Path=/; HttpOnly; SameSite=Strict; Secure',
      })
      res.end()
      return
    }
    if (seen.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(html)
      return
    }
    const path = seen.url.split('?', 1)[0] ?? ''
    if (assetBodies.has(path)) {
      const body = assetBodies.get(path)!
      const status = statuses.get(path) ?? 200
      res.writeHead(status, {
        'content-type': path.endsWith('.css') ? 'text/css' : 'application/javascript',
        'cache-control': 'public, max-age=31536000, immutable',
        etag: `"${path}"`,
        'content-length': String(body.length),
      })
      res.end(body)
      return
    }
    res.writeHead(404, { 'content-type': 'text/plain' })
    res.end('not found')
  })
  closers.push(upstream.close)
  assetBodies.set('/plugins/a.js', Buffer.from('a'.repeat(10)))
  assetBodies.set('/plugins/b.js', Buffer.from('b'.repeat(20)))
  assetBodies.set('/assets/c.css', Buffer.from('c'.repeat(30)))
  for (const path of assetBodies.keys()) statuses.set(path, 200)

  const center = await startCenter(upstream.port, undefined, {
    webMode: 'port',
    gatewayListen: '127.0.0.1:0',
    portSpan: 2,
    assetCacheDir: cacheDir,
    assetCacheEnabled: true,
    warmRateBytesPerSec: 1024 * 1024,
    warmTimeoutMs: 5_000,
    ...options.overrides,
  })
  closers.push(center.close)
  const listenPort = await registerNode(center.port, { nodeId: 'mini', launchToken: 'launch-token-mini' })
  return { upstream, center, cacheDir, listenPort, html, statuses, assetBodies }
}

describe('warm endpoints auth/validation', () => {
  it('requires known token, validates body/node/mode/reachability', async () => {
    const { center, upstream } = await setupWarm()
    const noAuth = await call(center.port, 'POST', '/central/v1/warm', { 'content-type': 'application/json' }, JSON.stringify({ nodeId: 'mini' }))
    expect(noAuth.status).toBe(401)
    expect((await control(center.port, '/central/v1/warm', { nodeId: 'bad id!' })).status).toBe(400)
    expect((await control(center.port, '/central/v1/warm', { nodeId: 'mini', force: 'yes' })).status).toBe(400)
    expect((await control(center.port, '/central/v1/warm', { nodeId: 'ghost' })).status).toBe(404)

    await registerNode(center.port, { nodeId: 'alpha', heartbeat: false })
    expect((await control(center.port, '/central/v1/warm', { nodeId: 'alpha' })).status).toBe(502)
    expect(upstream.seen.some(entry => entry.url.startsWith('/?token='))).toBe(false)

    const status = await call(center.port, 'GET', '/central/v1/warm/status', { authorization: `Bearer ${TOKEN}` })
    expect(status.status).toBe(400)
    const unknown = await getStatus(center.port, 'ghost')
    expect(unknown.status).toBe(404)
  })

  it('path mode rejects warm as unavailable', async () => {
    const cacheDir = tempDir('central-warm-path-')
    const upstream = await startUpstream((_req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html></html>') })
    closers.push(upstream.close)
    const center = await startCenter(upstream.port, undefined, { assetCacheDir: cacheDir })
    closers.push(center.close)
    await registerNode(center.port, { nodeId: 'mini' })
    const reply = await control(center.port, '/central/v1/warm', { nodeId: 'mini' })
    expect(reply.status).toBe(409)
    expect(JSON.parse(reply.body)).toEqual({ error: 'warm-unavailable' })
  })
})

describe('WarmManager progress and cache', () => {
  it('warms shell assets sequentially, filters foreign paths, reports ready with cache stats', async () => {
    const logs: string[] = []
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => {
      logs.push(String(chunk))
      return true
    }) as typeof process.stderr.write)
    try {
      const { center, upstream, cacheDir } = await setupWarm()
      const start = await control(center.port, '/central/v1/warm', { nodeId: 'mini' })
      expect(start.status).toBe(200)
      const started = JSON.parse(start.body)
      expect(started).toMatchObject({ nodeId: 'mini', state: 'running' })
      expect(typeof started.jobId).toBe('string')
      const status = await waitForState(center.port, 'mini', 'ready')
      expect(status).toMatchObject({
        nodeId: 'mini',
        state: 'ready',
        phase: 'done',
        done: 3,
        total: 3,
        percent: 100,
      })
      expect(status.bytes).toBe(60)
      expect(status.totalBytes).toBe(60)
      expect(status.rev).toBeTruthy()
      expect(status.cachedAt).toBeTypeOf('number')
      expect(status.failures).toBeUndefined()

      // Only allowed same-origin static URLs were fetched; foreign/API/traversal never reached the node.
      const assetRequests = upstream.seen.filter(entry => entry.url.startsWith('/plugins/') || entry.url.startsWith('/assets/'))
      expect(assetRequests.map(entry => entry.url)).toEqual([
        '/plugins/a.js?rev=r1',
        '/plugins/b.js?rev=r1',
        '/assets/c.css?rev=r1',
      ])
      expect(upstream.seen.some(entry => entry.url.includes('evil') || entry.url.startsWith('/api/secret') || entry.url.includes('/../'))).toBe(false)
      for (const request of assetRequests) {
        expect(request.headers.cookie).toBe('dsh-auth-test=warm-cookie')
        expect(request.headers.host).toBe(`center.example.com:${(center as any).server.registry.get('mini')!.listenPort + 10_000}`)
      }

      expect(center.server.assetCache.stats()).toMatchObject({ entries: 3, bytes: 60 })
      const cached = center.server.assetCache.get('mini', 'GET', '/plugins/a.js?rev=r1')
      expect(cached?.entry.contentType).toBe('application/javascript')
      expect(cached?.entry.cacheControl).toBe('public, max-age=31536000, immutable')
      expect(cached?.entry.etag).toBe('"/plugins/a.js"')

      // Status/logs never leak cookie, launch token, or asset query secrets.
      const statusText = JSON.stringify(status)
      expect(statusText).not.toContain('warm-cookie')
      expect(statusText).not.toContain('launch-token-mini')
      expect(logs.join('')).not.toContain('warm-cookie')
      expect(logs.join('')).not.toContain('launch-token-mini')
      expect(logs.join('')).toContain('warm node mini: ready')
      expect(cacheDir).toBeTruthy()
    } finally {
      spy.mockRestore()
    }
  })

  it('reuses a running job idempotently per node', async () => {
    const cacheDir = tempDir('central-warm-idem-')
    const upstream = await startUpstream((_req, res, seen) => {
      if (seen.url.startsWith('/?token=')) {
        res.writeHead(303, { 'set-cookie': 'dsh-auth-test=ok; Path=/; Secure' })
        res.end()
      } else if (seen.url === '/') {
        res.writeHead(200, { 'content-type': 'text/html' })
        res.end('<script src="/plugins/big.js?rev=1"></script>')
      } else {
        res.writeHead(200, { 'content-type': 'application/javascript' })
        res.end(Buffer.alloc(2048, 1))
      }
    })
    closers.push(upstream.close)
    const center = await startCenter(upstream.port, undefined, {
      webMode: 'port',
      gatewayListen: '127.0.0.1:0',
      assetCacheDir: cacheDir,
      warmRateBytesPerSec: 1024,
    })
    closers.push(center.close)
    await registerNode(center.port, { nodeId: 'mini' })
    const first = JSON.parse((await control(center.port, '/central/v1/warm', { nodeId: 'mini' })).body)
    const second = JSON.parse((await control(center.port, '/central/v1/warm', { nodeId: 'mini' })).body)
    expect(second.jobId).toBe(first.jobId)
  })

  it('returns partial on one failed asset, then retries only the missing asset without refetching cached ones', async () => {
    const { center, upstream, statuses } = await setupWarm()
    statuses.set('/plugins/b.js', 500)
    const first = JSON.parse((await control(center.port, '/central/v1/warm', { nodeId: 'mini' })).body)
    const partial = await waitForState(center.port, 'mini', 'partial')
    expect(partial.state).toBe('partial')
    expect(partial.done).toBe(3)
    expect(partial.total).toBe(3)
    expect(partial.failures).toEqual([{ path: '/plugins/b.js', error: 'http-500', status: 500 }])
    expect(center.server.assetCache.stats().entries).toBe(2)
    const firstRequests = upstream.seen.filter(entry => entry.url === '/plugins/b.js?rev=r1')
    expect(firstRequests).toHaveLength(1)

    statuses.set('/plugins/b.js', 200)
    const second = JSON.parse((await control(center.port, '/central/v1/warm', { nodeId: 'mini' })).body)
    expect(second.jobId).not.toBe(first.jobId)
    const ready = await waitForState(center.port, 'mini', 'ready')
    expect(ready.done).toBe(3)
    expect(ready.failures).toBeUndefined()
    expect(center.server.assetCache.stats().entries).toBe(3)
    // Cached a.css and a.js were not re-fetched; only the previously failed b.js was retried.
    expect(upstream.seen.filter(entry => entry.url === '/plugins/a.js?rev=r1')).toHaveLength(1)
    expect(upstream.seen.filter(entry => entry.url === '/assets/c.css?rev=r1')).toHaveLength(1)
    expect(upstream.seen.filter(entry => entry.url === '/plugins/b.js?rev=r1')).toHaveLength(2)

    // force=true refetches everything.
    const third = JSON.parse((await control(center.port, '/central/v1/warm', { nodeId: 'mini', force: true })).body)
    expect(third.jobId).not.toBe(second.jobId)
    await waitForState(center.port, 'mini', 'ready')
    expect(upstream.seen.filter(entry => entry.url === '/plugins/a.js?rev=r1')).toHaveLength(2)
  })

  it('returns failed when all assets fail and when token exchange fails', async () => {
    const { center, statuses } = await setupWarm()
    for (const path of statuses.keys()) statuses.set(path, 404)
    await control(center.port, '/central/v1/warm', { nodeId: 'mini' })
    const failed = await waitForState(center.port, 'mini', 'failed')
    expect(failed.state).toBe('failed')
    expect(failed.done).toBe(3)
    expect(failed.failures).toHaveLength(3)
    expect(center.server.assetCache.stats().entries).toBe(0)

    const cacheDir = tempDir('central-warm-exfail-')
    const upstream = await startUpstream((_req, res) => { res.writeHead(403, { 'content-type': 'text/plain' }); res.end('no') })
    closers.push(upstream.close)
    const center2 = await startCenter(upstream.port, undefined, {
      webMode: 'port',
      gatewayListen: '127.0.0.1:0',
      assetCacheDir: cacheDir,
    })
    closers.push(center2.close)
    await registerNode(center2.port, { nodeId: 'mini' })
    await control(center2.port, '/central/v1/warm', { nodeId: 'mini' })
    const bad = await waitForState(center2.port, 'mini', 'failed')
    expect(bad.error).toContain('exchange')
  })

  it('cancels a running job, keeps cached assets, and reports partial', async () => {
    const cacheDir = tempDir('central-warm-cancel-')
    const upstream = await startUpstream((_req, res, seen) => {
      if (seen.url.startsWith('/?token=')) {
        res.writeHead(303, { 'set-cookie': 'dsh-auth-test=ok; Path=/; Secure' })
        res.end()
      } else if (seen.url === '/') {
        res.writeHead(200, { 'content-type': 'text/html' })
        res.end('<script src="/plugins/a.js?rev=1"></script><script src="/plugins/b.js?rev=1"></script>')
      } else if (seen.url === '/plugins/a.js?rev=1') {
        res.writeHead(200, { 'content-type': 'application/javascript' })
        res.end(Buffer.alloc(32, 1))
      } else {
        res.writeHead(200, { 'content-type': 'application/javascript' })
        res.end(Buffer.alloc(8192, 2))
      }
    })
    closers.push(upstream.close)
    const center = await startCenter(upstream.port, undefined, {
      webMode: 'port',
      gatewayListen: '127.0.0.1:0',
      assetCacheDir: cacheDir,
      warmRateBytesPerSec: 2048,
    })
    closers.push(center.close)
    await registerNode(center.port, { nodeId: 'mini' })
    await control(center.port, '/central/v1/warm', { nodeId: 'mini' })
    const deadline = Date.now() + 2_000
    while (Date.now() < deadline) {
      const status = JSON.parse((await getStatus(center.port, 'mini')).body)
      if (status.done >= 1) break
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    const cancelled = await control(center.port, '/central/v1/warm/cancel', { nodeId: 'mini' })
    expect(cancelled.status).toBe(200)
    const body = JSON.parse(cancelled.body)
    expect(body.state).toBe('partial')
    expect(body.done).toBeLessThan(body.total)
    expect(center.server.assetCache.stats().entries).toBe(1)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(center.server.assetCache.stats().entries).toBe(1)
    // Cancel with no running job leaves status partial.
    const again = JSON.parse((await control(center.port, '/central/v1/warm/cancel', { nodeId: 'mini' })).body)
    expect(again.state).toBe('partial')
  })

  it('idle status before any warm job', async () => {
    const { center } = await setupWarm()
    const idle = JSON.parse((await getStatus(center.port, 'mini')).body)
    expect(idle).toMatchObject({ nodeId: 'mini', state: 'idle', phase: 'done', done: 0, total: 0, percent: 0 })
  })
})

describe('shell HTML asset URL extraction', () => {
  it('resolves relative, ./ and absolute forms while preserving ?? merged query, rev, and order', () => {
    const html = `<!doctype html><html><head>
<link rel="preload" as="script" href="plugins/??a.js,b.js&rev=r1">
<link rel="modulepreload" href="./assets/index-abc.js">
<link rel=stylesheet href='./assets/index-abc.css'>
<script type="module" src="./assets/index-abc.js"></script>
<script src="/plugins/single.js?rev=r2&amp;x=1"></script>
<link rel="preload" href="assets/plain.png">
<script src=plugins/unquoted.js></script>
<link href="/assets/dup.css"><link href="./assets/dup.css">
<link rel="preload" href="./assets/x.css#frag">
</head><body>
<script src="https://evil.example/plugins/evil.js"></script>
<script src="//evil.example/assets/evil.js"></script>
<script src="javascript:alert(1)"></script>
<script src="data:text/javascript,alert(1)"></script>
<script src="../plugins/escape.js"></script>
<script src="assets/../api/secret"></script>
<script src="/plugins/%2e%2e/api/secret.js"></script>
<script src="/api/secret"></script>
<script src="/plugins/a.js?token=secret"></script>
<script src="/plugins/a.js?switch=grant"></script>
<script src="/plugins/a.js?embed=1"></script>
<img src="/favicon.ico">
<a href="/other/page">x</a>
<script data-src="/plugins/not-real.js"></script>
</body></html>`
    expect(extractAssetUrls(html)).toEqual([
      '/plugins/??a.js,b.js&rev=r1',
      '/assets/index-abc.js',
      '/assets/index-abc.css',
      '/plugins/single.js?rev=r2&x=1',
      '/assets/plain.png',
      '/plugins/unquoted.js',
      '/assets/dup.css',
      '/assets/x.css',
    ])
  })

  it('handles absolute root paths and keeps rev fingerprint sensitive to rev/assets', () => {
    expect(extractAssetUrls('<script src="/plugins/a.js?rev=1"></script><link href="/assets/b.css?rev=1">')).toEqual([
      '/plugins/a.js?rev=1',
      '/assets/b.css?rev=1',
    ])
    const merged = extractAssetUrls('<link rel="preload" href="plugins/??a.js,b.js&rev=r1">')
    expect(merged).toEqual(['/plugins/??a.js,b.js&rev=r1'])
    expect(revFingerprint(merged)).toBe(revFingerprint(merged))
    expect(revFingerprint(merged)).not.toBe(revFingerprint(['/plugins/??a.js,b.js&rev=r2']))
    expect(revFingerprint(['/plugins/a.js?rev=r1'])).not.toBe(revFingerprint(['/plugins/a.js?rev=r1', '/assets/b.css?rev=r1']))
  })

  it('resolves ./plugins and ./assets relative forms', () => {
    expect(extractAssetUrls(`
      <link rel="modulepreload" href="./plugins/a.js?rev=1">
      <script type="module" src="./assets/index.js"></script>
      <link rel="stylesheet" href="./assets/index.css">
    `)).toEqual(['/plugins/a.js?rev=1', '/assets/index.js', '/assets/index.css'])
  })
})

describe('P1 configuration fields', () => {
  const dir = tempDir('central-p1-config-')
  const file = join(dir, 'config.yml')
  function config(extra = '') {
    mkdirSync(dir, { recursive: true })
    writeFileSync(file, `publicHost: center.example.com\nsharedToken: test-only\n${extra}`)
    return loadConfig(file)
  }

  it('has documented defaults', () => {
    expect(config()).toMatchObject({
      assetCacheEnabled: true,
      assetCacheDir: '/var/lib/threadharbor/asset-cache',
      assetCacheMaxBytes: 256 * 1024 * 1024,
      assetCacheMaxObjectBytes: 32 * 1024 * 1024,
      assetCacheTtlSec: 7 * 24 * 60 * 60,
      warmRateBytesPerSec: 512 * 1024,
      warmTimeoutMs: 10 * 60 * 1000,
      cacheAuthCheckTtlSec: 300,
      cacheAuthCheckNegativeSec: 10,
    })
  })

  it('parses overrides and rejects invalid values', () => {
    const parsed = config([
      'assetCacheEnabled: false',
      'assetCacheDir: cache/assets',
      'assetCacheMaxBytes: 1024',
      'assetCacheMaxObjectBytes: 512',
      'assetCacheTtlSec: 60',
      'warmRateBytesPerSec: 2048',
      'warmTimeoutMs: 5000',
      'cacheAuthCheckTtlSec: 30',
      'cacheAuthCheckNegativeSec: 5',
    ].join('\n') + '\n')
    expect(parsed).toMatchObject({
      assetCacheEnabled: false,
      assetCacheDir: join(dir, 'cache/assets'),
      assetCacheMaxBytes: 1024,
      assetCacheMaxObjectBytes: 512,
      assetCacheTtlSec: 60,
      warmRateBytesPerSec: 2048,
      warmTimeoutMs: 5000,
      cacheAuthCheckTtlSec: 30,
      cacheAuthCheckNegativeSec: 5,
    })
    expect(() => config('assetCacheDir: ""\n')).toThrow('assetCacheDir')
    expect(() => config('assetCacheEnabled: "yes"\n')).toThrow('assetCacheEnabled')
    expect(() => config('assetCacheMaxBytes: -1\n')).toThrow('assetCacheMaxBytes')
    expect(() => config('assetCacheMaxObjectBytes: 0\n')).toThrow('assetCacheMaxObjectBytes')
    expect(() => config('warmRateBytesPerSec: 0\n')).toThrow('warmRateBytesPerSec')
    expect(() => config('warmTimeoutMs: x\n')).toThrow('warmTimeoutMs')
    expect(() => config('cacheAuthCheckTtlSec: 0\n')).toThrow('cacheAuthCheckTtlSec')
    expect(() => config('cacheAuthCheckNegativeSec: 0\n')).toThrow('cacheAuthCheckNegativeSec')
  })
})
