/**
 * Multi-port gateway integration tests: routing/Host validation, grant redeem,
 * cookie translation, raw passthrough, embed narrow guard and WebSocket upgrade.
 */

import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CentralConfig } from '../src/config.ts'
import { call, PUBLIC_HOST, registerNode, requestSwitch, startCenter } from './live-support.ts'

type Seen = { method: string; url: string; headers: IncomingHttpHeaders }
type UpgradeSeen = { url: string; headers: IncomingHttpHeaders }
type Handler = (req: IncomingMessage, res: ServerResponse, seen: Seen) => void | Promise<void>

const closers: Array<() => Promise<void>> = []
const OFFSET = 17

afterEach(async () => {
  for (const close of closers.reverse()) await close()
  closers.length = 0
})

function listen(server: ReturnType<typeof createServer>): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))
  })
}

async function startNode(handler: Handler, options: {
  upgradeResponse?: { status: number; statusText?: string; body: Buffer }
  upgradeFailures?: number
} = {}): Promise<{
  port: number
  seen: Seen[]
  upgrades: UpgradeSeen[]
  close: () => Promise<void>
}> {
  const seen: Seen[] = []
  const upgrades: UpgradeSeen[] = []
  const server = createServer((req, res) => {
    const record: Seen = { method: req.method ?? '', url: req.url ?? '', headers: req.headers }
    seen.push(record)
    void handler(req, res, record)
  })
  let upgradeFailures = options.upgradeFailures ?? 0
  server.on('upgrade', (req, socket) => {
    upgrades.push({ url: req.url ?? '', headers: req.headers })
    if (upgradeFailures > 0) {
      upgradeFailures -= 1
      socket.destroy()
      return
    }
    if (options.upgradeResponse !== undefined) {
      const { status, statusText = '', body } = options.upgradeResponse
      socket.write(
        `HTTP/1.1 ${status} ${statusText}\r\n`
        + 'content-type: text/plain\r\n'
        + `content-length: ${body.length}\r\n`
        + 'connection: close\r\n\r\n',
      )
      socket.end(body)
      socket.on('error', () => socket.destroy())
      return
    }
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSet-Cookie: dsh-auth-up=up; Path=/; HttpOnly; SameSite=Strict\r\n\r\n')
    socket.on('data', chunk => socket.write(chunk))
    socket.on('error', () => socket.destroy())
    socket.on('end', () => socket.destroy())
    socket.on('close', () => socket.destroy())
  })
  const port = await listen(server)
  return {
    port,
    seen,
    upgrades,
    close: () => new Promise<void>(resolve => {
      server.closeAllConnections?.()
      server.close(() => resolve())
    }),
  }
}

type GatewaySetup = {
  upstream: Awaited<ReturnType<typeof startNode>>
  center: Awaited<ReturnType<typeof startCenter>>
  listenPort: number
  webPort: number
  host: string
  gatewayPort: number
}

async function setupGateway(
  handler: Handler,
  options: {
    overrides?: Partial<CentralConfig>
    register?: { nodeId?: string; heartbeat?: boolean }
    skipRegister?: boolean
    upgradeResponse?: { status: number; statusText?: string; body: Buffer }
    upgradeFailures?: number
  } = {},
): Promise<GatewaySetup> {
  const upstream = await startNode(handler, {
    ...(options.upgradeResponse === undefined ? {} : { upgradeResponse: options.upgradeResponse }),
    ...(options.upgradeFailures === undefined ? {} : { upgradeFailures: options.upgradeFailures }),
  })
  closers.push(upstream.close)
  const dir = mkdtempSync(join(tmpdir(), 'gateway-test-'))
  const stateFile = join(dir, 'ports.json')
  writeFileSync(stateFile, JSON.stringify({ mini: upstream.port }))
  const base = upstream.port > 1 ? upstream.port - 1 : 1
  const center = await startCenter(upstream.port, undefined, {
    webMode: 'port',
    gatewayListen: '127.0.0.1:0',
    gatewayPortOffset: OFFSET,
    portBase: base,
    portSpan: 2,
    portStateFile: stateFile,
    embedFrameAncestors: ['http://127.0.0.1:*', 'https://parent.example'],
    ...options.overrides,
  })
  closers.push(center.close)
  let listenPort = upstream.port
  if (options.skipRegister !== true) {
    listenPort = await registerNode(center.port, { nodeId: 'mini', ...options.register })
  }
  const gatewayPort = center.gatewayPort
  if (gatewayPort === undefined) throw new Error('gateway listener did not start')
  const webPort = listenPort + OFFSET
  return { upstream, center, listenPort, webPort, host: `${PUBLIC_HOST}:${webPort}`, gatewayPort }
}

