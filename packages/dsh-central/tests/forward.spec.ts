/**
 * §5.7 forwarding, end to end over real loopback sockets.
 *
 * A fake node DSH is a `node:http` server on an ephemeral port, the center hands
 * that exact port to the node (the port window is one wide), and every request the
 * upstream sees is recorded. This covers the three routing branches, cookie and
 * `Host` passthrough, the four rewrite kinds, the marker gate, and the one-shot
 * re-exchange of §5.8 rule 6.
 */

import { afterEach, describe, expect, it } from 'vitest'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { REWRITE_LIMIT_BYTES } from '../src/constants.ts'
import { FakeClock, TEST_EPOCH_MS } from './fake-clock.ts'
import {
  call,
  control,
  cookieHeaderFrom,
  PUBLIC_HOST,
  registerNode,
  requestSwitch,
  setCookieLines,
  startCenter,
  startUpstream,
  switchAndGetCookie,
  TOKEN,
  type Seen,
} from './live-support.ts'

type Handler = (req: IncomingMessage, res: ServerResponse, seen: Seen) => void

const closers: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const close of closers.reverse()) await close()
  closers.length = 0
})

/** One fake upstream plus the center that forwards to it. */
async function setup(
  handler: Handler,
  overrides: Parameters<typeof startCenter>[2] = {},
): Promise<{
  upstream: { port: number; seen: Seen[] }
  center: { port: number }
  clock: FakeClock
}> {
  const upstream = await startUpstream(handler)
  closers.push(upstream.close)
  const clock = new FakeClock(TEST_EPOCH_MS)
  const center = await startCenter(upstream.port, clock, overrides)
  closers.push(center.close)
  return { upstream, center, clock }
}

/** An exchange endpoint that hands back one node cookie, and a page endpoint. */
function exchangeAndPage(page: (res: ServerResponse) => void): Handler {
  return (req, res, seen) => {
    if (seen.url.startsWith('/?token=')) {
      res.writeHead(303, { location: '/', 'set-cookie': 'node_session=abc; Path=/; HttpOnly' })
      res.end()
      return
    }
    page(res)
  }
}

describe('转发三分支', () => {
  it('id 不在表里返回 404，且不碰上游', async () => {
    const { upstream, center } = await setup(exchangeAndPage(res => res.end('x')))
    await registerNode(center.port)
    const reply = await call(center.port, 'GET', '/h/ghost/')
    expect(reply.status).toBe(404)
    expect(upstream.seen).toHaveLength(0)
  })

  it('离线或隧道不通返回 502，正文不写内网端口', async () => {
    const { upstream, center } = await setup(exchangeAndPage(res => res.end('x')))
    const listenPort = await registerNode(center.port, { heartbeat: false })
    const reply = await call(center.port, 'GET', '/h/mini/')
    expect(reply.status).toBe(502)
    expect(reply.body).toBe('这台主机没连上')
    expect(reply.body).not.toContain(String(listenPort))
    expect(upstream.seen).toHaveLength(0)
  })

  it('路径里有 .. 返回 400', async () => {
    const { upstream, center } = await setup(exchangeAndPage(res => res.end('x')))
    await registerNode(center.port)
    const reply = await call(center.port, 'GET', '/h/mini/../secret')
    expect(reply.status).toBe(400)
    expect(upstream.seen).toHaveLength(0)
  })
})

