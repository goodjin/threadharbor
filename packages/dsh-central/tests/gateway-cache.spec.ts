import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CentralConfig } from '../src/config.ts'
import { call, control, registerNode, requestSwitch, setCookieLines, startCenter, startUpstream, TOKEN, PUBLIC_HOST } from './live-support.ts'
import { FakeClock, TEST_EPOCH_MS } from './helpers.ts'

const dirs: string[] = []
const closers: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

type Fixture = {
  readonly upstream: Awaited<ReturnType<typeof startUpstream>>
  readonly center: Awaited<ReturnType<typeof startCenter>>
  readonly clock: FakeClock
  readonly listenPort: number
  readonly webPort: number
  readonly host: string
  readonly browserCookie: string
  readonly probeSeen: () => number
  readonly assetSeen: (path: string) => number
}

async function warmAndWait(centerPort: number): Promise<void> {
  const start = await control(centerPort, '/central/v1/warm', { nodeId: 'mini' })
  expect(start.status).toBe(200)
  const deadline = Date.now() + 3_000
  while (Date.now() < deadline) {
    const status = await call(centerPort, 'GET', '/central/v1/warm/status?nodeId=mini', { authorization: `Bearer ${TOKEN}` })
    const json = JSON.parse(status.body) as { state: string }
    if (json.state === 'ready') return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('warm did not finish')
}

describe('gateway asset cache hits and auth probing', () => {
  it('serves a warmed asset only with a valid node cookie, preserving cache headers and no Set-Cookie', async () => {
    const noCookie = await setupNoSetCookie()
    await warmAndWait(noCookie.center.port)
    const beforeAssets = noCookie.assetSeen('/plugins/a.js')
    const beforeProbe = noCookie.probeSeen()
    expect(beforeAssets).toBe(1)

    const hit = await call(noCookie.center.gatewayPort!, 'GET', '/plugins/a.js?rev=r1', {
      host: noCookie.host,
      'x-th-node': 'mini',
      cookie: noCookie.browserCookie,
    })
    expect(hit.status).toBe(200)
    expect(hit.body).toBe('console.log("asset-a")\n')
    expect(hit.headers['x-th-cache']).toBe('hit')
    expect(hit.headers['content-type']).toBe('application/javascript')
    expect(hit.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    expect(hit.headers.etag).toBe('"/plugins/a.js"')
    expect(hit.headers['set-cookie']).toBeUndefined()
    expect(noCookie.assetSeen('/plugins/a.js')).toBe(beforeAssets)
    expect(noCookie.probeSeen()).toBe(beforeProbe + 1)

    // Second hit within 300s-style TTL reuses the positive auth cache (no extra probe).
    const second = await call(noCookie.center.gatewayPort!, 'GET', '/plugins/a.js?rev=r1', {
      host: noCookie.host,
      'x-th-node': 'mini',
      cookie: noCookie.browserCookie,
    })
    expect(second.status).toBe(200)
    expect(second.headers['x-th-cache']).toBe('hit')
    expect(noCookie.probeSeen()).toBe(beforeProbe + 1)

    // HEAD reuses the GET entry and returns headers only.
    const head = await call(noCookie.center.gatewayPort!, 'GET', '/plugins/a.js?rev=r1', {
      host: noCookie.host,
      'x-th-node': 'mini',
      cookie: noCookie.browserCookie,
    }, undefined)
    expect(head.status).toBe(200)
    const rawHead = await rawRequest(noCookie.center.gatewayPort!, 'HEAD', '/plugins/a.js?rev=r1', {
      host: noCookie.host,
      'x-th-node': 'mini',
      cookie: noCookie.browserCookie,
    })
    expect(rawHead.status).toBe(200)
    expect(rawHead.body).toBe('')
    expect(rawHead.headers['x-th-cache']).toBe('hit')
    expect(rawHead.headers['content-length']).toBe(String(Buffer.byteLength('console.log("asset-a")\n')))

    // After positive TTL expires, the next hit probes again.
    noCookie.clock.advance(2_500)
    const afterTtl = await call(noCookie.center.gatewayPort!, 'GET', '/plugins/a.js?rev=r1', {
      host: noCookie.host,
      'x-th-node': 'mini',
      cookie: noCookie.browserCookie,
    })
    expect(afterTtl.status).toBe(200)
    expect(afterTtl.headers['x-th-cache']).toBe('hit')
    expect(noCookie.probeSeen()).toBe(beforeProbe + 2)
  })

  it('does not hit cache without a cookie, with a foreign-node cookie, or with an invalid cookie; negative cache short-circuits probe', async () => {
    const fixture = await setupNoSetCookie()
    await warmAndWait(fixture.center.port)
    const initialProbe = fixture.probeSeen()
    const initialAsset = fixture.assetSeen('/plugins/a.js')

    const noCookie = await call(fixture.center.gatewayPort!, 'GET', '/plugins/a.js?rev=r1', {
      host: fixture.host,
      'x-th-node': 'mini',
    })
    expect(noCookie.status).toBe(401)
    expect(noCookie.headers['x-th-cache']).toBe('miss')
    expect(fixture.probeSeen()).toBe(initialProbe)
    expect(fixture.assetSeen('/plugins/a.js')).toBe(initialAsset + 1)

    const foreign = await call(fixture.center.gatewayPort!, 'GET', '/plugins/a.js?rev=r1', {
      host: fixture.host,
      'x-th-node': 'mini',
      cookie: 'thn.other.dsh-auth-test=abc',
    })
    expect(foreign.status).toBe(401)
    expect(foreign.headers['x-th-cache']).toBe('miss')
    expect(fixture.probeSeen()).toBe(initialProbe)

    const wrongCookie = 'thn.mini.dsh-auth-test=wrong'
    const bad1 = await call(fixture.center.gatewayPort!, 'GET', '/plugins/a.js?rev=r1', {
      host: fixture.host,
      'x-th-node': 'mini',
      cookie: wrongCookie,
    })
    expect(bad1.status).toBe(401)
    expect(bad1.headers['x-th-cache']).toBe('miss')
    expect(fixture.probeSeen()).toBe(initialProbe + 1)
    expect(fixture.assetSeen('/plugins/a.js')).toBe(initialAsset + 3)

    const bad2 = await call(fixture.center.gatewayPort!, 'GET', '/plugins/a.js?rev=r1', {
      host: fixture.host,
      'x-th-node': 'mini',
      cookie: wrongCookie,
    })
    expect(bad2.status).toBe(401)
    expect(fixture.probeSeen()).toBe(initialProbe + 1) // negative cache

    fixture.clock.advance(1_500)
    const bad3 = await call(fixture.center.gatewayPort!, 'GET', '/plugins/a.js?rev=r1', {
      host: fixture.host,
      'x-th-node': 'mini',
      cookie: wrongCookie,
    })
    expect(bad3.status).toBe(401)
    expect(fixture.probeSeen()).toBe(initialProbe + 2)
  })

  it('does not cache HTML or API responses', async () => {
    const fixture = await setupNoSetCookie()
    await warmAndWait(fixture.center.port)
    const root = await call(fixture.center.gatewayPort!, 'GET', '/', {
      host: fixture.host,
      'x-th-node': 'mini',
      cookie: fixture.browserCookie,
    })
    expect(root.status).toBe(200)
    expect(root.headers['x-th-cache']).toBeUndefined()
    const api = await call(fixture.center.gatewayPort!, 'GET', '/api/data', {
      host: fixture.host,
      'x-th-node': 'mini',
      cookie: fixture.browserCookie,
    })
    expect(api.status).toBe(200)
    expect(api.headers['x-th-cache']).toBeUndefined()
  })

  it('misses and forwards when the cached entry TTL expired', async () => {
    const fixture = await setupNoSetCookie({ assetCacheTtlSec: 2 })
    await warmAndWait(fixture.center.port)
    const before = fixture.assetSeen('/plugins/a.js')
    fixture.clock.advance(3_000)
    const reply = await call(fixture.center.gatewayPort!, 'GET', '/plugins/a.js?rev=r1', {
      host: fixture.host,
      'x-th-node': 'mini',
      cookie: fixture.browserCookie,
    })
    expect(reply.status).toBe(200)
    expect(reply.headers['x-th-cache']).toBe('miss')
    expect(fixture.assetSeen('/plugins/a.js')).toBe(before + 1)
    expect(reply.body).toBe('console.log("asset-a")\n')
  })
})

async function setupNoSetCookie(options: Partial<CentralConfig> = {}): Promise<Fixture> {
  const cacheDir = mkdtempSync(join(tmpdir(), 'central-gw-cache2-'))
  dirs.push(cacheDir)
  const clock = new FakeClock(TEST_EPOCH_MS)
  const assetBodies = new Map<string, Buffer>([
    ['/plugins/a.js', Buffer.from('console.log("asset-a")\n')],
    ['/plugins/b.js', Buffer.from('console.log("asset-b")\n')],
  ])
  let probeCount = 0
  const assetCounts = new Map<string, number>()
  const upstream = await startUpstream((_req, res, seen) => {
    if (seen.url.startsWith('/?token=')) {
      res.writeHead(303, { 'set-cookie': 'dsh-auth-test=abc; Path=/; HttpOnly; SameSite=Strict; Secure' })
      res.end()
      return
    }
    if (seen.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end('<!doctype html><html><head><script src="/plugins/a.js?rev=r1"></script><link rel="stylesheet" href="/plugins/b.js?rev=r1"></head></html>')
      return
    }
    if (seen.url === '/api/threadharbor.central.tunnel') {
      probeCount += 1
      expect(seen.headers.host).toMatch(new RegExp(`^${PUBLIC_HOST.replaceAll('.', '\\.')}:\\d+$`))
      res.writeHead(seen.headers.cookie === 'dsh-auth-test=abc' ? 200 : 401, { 'content-type': 'application/json' })
      res.end('{}')
      return
    }
    const path = seen.url.split('?', 1)[0] ?? ''
    if (assetBodies.has(path)) {
      assetCounts.set(path, (assetCounts.get(path) ?? 0) + 1)
      if (seen.headers.cookie !== 'dsh-auth-test=abc') {
        res.writeHead(401, { 'content-type': 'text/plain' })
        res.end('unauthorized')
        return
      }
      const body = assetBodies.get(path)!
      res.writeHead(200, {
        'content-type': path.endsWith('.css') ? 'text/css' : 'application/javascript',
        'cache-control': 'public, max-age=31536000, immutable',
        etag: `"${path}"`,
        'content-length': String(body.length),
      })
      res.end(body)
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":true}')
  })
  closers.push(upstream.close)
  const center = await startCenter(upstream.port, clock, {
    webMode: 'port',
    gatewayListen: '127.0.0.1:0',
    portSpan: 1,
    assetCacheDir: cacheDir,
    warmRateBytesPerSec: 1024 * 1024,
    cacheAuthCheckTtlSec: 2,
    cacheAuthCheckNegativeSec: 1,
    ...options,
  })
  closers.push(center.close)
  const listenPort = await registerNode(center.port, { nodeId: 'mini', launchToken: 'launch-token-mini' })
  const webPort = listenPort + 10_000
  const host = `${PUBLIC_HOST}:${webPort}`
  const grant = await requestSwitch(center.port, 'mini')
  const redeem = await call(center.gatewayPort!, 'GET', `/?switch=${encodeURIComponent(grant.grant)}`, {
    host,
    'x-th-node': 'mini',
  })
  expect(redeem.status).toBe(303)
  const cookies = setCookieLines(redeem).map(line => line.split(';', 1)[0]!).filter(Boolean)
  const browserCookie = cookies.join('; ')
  return {
    upstream,
    center,
    clock,
    listenPort,
    webPort,
    host,
    browserCookie,
    probeSeen: () => probeCount,
    assetSeen: path => assetCounts.get(path) ?? 0,
  }
}

function rawRequest(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string>,
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    import('node:http').then(({ request }) => {
      const req = request({ host: '127.0.0.1', port, method, path, headers, agent: false }, res => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        }))
      })
      req.on('error', reject)
      req.end()
    }).catch(reject)
  })
}