function gwRequest(
  setup: GatewaySetup,
  method: string,
  path: string,
  extraHeaders: Record<string, string> = {},
  body?: string,
): ReturnType<typeof call> {
  return call(setup.gatewayPort, method, path, {
    host: setup.host,
    'x-th-node': 'mini',
    ...extraHeaders,
  }, body)
}

function openRaw(port: number): Promise<{ socket: Socket; waitFor: (needle: string, timeoutMs?: number) => Promise<void>; text: () => string }> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port })
    let buffer = ''
    const waiters: Array<{ needle: string; hit: () => void }> = []
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('latin1')
      for (const waiter of [...waiters]) {
        if (buffer.includes(waiter.needle)) {
          waiters.splice(waiters.indexOf(waiter), 1)
          waiter.hit()
        }
      }
    })
    socket.once('connect', () => resolve({
      socket,
      text: () => buffer,
      waitFor: (needle, timeoutMs = 3000) => new Promise<void>((done, fail) => {
        if (buffer.includes(needle)) return done()
        const timer = setTimeout(() => fail(new Error(`timed out waiting for ${JSON.stringify(needle)}; got ${JSON.stringify(buffer.slice(0, 400))}`)), timeoutMs)
        waiters.push({ needle, hit: () => { clearTimeout(timer); done() } })
      }),
    }))
    socket.once('error', reject)
  })
}

function setCookieLines(headers: IncomingHttpHeaders): string[] {
  const value = headers['set-cookie']
  return value === undefined ? [] : Array.isArray(value) ? value : [value]
}

describe('端口网关：开关与监听', () => {
  it('path 模式不启动第二监听（旧 /h/ 行为保持不变）', async () => {
    const upstream = await startNode((_req, res) => { res.writeHead(200); res.end('ok') })
    closers.push(upstream.close)
    const center = await startCenter(upstream.port)
    closers.push(center.close)
    expect(center.gatewayPort).toBeUndefined()
    expect(center.server.gatewayListeningPort).toBeUndefined()
  })
})