describe('HTTP 转发与改写', () => {
  it('HTML 前缀改写、查询串、Host 与 Cookie 原样到上游', async () => {
    const { upstream, center } = await setup(exchangeAndPage(res => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end('<html><head><title>min</title></head><body><img src="/assets/logo.png"><a href="/api/x">x</a></body></html>')
    }))
    await registerNode(center.port)
    const { cookie } = await switchAndGetCookie(center.port, 'mini')

    const reply = await call(center.port, 'GET', '/h/mini/page?q=1&x=2', {
      host: 'center.example.com:9443',
      cookie,
      'x-custom': 'kept',
    })
    expect(reply.status).toBe(200)
    expect(reply.body).toContain('<base href="/h/mini/">')
    expect(reply.body).toContain('src="/h/mini/assets/logo.png"')
    expect(reply.body).toContain('href="/h/mini/api/x"')
    expect(reply.headers['content-length']).toBe(String(Buffer.byteLength(reply.body)))

    const page = upstream.seen.at(-1)!
    expect(page.url).toBe('/page?q=1&x=2')
    expect(page.headers.host).toBe('center.example.com:9443')
    expect(page.headers.cookie).toBe(cookie)
    expect(page.headers['x-custom']).toBe('kept')
    expect(page.headers['accept-encoding']).toBe('identity')
  })

  it('合法 embed iframe 文档导航：只把 Sec-Fetch-Site 改写 same-origin，Origin 缺失时不补，其余头保留', async () => {
    const { upstream, center } = await setup(exchangeAndPage(res => res.end('ok')), {
      embedFrameAncestors: ['http://127.0.0.1:*'],
    })
    await registerNode(center.port)
    const { cookie } = await switchAndGetCookie(center.port, 'mini')

    const reply = await call(center.port, 'GET', '/h/mini/?embed=1', {
      host: PUBLIC_HOST,
      cookie,
      authorization: 'Bearer browser-token',
      'x-custom': 'kept',
      referer: 'http://127.0.0.1:60350/',
      'sec-fetch-site': 'cross-site',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'iframe',
      'sec-fetch-user': '?1',
    })
    expect(reply.status).toBe(200)
    const seen = upstream.seen[upstream.seen.length - 1]!
    expect(seen.headers['sec-fetch-site']).toBe('same-origin')
    expect(seen.headers['sec-fetch-mode']).toBe('navigate')
    expect(seen.headers['sec-fetch-dest']).toBe('iframe')
    expect(seen.headers['sec-fetch-user']).toBe('?1')
    expect(seen.headers.origin).toBeUndefined()
    expect(seen.headers.authorization).toBe('Bearer browser-token')
    expect(seen.headers['x-custom']).toBe('kept')
    expect(seen.headers.cookie).toContain('node_session=abc')
    expect(seen.headers.host).toBe(PUBLIC_HOST)
  })

  it('303 后的第二次 GET 与 HEAD/document 同样算 embed 导航；public Origin 保留', async () => {
    const { upstream, center } = await setup(exchangeAndPage(res => res.end('ok')), {
      embedFrameAncestors: ['https://desktop.example'],
    })
    await registerNode(center.port)
    const { cookie } = await switchAndGetCookie(center.port, 'mini')

    const redirectFollow = await call(center.port, 'GET', '/h/mini/?embed=1', {
      host: PUBLIC_HOST,
      cookie,
      referer: 'https://desktop.example/app',
      origin: `https://${PUBLIC_HOST}`,
      'sec-fetch-site': 'cross-site',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'document',
    })
    expect(redirectFollow.status).toBe(200)
    const seenGet = upstream.seen[upstream.seen.length - 1]!
    expect(seenGet.headers['sec-fetch-site']).toBe('same-origin')
    expect(seenGet.headers.origin).toBe(`https://${PUBLIC_HOST}`)
    expect(seenGet.headers['sec-fetch-dest']).toBe('document')

    const head = await call(center.port, 'HEAD', '/h/mini/?embed=1', {
      host: PUBLIC_HOST,
      cookie,
      'sec-fetch-site': 'cross-site',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'iframe',
    })
    expect(head.status).toBe(200)
    const seenHead = upstream.seen[upstream.seen.length - 1]!
    expect(seenHead.headers['sec-fetch-site']).toBe('same-origin')
  })

  it('非合法 embed 导航保留原始 Sec-Fetch/Origin（API GET/POST、非导航、表单 POST、异源 Origin、非白名单 Referer、无 embed、WS 之外）', async () => {
    const { upstream, center } = await setup(exchangeAndPage(res => res.end('ok')), {
      embedFrameAncestors: ['http://127.0.0.1:*'],
    })
    await registerNode(center.port)
    const { cookie } = await switchAndGetCookie(center.port, 'mini')
    const attacker = 'https://evil.example'
    const cases: Array<{
      method: string
      path: string
      headers: Record<string, string>
      body?: string
    }> = [
      {
        method: 'GET',
        path: '/h/mini/api/session',
        headers: { origin: attacker, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' },
      },
      {
        method: 'POST',
        path: '/h/mini/api/session?embed=1',
        headers: { origin: attacker, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' },
        body: '{}',
      },
      {
        method: 'POST',
        path: '/h/mini/?embed=1',
        headers: { origin: attacker, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
        body: 'x=1',
      },
      {
        method: 'GET',
        path: '/h/mini/?embed=1',
        headers: { origin: attacker, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe' },
      },
      {
        method: 'GET',
        path: '/h/mini/?embed=1',
        headers: {
          referer: 'https://evil.example/page',
          'sec-fetch-site': 'cross-site',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'iframe',
        },
      },
      {
        method: 'GET',
        path: '/h/mini/',
        headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
      },
      {
        method: 'GET',
        path: '/h/mini/api/session?embed=1',
        headers: { origin: attacker, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' },
      },
    ]
    for (const scenario of cases) {
      const reply = await call(center.port, scenario.method, scenario.path, {
        host: PUBLIC_HOST,
        cookie,
        ...scenario.headers,
      }, scenario.body)
      expect(reply.status).toBe(200)
      const seen = upstream.seen[upstream.seen.length - 1]!
      for (const [name, value] of Object.entries(scenario.headers)) {
        expect(seen.headers[name], `${scenario.method} ${scenario.path} header ${name}`).toBe(value)
      }
      expect(seen.headers.cookie).toContain('node_session=abc')
    }
  })

  it('CSS 与 JS 前缀改写', async () => {
    const { center } = await setup((req, res, seen) => {
      if (seen.url.startsWith('/?token=')) {
        res.writeHead(303, { 'set-cookie': 'node_session=abc; Path=/' })
        res.end()
        return
      }
      if (seen.url === '/style.css') {
        res.writeHead(200, { 'content-type': 'text/css' })
        res.end('a{background:url(/img/a.png)}')
        return
      }
      res.writeHead(200, { 'content-type': 'application/javascript' })
      res.end('import("/assets/app.js")')
    })
    await registerNode(center.port)
    const { cookie } = await switchAndGetCookie(center.port, 'mini')

    const css = await call(center.port, 'GET', '/h/mini/style.css', { cookie })
    expect(css.body).toContain('url(/h/mini/img/a.png)')
    const js = await call(center.port, 'GET', '/h/mini/app.js', { cookie })
    expect(js.body).toContain('/h/mini/assets/app.js')
  })

  it('Location 指回节点或中心时改成 /h/<id> 前缀', async () => {
    const { center } = await setup(exchangeAndPage(res => {
      res.writeHead(302, { location: 'https://center.example.com/login?next=x' })
      res.end()
    }))
    await registerNode(center.port)
    const { cookie } = await switchAndGetCookie(center.port, 'mini')
    const reply = await call(center.port, 'GET', '/h/mini/go', { cookie })
    expect(reply.status).toBe(302)
    expect(reply.headers.location).toBe('/h/mini/login?next=x')
  })

  it('超过 32 MiB 的正文不改写，原样转发', async () => {
    const big = Buffer.concat([Buffer.from('<img src="/x">'), Buffer.alloc(REWRITE_LIMIT_BYTES, 0x61)])
    const { center } = await setup(exchangeAndPage(res => {
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(big)
    }))
    await registerNode(center.port)
    const { cookie } = await switchAndGetCookie(center.port, 'mini')
    const reply = await call(center.port, 'GET', '/h/mini/big', { cookie })
    expect(reply.status).toBe(200)
    expect(reply.body).toContain('<img src="/x">')
    expect(reply.body).not.toContain('/h/mini/x')
    expect(Buffer.byteLength(reply.body)).toBe(big.length)
  }, 30_000)
})

describe('标记 cookie 与换票', () => {
  it('没有标记返回 401，不自动换票也不碰上游', async () => {
    const { upstream, center } = await setup(exchangeAndPage(res => res.end('x')))
    await registerNode(center.port)
    const reply = await call(center.port, 'GET', '/h/mini/', { cookie: 'node_session=abc' })
    expect(reply.status).toBe(401)
    expect(reply.body).toContain('切换')
    expect(upstream.seen).toHaveLength(0)
  })

  it('切换凭据一次性、60 秒过期；换票后 Set-Cookie 与标记一起下发，地址里不留令牌', async () => {
    const { upstream, center, clock } = await setup(exchangeAndPage(res => res.end('<html><head></head><body>ok</body></html>')))
    await registerNode(center.port)

    const granted = await requestSwitch(center.port, 'mini')
    const first = await call(center.port, 'GET', `/h/mini/?switch=${encodeURIComponent(granted.grant)}`, { host: PUBLIC_HOST })
    expect(first.status).toBe(303)
    expect(first.headers.location).toBe('/h/mini/')

    const lines = setCookieLines(first)
    const marker = lines.find(line => line.startsWith('th_slot='))
    expect(marker).toBeDefined()
    expect(marker).toContain('Path=/h/mini/')
    expect(marker).toContain('HttpOnly')
    expect(marker).toContain('SameSite=Strict')
    expect(marker).toContain('Secure')
    expect(lines.some(line => line.startsWith('node_session=abc'))).toBe(true)

    // The exchange asked the node with Host: publicHost and the launch token in
    // the query; neither that token nor the grant appears in the browser's answer.
    const exchange = upstream.seen.find(seen => seen.url.startsWith('/?token='))!
    expect(exchange.url).toBe('/?token=launch-token-mini')
    expect(exchange.headers.host).toBe(PUBLIC_HOST)
    expect(first.headers.location).not.toContain('switch')
    expect(first.body).not.toContain('launch-token-mini')
    expect(marker).not.toContain(granted.grant)

    const reuse = await call(center.port, 'GET', `/h/mini/?switch=${encodeURIComponent(granted.grant)}`)
    expect(reuse.status).toBe(401)

    const late = await requestSwitch(center.port, 'mini')
    clock.advance(60_001)
    const expired = await call(center.port, 'GET', `/h/mini/?switch=${encodeURIComponent(late.grant)}`)
    expect(expired.status).toBe(401)
  })

  it('标记有效时上游 401 只重换一次并重放一次；第二次 401 不再重换', async () => {
    const { upstream, center } = await setup((req, res, seen) => {
      if (seen.url.startsWith('/?token=')) {
        res.writeHead(303, { 'set-cookie': 'node_session=fresh; Path=/; HttpOnly' })
        res.end()
        return
      }
      res.writeHead(401, { 'content-type': 'text/plain' })
      res.end('expired')
    })
    await registerNode(center.port)
    const first = await switchAndGetCookie(center.port, 'mini')
    expect(upstream.seen.filter(seen => seen.url.startsWith('/?token='))).toHaveLength(1)
    expect(upstream.seen.filter(seen => !seen.url.startsWith('/?token='))).toHaveLength(0)

    const reply = await call(center.port, 'GET', '/h/mini/', { cookie: first.cookie })
    expect(reply.status).toBe(401)
    // One original request, one replay. One extra exchange, and no third attempt.
    expect(upstream.seen.filter(seen => seen.url.startsWith('/?token='))).toHaveLength(2)
    const pages = upstream.seen.filter(seen => !seen.url.startsWith('/?token='))
    expect(pages).toHaveLength(2)
    expect(pages[0]!.headers.cookie).toBe(first.cookie)
    expect(pages[1]!.headers.cookie).toContain('node_session=fresh')

    const refreshed = cookieHeaderFrom(reply)
    expect(refreshed).toContain('th_slot=')
    expect(refreshed).toContain('node_session=fresh')

    const again = await call(center.port, 'GET', '/h/mini/', { cookie: refreshed })
    expect(again.status).toBe(401)
    expect(upstream.seen.filter(seen => seen.url.startsWith('/?token='))).toHaveLength(3)
    expect(upstream.seen.filter(seen => !seen.url.startsWith('/?token='))).toHaveLength(4)
  })
})

describe('切换接口', () => {
  it('缺令牌 401、body 非法 400、目标未登记 404', async () => {
    const { center } = await setup(exchangeAndPage(res => res.end('x')))
    await registerNode(center.port)
    const noToken = await call(center.port, 'POST', '/central/v1/switch', { 'content-type': 'application/json' }, JSON.stringify({ fromNodeId: 'a', toNodeId: 'mini' }))
    expect(noToken.status).toBe(401)
    const bad = await control(center.port, '/central/v1/switch', { fromNodeId: 'BAD', toNodeId: 'mini' })
    expect(bad.status).toBe(400)
    const gone = await control(center.port, '/central/v1/switch', { fromNodeId: 'node-a', toNodeId: 'ghost' })
    expect(gone.status).toBe(404)
    const wrongVerb = await call(center.port, 'GET', '/central/v1/switch', { authorization: `Bearer ${TOKEN}` })
    expect(wrongVerb.status).toBe(405)
  })

  it('切换应答里没有启动令牌或标记签名材料', async () => {
    const { center } = await setup(exchangeAndPage(res => res.end('x')))
    await registerNode(center.port)
    const reply = await control(center.port, '/central/v1/switch', { fromNodeId: 'node-a', toNodeId: 'mini' })
    expect(reply.status).toBe(200)
    expect(reply.body).not.toContain('launch-token-mini')
    const body = JSON.parse(reply.body) as { grant: string; toNodeId: string; expiresAt: number }
    expect(body.toNodeId).toBe('mini')
    expect(body.grant.length).toBeGreaterThanOrEqual(43)
    expect(body.expiresAt).toBe(TEST_EPOCH_MS + 60_000)
  })
})