describe('端口网关：路由与 Host/X-Th-Node 校验', () => {
  it('未知/缺失 X-Th-Node 404、错 Host 400、离线 502、健康节点正常', async () => {
    const upstream = await startNode((_req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok') })
    closers.push(upstream.close)
    const dir = mkdtempSync(join(tmpdir(), 'gateway-route-'))
    const stateFile = join(dir, 'ports.json')
    writeFileSync(stateFile, JSON.stringify({ mini: upstream.port }))
    const center = await startCenter(upstream.port, undefined, {
      webMode: 'port',
      gatewayListen: '127.0.0.1:0',
      gatewayPortOffset: OFFSET,
      portBase: upstream.port > 1 ? upstream.port - 1 : 1,
      portSpan: 2,
      portStateFile: stateFile,
    })
    closers.push(center.close)
    await registerNode(center.port, { nodeId: 'mini' })
    const gatewayPort = center.gatewayPort!
    const webPort = upstream.port + OFFSET
    const host = `${PUBLIC_HOST}:${webPort}`

    const unknown = await call(gatewayPort, 'GET', '/', { host, 'x-th-node': 'ghost' })
    expect(unknown.status).toBe(404)
    const missing = await call(gatewayPort, 'GET', '/', { host })
    expect(missing.status).toBe(404)
    const badNode = await call(gatewayPort, 'GET', '/', { host, 'x-th-node': 'BAD!' })
    expect(badNode.status).toBe(404)

    const wrongHostName = await call(gatewayPort, 'GET', '/', { host: `evil.example:${webPort}`, 'x-th-node': 'mini' })
    expect(wrongHostName.status).toBe(400)
    const wrongPort = await call(gatewayPort, 'GET', '/', { host: `${PUBLIC_HOST}:${webPort + 1}`, 'x-th-node': 'mini' })
    expect(wrongPort.status).toBe(400)
    const missingPort = await call(gatewayPort, 'GET', '/', { host: PUBLIC_HOST, 'x-th-node': 'mini' })
    expect(missingPort.status).toBe(400)

    const offlinePort = await registerNode(center.port, { nodeId: 'alpha', heartbeat: false })
    const offline = await call(gatewayPort, 'GET', '/', {
      host: `${PUBLIC_HOST}:${offlinePort + OFFSET}`,
      'x-th-node': 'alpha',
    })
    expect(offline.status).toBe(502)

    const ok = await call(gatewayPort, 'GET', '/', { host, 'x-th-node': 'mini' })
    expect(ok.status).toBe(200)
    expect(ok.body).toBe('ok')
  })
})

describe('端口网关：grant 换票与 Cookie 前缀', () => {
  it('有效 grant → 303 Location 去 switch + 前缀 Secure cookie + embed SameSite=None；grant 一次性、错节点拒绝', async () => {
    const setup = await setupGateway((req, res) => {
      if (req.url?.startsWith('/?token=')) {
        res.writeHead(303, {
          location: '/',
          'set-cookie': [
            'dsh-auth-deadbeef=abc; Path=/; Max-Age=2592000; Expires=Wed, 21 Oct 2026 07:28:00 GMT; HttpOnly; SameSite=Strict',
            'biz=keep; Path=/app; Domain=.example.com; Partitioned',
            '__Host-bad=drop; Path=/',
          ],
        })
        res.end()
        return
      }
      res.writeHead(200)
      res.end('ok')
    })
    // Register a second node for the wrong-node grant check.
    await registerNode(setup.center.port, { nodeId: 'alpha' })
    const alphaListen = setup.center.server.registry.get('alpha')!.listenPort
    const grant = await requestSwitch(setup.center.port, 'mini')
    const reply = await gwRequest(setup, 'GET', `/?switch=${encodeURIComponent(grant.grant)}&embed=1`, {
      'sec-fetch-site': 'cross-site',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'iframe',
      referer: 'http://127.0.0.1:60350/',
    })
    expect(reply.status).toBe(303)
    expect(reply.headers.location).toBe('/?embed=1')
    expect(reply.headers['referrer-policy']).toBe('origin')
    expect(reply.headers['cache-control']).toBe('no-store')
    const cookies = setCookieLines(reply.headers)
    expect(cookies).toHaveLength(2)
    expect(cookies[0]).toBe(
      'thn.mini.dsh-auth-deadbeef=abc; Path=/; SameSite=None; Max-Age=2592000; Expires=Wed, 21 Oct 2026 07:28:00 GMT; HttpOnly; Secure',
    )
    expect(cookies[1]).toBe('thn.mini.biz=keep; Path=/app; SameSite=None; Secure')
    const exchange = setup.upstream.seen[0]!
    expect(exchange.url).toBe('/?token=launch-token-mini')
    expect(exchange.headers.host).toBe(setup.host)
    expect(exchange.headers['x-th-node']).toBeUndefined()

    // 303 后浏览器按 Referrer-Policy: origin 跟随，Referer 只带 loopback origin（不含 grant）仍通过。
    const follow = await gwRequest(setup, 'GET', '/?embed=1', {
      referer: 'http://127.0.0.1:60350/',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'iframe',
    })
    expect(follow.status).toBe(200)
    // iframe 刷新（Referer 为目标自身/节点端口或父页）同样合法。
    const refresh = await gwRequest(setup, 'GET', '/?embed=1', {
      referer: `https://${setup.host}/`,
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'iframe',
    })
    expect(refresh.status).toBe(200)

    const replay = await gwRequest(setup, 'GET', `/?switch=${encodeURIComponent(grant.grant)}`)
    expect(replay.status).toBe(401)

    const secondGrant = await requestSwitch(setup.center.port, 'mini')
    const wrongNode = await call(setup.gatewayPort, 'GET', `/?switch=${encodeURIComponent(secondGrant.grant)}`, {
      host: `${PUBLIC_HOST}:${alphaListen + OFFSET}`,
      'x-th-node': 'alpha',
    })
    expect(wrongNode.status).toBe(401)
    expect(setup.upstream.seen).toHaveLength(3)
  })

  it('非 embed 换票保留 Strict；换票失败（无 cookie）回 502', async () => {
    const setup = await setupGateway((req, res) => {
      if (req.url?.startsWith('/?token=')) {
        res.writeHead(303, { 'set-cookie': ['dsh-auth-x=abc; Path=/; SameSite=Strict; HttpOnly'] })
        res.end()
        return
      }
      res.writeHead(200)
      res.end('ok')
    })
    const grant = await requestSwitch(setup.center.port, 'mini')
    const reply = await gwRequest(setup, 'GET', `/?switch=${encodeURIComponent(grant.grant)}`)
    expect(reply.status).toBe(303)
    expect(reply.headers.location).toBe('/')
    const cookies = setCookieLines(reply.headers)
    expect(cookies).toEqual(['thn.mini.dsh-auth-x=abc; Path=/; SameSite=Strict; HttpOnly; Secure'])

    const noCookie = await setupGateway((req, res) => {
      res.writeHead(200)
      res.end('no cookie')
    })
    const grant2 = await requestSwitch(noCookie.center.port, 'mini')
    const failed = await gwRequest(noCookie, 'GET', `/?switch=${encodeURIComponent(grant2.grant)}`)
    expect(failed.status).toBe(502)
  })
})

describe('端口网关：根路径透传与 Cookie 往返', () => {
  it('原样透传 method/path/query/压缩头/Location/body；请求只送本节点前缀，响应 Set-Cookie 前缀并规范化', async () => {
    const setup = await setupGateway((req, res) => {
      if (req.method === 'POST') {
        const chunks: Buffer[] = []
        req.on('data', (chunk: Buffer) => chunks.push(chunk))
        req.on('end', () => {
          res.writeHead(200, { 'content-type': 'text/plain' })
          res.end(Buffer.concat(chunks))
        })
        return
      }
      res.writeHead(201, {
        'content-type': 'text/html; charset=utf-8',
        'content-encoding': 'gzip',
        'cache-control': 'public, max-age=31536000, immutable',
        etag: '"e1"',
        location: '/next?x=1',
        'x-frame-options': 'DENY',
        'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
        'set-cookie': [
          'node_session=abc; Path=/; Domain=.example.com; HttpOnly; SameSite=Strict; Partitioned',
          '__Secure-bad=x; Path=/',
          'empty=; Path=/; Max-Age=0',
        ],
      })
      res.end('RAW<body>')
    })
    const headers = {
      cookie: [
        'thn.mini.dsh-auth-deadbeef=abc',
        'thn.mini.biz=keep%20me',
        'thn.other.dsh-auth-x=zzz',
        'dsh-auth-deadbeef--mini=old',
        'th_slot=marker',
        'plain=1',
      ].join('; '),
      authorization: 'Bearer browser-token',
      'x-custom': 'kept',
      'accept-encoding': 'gzip, br',
    }
    const reply = await gwRequest(setup, 'GET', '/some/path%20x?q=1&x=%2F', headers)
    expect(reply.status).toBe(201)
    expect(reply.body).toBe('RAW<body>')
    expect(reply.headers['content-encoding']).toBe('gzip')
    expect(reply.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    expect(reply.headers.etag).toBe('"e1"')
    expect(reply.headers.location).toBe('/next?x=1')
    expect(reply.headers['x-frame-options']).toBe('DENY')
    expect(reply.headers['content-security-policy']).toBe("default-src 'self'; frame-ancestors 'none'")
    expect(setCookieLines(reply.headers)).toEqual([
      'thn.mini.node_session=abc; Path=/; SameSite=Strict; HttpOnly; Secure',
      'thn.mini.empty=; Path=/; Max-Age=0; Secure',
    ])
    const seen = setup.upstream.seen.at(-1)!
    expect(seen.method).toBe('GET')
    expect(seen.url).toBe('/some/path%20x?q=1&x=%2F')
    expect(seen.headers.host).toBe(setup.host)
    expect(seen.headers['x-th-node']).toBeUndefined()
    expect(seen.headers.cookie).toBe('dsh-auth-deadbeef=abc; biz=keep%20me')
    expect(seen.headers.authorization).toBe('Bearer browser-token')
    expect(seen.headers['x-custom']).toBe('kept')
    expect(seen.headers['accept-encoding']).toBe('gzip, br')

    const post = await gwRequest(setup, 'POST', '/api/echo?x=1', {
      cookie: 'thn.mini.biz=keep',
      'content-type': 'text/plain',
    }, 'hello-body')
    expect(post.status).toBe(200)
    expect(post.body).toBe('hello-body')
    const seenPost = setup.upstream.seen.at(-1)!
    expect(seenPost.method).toBe('POST')
    expect(seenPost.url).toBe('/api/echo?x=1')
    expect(seenPost.headers.cookie).toBe('biz=keep')
  })

  it('没有本节点前缀的 cookie 不会送给节点（节点回 401 时原样返回）', async () => {
    const setup = await setupGateway((req, res) => {
      res.writeHead(req.headers.cookie === undefined ? 401 : 200, { 'content-type': 'text/plain' })
      res.end(req.headers.cookie === undefined ? 'unauthorized' : 'ok')
    })
    const reply = await gwRequest(setup, 'GET', '/', {
      cookie: 'thn.other.a=1; dsh-auth-old=2; plain=3',
    })
    expect(reply.status).toBe(401)
    expect(reply.body).toBe('unauthorized')
    expect(setup.upstream.seen.at(-1)!.headers.cookie).toBeUndefined()
  })
})

describe('端口网关：嵌入窄口', () => {
  const upstreamHandler: Handler = (_req, res) => {
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
      'set-cookie': ['dsh-auth-x=abc; Path=/; SameSite=Strict; HttpOnly'],
    })
    res.end('page')
  }

  it('合法 embed iframe 文档导航：归一 Sec-Fetch-Site、移除白名单 Origin，放宽 CSP/XFO，cookie SameSite=None', async () => {
    const setup = await setupGateway(upstreamHandler)
    const reply = await gwRequest(setup, 'GET', '/?embed=1', {
      origin: 'http://127.0.0.1:60350',
      referer: 'http://127.0.0.1:60350/app',
      'sec-fetch-site': 'cross-site',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'iframe',
    })
    expect(reply.status).toBe(200)
    const seen = setup.upstream.seen.at(-1)!
    expect(seen.headers['sec-fetch-site']).toBe('same-origin')
    expect(seen.headers['sec-fetch-mode']).toBe('navigate')
    expect(seen.headers['sec-fetch-dest']).toBe('iframe')
    expect(seen.headers.origin).toBeUndefined()
    expect(reply.headers['x-frame-options']).toBeUndefined()
    expect(reply.headers['content-security-policy']).toContain("frame-ancestors 'self' http://127.0.0.1:* https://parent.example")
    expect(setCookieLines(reply.headers)).toEqual([
      'thn.mini.dsh-auth-x=abc; Path=/; SameSite=None; HttpOnly; Secure',
    ])
  })

  it('port 模式嵌套：同 publicHost 任意端口父源（Referer/Origin）视为合法 embed 父源，CSP 允许 https://<publicHost>:*；外站仍拒绝', async () => {
    const setup = await setupGateway(upstreamHandler)
    const parent = `https://${PUBLIC_HOST}:29915`
    const nested = await gwRequest(setup, 'GET', '/?embed=1', {
      origin: parent,
      referer: `${parent}/h/mini/`,
      'sec-fetch-site': 'same-site',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'iframe',
    })
    expect(nested.status).toBe(200)
    const seen = setup.upstream.seen.at(-1)!
    expect(seen.headers['sec-fetch-site']).toBe('same-origin')
    expect(seen.headers.origin).toBeUndefined()
    expect(nested.headers['x-frame-options']).toBeUndefined()
    const csp = String(nested.headers['content-security-policy'])
    expect(csp).toContain("frame-ancestors 'self'")
    expect(csp).toContain(`https://${PUBLIC_HOST}:*`)
    expect(csp).toContain(`http://${PUBLIC_HOST}:*`)

    const before = setup.upstream.seen.length
    const evil = await gwRequest(setup, 'GET', '/?embed=1', {
      origin: 'https://evil.example',
      referer: 'https://evil.example/page',
      'sec-fetch-site': 'cross-site',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'iframe',
    })
    expect(evil.status).toBe(403)
    expect(evil.body).toBe('forbidden')
    expect(setup.upstream.seen).toHaveLength(before)
  })

  it('public Origin 保留；API fetch、表单 POST 与无 embed 请求不归一且不放宽响应头', async () => {
    const setup = await setupGateway(upstreamHandler)
    const publicOrigin = `https://${setup.host}`
    const nav = await gwRequest(setup, 'GET', '/?embed=1', {
      origin: publicOrigin,
      'sec-fetch-site': 'cross-site',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'document',
    })
    expect(nav.status).toBe(200)
    const seenNav = setup.upstream.seen.at(-1)!
    expect(seenNav.headers['sec-fetch-site']).toBe('same-origin')
    expect(seenNav.headers.origin).toBe(publicOrigin)
    expect(nav.headers['x-frame-options']).toBeUndefined()

    const forbidden: Array<{ method: string; path: string; headers: Record<string, string>; body?: string }> = [
      {
        method: 'GET',
        path: '/api/data?embed=1',
        headers: {
          origin: 'https://evil.example',
          referer: 'https://evil.example/x',
          'sec-fetch-site': 'cross-site',
          'sec-fetch-mode': 'cors',
          'sec-fetch-dest': 'empty',
        },
      },
      {
        method: 'POST',
        path: '/?embed=1',
        headers: {
          origin: 'https://evil.example',
          'sec-fetch-site': 'cross-site',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'document',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: 'a=1',
      },
      {
        method: 'GET',
        path: '/?embed=1',
        headers: {
          referer: 'https://evil.example/page',
          'sec-fetch-site': 'cross-site',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'iframe',
        },
      },
      {
        // referrerpolicy=no-referrer：Origin/Referer 都没有，必须拒绝。
        method: 'GET',
        path: '/?embed=1',
        headers: {
          'sec-fetch-site': 'cross-site',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'iframe',
        },
      },
      {
        // 合法 Origin 但 Referer 是外站：仍拒绝。
        method: 'GET',
        path: '/?embed=1',
        headers: {
          origin: 'http://127.0.0.1:60350',
          referer: 'https://evil.example/page',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'iframe',
        },
      },
      {
        method: 'GET',
        path: '/api/data',
        headers: { origin: 'https://evil.example', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' },
      },
      {
        // curl / 非浏览器：只带外站 Referer、无 Sec-Fetch，也必须 403。
        method: 'GET',
        path: '/?embed=1',
        headers: { referer: 'https://evil.example/page' },
      },
      {
        // curl / no-referrer iframe：Origin 与 Referer 都没有，也必须 403。
        method: 'GET',
        path: '/?embed=1',
        headers: {},
      },
      {
        // 非 embed GET：外站 Referer（旧节点 no-referrer img/GET CSRF）→ 403。
        method: 'GET',
        path: '/api/data',
        headers: { referer: 'https://evil.example/page' },
      },
      {
        // 非 embed POST：外站 Referer（无 Origin）→ 403。
        method: 'POST',
        path: '/api/data',
        headers: { referer: 'https://evil.example/page', 'content-type': 'application/json' },
        body: '{}',
      },
      {
        // Sec-Fetch-Site: cross-site 且既无合法 Origin 也无合法 Referer → 403。
        method: 'GET',
        path: '/',
        headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image' },
      },
      {
        method: 'GET',
        path: '/api/data',
        headers: { 'sec-fetch-site': 'cross-site' },
      },
    ]
    for (const scenario of forbidden) {
      const before = setup.upstream.seen.length
      const reply = await gwRequest(setup, scenario.method, scenario.path, scenario.headers, scenario.body)
      expect(reply.status, `${scenario.method} ${scenario.path}`).toBe(403)
      expect(setup.upstream.seen, `${scenario.method} ${scenario.path} must not reach upstream`).toHaveLength(before)
    }

    // 同源/合法父子请求仍通过，且非 embed 文档导航不放宽响应头。
    const allowed: Array<{ method: string; path: string; headers: Record<string, string>; body?: string; check?: (r: Awaited<ReturnType<typeof gwRequest>>) => void }> = [
      {
        method: 'GET',
        path: '/?embed=1',
        headers: {
          origin: `https://${setup.host}`,
          'sec-fetch-site': 'cross-site',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'iframe',
        },
      },
      {
        method: 'GET',
        path: '/api/data?embed=1',
        headers: {
          origin: `https://${setup.host}`,
          'sec-fetch-site': 'same-origin',
          'sec-fetch-mode': 'cors',
          'sec-fetch-dest': 'empty',
        },
        check: (reply) => {
          const seen = setup.upstream.seen.at(-1)!
          expect(seen.headers.origin).toBe(`https://${setup.host}`)
          expect(seen.headers['sec-fetch-mode']).toBe('cors')
          expect(reply.headers['x-frame-options']).toBe('DENY')
          expect(reply.headers['content-security-policy']).toBe("default-src 'self'; frame-ancestors 'none'")
        },
      },
      {
        method: 'POST',
        path: '/?embed=1',
        headers: {
          origin: `https://${setup.host}`,
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'document',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: 'a=1',
        check: (reply) => {
          expect(reply.headers['x-frame-options']).toBe('DENY')
          expect(reply.headers['content-security-policy']).toBe("default-src 'self'; frame-ancestors 'none'")
        },
      },
      {
        // 直接输入 URL：sec-fetch-site none，无 Origin/Referer → 放行。
        method: 'GET',
        path: '/',
        headers: {
          'sec-fetch-site': 'none',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'document',
        },
        check: (reply) => {
          expect(reply.headers['x-frame-options']).toBe('DENY')
          expect(reply.headers['content-security-policy']).toBe("default-src 'self'; frame-ancestors 'none'")
        },
      },
      {
        // cross-site 但 Referer 为合法父源（桌面 loopback）→ 放行。
        method: 'GET',
        path: '/',
        headers: {
          referer: 'http://127.0.0.1:60350/',
          'sec-fetch-site': 'cross-site',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'document',
        },
        check: (reply) => {
          expect(reply.headers['x-frame-options']).toBe('DENY')
        },
      },
    ]
    for (const scenario of allowed) {
      const reply = await gwRequest(setup, scenario.method, scenario.path, scenario.headers, scenario.body)
      expect(reply.status, `${scenario.method} ${scenario.path}`).toBe(200)
      scenario.check?.(reply)
    }
  })
})

describe('端口网关：WebSocket 升级', () => {
  it('升级握手保留异源 Origin/Sec-Fetch（含 embed=1 也不归一）、还原前缀 cookie、转换 Set-Cookie 并透传字节', async () => {
    const setup = await setupGateway((_req, res) => {
      res.writeHead(200)
      res.end('no upgrade')
    })
    const raw = await openRaw(setup.gatewayPort)
    closers.push(async () => { raw.socket.destroy() })
    raw.socket.write([
      'GET /api/remote.mux?embed=1 HTTP/1.1',
      `Host: ${setup.host}`,
      'X-Th-Node: mini',
      'Connection: Upgrade',
      'Upgrade: websocket',
      'Sec-WebSocket-Version: 13',
      'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
      'Cookie: thn.mini.dsh-auth-x=abc; thn.other.z=drop; th_slot=drop',
      'Origin: http://127.0.0.1:60350',
      'Sec-Fetch-Site: cross-site',
      'Sec-Fetch-Mode: navigate',
      'Sec-Fetch-Dest: iframe',
      'X-Custom: kept',
      '',
      '',
    ].join('\r\n'))
    await raw.waitFor('101 Switching Protocols')
    expect(raw.text()).toContain('set-cookie: thn.mini.dsh-auth-up=up; Path=/; SameSite=None; HttpOnly; Secure')
    expect(setup.upstream.upgrades).toHaveLength(1)
    const seen = setup.upstream.upgrades[0]!
    expect(seen.url).toBe('/api/remote.mux?embed=1')
    expect(seen.headers.host).toBe(setup.host)
    expect(seen.headers['x-th-node']).toBeUndefined()
    expect(seen.headers.cookie).toBe('dsh-auth-x=abc')
    expect(seen.headers.origin).toBe('http://127.0.0.1:60350')
    expect(seen.headers['sec-fetch-site']).toBe('cross-site')
    expect(seen.headers['sec-fetch-mode']).toBe('navigate')
    expect(seen.headers['sec-fetch-dest']).toBe('iframe')
    expect(seen.headers['x-custom']).toBe('kept')

    raw.socket.write('ping-frame')
    await raw.waitFor('ping-frame')
  })

  it('WS 升级遇到非 101 大响应：状态透传且响应体限幅（不超过 64KiB），不无限缓冲', async () => {
    const big = Buffer.alloc(5 * 1024 * 1024, 0x78)
    const setup = await setupGateway((_req, res) => {
      res.writeHead(200)
      res.end('ok')
    }, {
      upgradeResponse: { status: 403, statusText: 'Forbidden', body: big },
    })
    const raw = await openRaw(setup.gatewayPort)
    const closed = new Promise<void>(resolve => { raw.socket.once('close', () => resolve()) })
    closers.push(async () => { raw.socket.destroy() })
    raw.socket.write([
      'GET /api/remote.mux HTTP/1.1',
      `Host: ${setup.host}`,
      'X-Th-Node: mini',
      'Connection: Upgrade',
      'Upgrade: websocket',
      'Sec-WebSocket-Version: 13',
      'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
      '',
      '',
    ].join('\r\n'))
    await raw.waitFor('HTTP/1.1 403 Forbidden')
    await Promise.race([
      closed,
      new Promise((_, reject) => setTimeout(() => reject(new Error('socket did not close')), 3000)),
    ])
    expect(raw.text()).toContain('content-length: 65536')
    expect(raw.text().length).toBeLessThan(100_000)
  })

  it('WS 同源 Origin 放行；异源 Origin 网关直接 403，不触达上游', async () => {
    const setup = await setupGateway((_req, res) => {
      res.writeHead(200)
      res.end('no upgrade')
    })
    const same = await openRaw(setup.gatewayPort)
    closers.push(async () => { same.socket.destroy() })
    same.socket.write([
      'GET /api/remote.mux HTTP/1.1',
      `Host: ${setup.host}`,
      'X-Th-Node: mini',
      'Connection: Upgrade',
      'Upgrade: websocket',
      'Sec-WebSocket-Version: 13',
      'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
      `Origin: https://${setup.host}`,
      '',
      '',
    ].join('\r\n'))
    await same.waitFor('101 Switching Protocols')
    expect(setup.upstream.upgrades).toHaveLength(1)

    const before = setup.upstream.upgrades.length
    const evil = await openRaw(setup.gatewayPort)
    closers.push(async () => { evil.socket.destroy() })
    evil.socket.write([
      'GET /api/remote.mux HTTP/1.1',
      `Host: ${setup.host}`,
      'X-Th-Node: mini',
      'Connection: Upgrade',
      'Upgrade: websocket',
      'Sec-WebSocket-Version: 13',
      'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
      'Origin: https://evil.example',
      '',
      '',
    ].join('\r\n'))
    await evil.waitFor('HTTP/1.1 403 Forbidden')
    expect(setup.upstream.upgrades).toHaveLength(before)
  })
})

describe('端口网关：上游错误日志与幂等重试', () => {
  it('GET 遇 ECONNRESET 退避重试后成功，并记录 nodeId/method/path/error.code 日志', async () => {
    const logs: string[] = []
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => {
      logs.push(String(chunk))
      return true
    }) as typeof process.stderr.write)
    try {
      let attempts = 0
      const setup = await setupGateway((req, res) => {
        attempts += 1
        if (attempts <= 2) {
          req.socket.destroy()
          return
        }
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.end('recovered')
      })
      const reply = await gwRequest(setup, 'GET', '/flaky?x=1')
      expect(reply.status).toBe(200)
      expect(reply.body).toBe('recovered')
      expect(attempts).toBe(3)
      expect(setup.upstream.seen).toHaveLength(3)
      expect(logs.some(line => line.includes('gateway node mini: upstream error GET /flaky'))).toBe(true)
      expect(logs.some(line => /code=ECONNRESET/.test(line))).toBe(true)
      expect(logs.some(line => line.includes('attempt=1'))).toBe(true)
      expect(logs.some(line => line.includes('attempt=2'))).toBe(true)
      expect(logs.join('')).not.toContain('x=1')
      expect(logs.join('')).not.toContain('cookie')
    } finally {
      spy.mockRestore()
    }
  })

  it('GET 连续失败最多重试 2 次后回 502；POST 不重试', async () => {
    const setup = await setupGateway((req, res) => {
      if (req.method === 'POST') {
        res.writeHead(200)
        res.end('post-ok')
        return
      }
      req.socket.destroy()
    })
    const get = await gwRequest(setup, 'GET', '/down')
    expect(get.status).toBe(502)
    expect(get.body).toBe('这台主机没连上')
    expect(setup.upstream.seen).toHaveLength(3)

    let postAttempts = 0
    const postSetup = await setupGateway((req, res) => {
      postAttempts += 1
      if (postAttempts === 1) {
        req.socket.destroy()
        return
      }
      res.writeHead(200)
      res.end('ok')
    })
    const post = await gwRequest(postSetup, 'POST', '/api/mutate', { 'content-type': 'text/plain' }, 'x')
    expect(post.status).toBe(502)
    expect(postAttempts).toBe(1)
  })

  it('WS 升级上游连接失败时退避重试后成功', async () => {
    const setup = await setupGateway((_req, res) => {
      res.writeHead(200)
      res.end('ok')
    }, { upgradeFailures: 1 })
    const raw = await openRaw(setup.gatewayPort)
    closers.push(async () => { raw.socket.destroy() })
    raw.socket.write([
      'GET /api/remote.mux HTTP/1.1',
      `Host: ${setup.host}`,
      'X-Th-Node: mini',
      'Connection: Upgrade',
      'Upgrade: websocket',
      'Sec-WebSocket-Version: 13',
      'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
      `Origin: https://${setup.host}`,
      '',
      '',
    ].join('\r\n'))
    await raw.waitFor('101 Switching Protocols')
    expect(setup.upstream.upgrades).toHaveLength(2)
  })

  it('isReachable 拒绝时记录 online/tunnelUp 日志', async () => {
    const logs: string[] = []
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => {
      logs.push(String(chunk))
      return true
    }) as typeof process.stderr.write)
    try {
      const upstream = await startNode((_req, res) => { res.writeHead(200); res.end('ok') })
      closers.push(upstream.close)
      const center = await startCenter(upstream.port, undefined, {
        webMode: 'port',
        gatewayListen: '127.0.0.1:0',
        gatewayPortOffset: OFFSET,
        portBase: upstream.port > 1 ? upstream.port - 1 : 1,
        portSpan: 2,
      })
      closers.push(center.close)
      const listenPort = await registerNode(center.port, { nodeId: 'mini', heartbeat: false })
      const gatewayPort = center.gatewayPort!
      const reply = await call(gatewayPort, 'GET', '/offline', {
        host: `${PUBLIC_HOST}:${listenPort + OFFSET}`,
        'x-th-node': 'mini',
      })
      expect(reply.status).toBe(502)
      const joined = logs.join('')
      expect(joined).toContain('gateway node mini: rejected unreachable GET /offline')
      expect(joined).toContain('online=false')
      expect(joined).toContain('tunnelUp=false')
    } finally {
      spy.mockRestore()
    }
  })
})
