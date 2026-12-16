/**
 * §5.7 WebSocket forwarding over a real socket pair.
 *
 * The node's real upgrade path is `/api/remote.mux`. The fake upstream accepts the
 * upgrade, records what it saw, and echoes bytes back. The test drives the center
 * with a raw `net` socket, so it sees the 101 handshake and the echoed payload the
 * way a browser's WebSocket client would.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import { connect, type Socket } from 'node:net'
import { switchAndGetCookie, registerNode, startCenter } from './live-support.ts'

type UpgradeSeen = { url: string; headers: IncomingHttpHeaders }

const closers: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const close of closers.reverse()) await close()
  closers.length = 0
})

/** A fake node: a cookie exchange on `/`, an upgrade handler on everything else. */
const AUTH_NAME = 'dsh-auth-1KhMFoqPnRzZtgKLXXWBLOl2iHMhR0wNVcFms8ptl0g'

async function startUpstream(authName = 'node_session', rejectOnce = false): Promise<{ port: number; upgrades: UpgradeSeen[] }> {
  const upgrades: UpgradeSeen[] = []
  const server = createServer((req, res) => {
    if ((req.url ?? '').startsWith('/?token=')) {
      res.writeHead(303, { 'set-cookie': `${authName}=abc; Path=/` })
      res.end()
      return
    }
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('plain')
  })
  server.on('upgrade', (req, socket) => {
    upgrades.push({ url: req.url ?? '', headers: req.headers })
    if (rejectOnce && upgrades.length === 1) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
      return
    }
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n'
      + 'connection: Upgrade\r\n'
      + 'upgrade: websocket\r\n'
      + 'x-upstream: yes\r\n\r\n',
    )
    socket.on('data', chunk => socket.write(chunk))
    // Upgraded sockets are half-open by default: a FIN from the client shows up as
    // `end` and the server side stays writable. End it so `server.close()` finishes.
    socket.on('end', () => socket.destroy())
  })
  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (typeof address !== 'object' || address === null) reject(new Error('no address'))
      else resolve(address.port)
    })
  })
  closers.push(() => new Promise(resolve => server.close(() => resolve())))
  return { port, upgrades }
}

/** A raw client socket plus a tiny text buffer with `waitFor`. */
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

function upgradeRequest(path: string, cookie?: string, extraHeaders: readonly string[] = []): string {
  return [
    `GET ${path} HTTP/1.1`,
    'Host: center.example.com',
    'Connection: Upgrade',
    'Upgrade: websocket',
    'Sec-WebSocket-Version: 13',
    'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
    ...(cookie === undefined ? [] : [`Cookie: ${cookie}`]),
    ...extraHeaders,
    '',
    '',
  ].join('\r\n')
}

describe('WebSocket 升级', () => {
  it.each([false, true])('isolates upgrade cookies, including a 401 replay: %s', async rejectOnce => {
    const upstream = await startUpstream(AUTH_NAME, rejectOnce)
    const center = await startCenter(upstream.port, undefined, { cookieIsolation: true })
    closers.push(center.close)
    await registerNode(center.port)
    const { cookie } = await switchAndGetCookie(center.port, 'mini')
    expect(cookie).toContain(`${AUTH_NAME}--mini=abc`)
    const raw = await openRaw(center.port)
    closers.push(async () => { raw.socket.destroy() })
    raw.socket.write(upgradeRequest('/h/mini/api/remote.mux',
      cookie.replace('=abc', '=stale') + `; ${AUTH_NAME}--other=foreign; ${AUTH_NAME}=legacy`))
    await raw.waitFor('101 Switching Protocols')
    expect(upstream.upgrades).toHaveLength(rejectOnce ? 2 : 1)
    expect(upstream.upgrades[0]!.headers.cookie).toContain(`${AUTH_NAME}=stale`)
    for (const seen of upstream.upgrades) {
      expect(seen.headers.cookie).not.toMatch(/--mini|--other|foreign|legacy/)
    }
    if (rejectOnce) {
      expect(upstream.upgrades[1]!.headers.cookie).toContain(`${AUTH_NAME}=abc`)
      expect(raw.text()).toContain(`set-cookie: ${AUTH_NAME}--mini=abc; Path=/`)
      expect(raw.text()).not.toContain(`set-cookie: ${AUTH_NAME}=`)
    }
  })

  it('WebSocket 升级不是文档导航：保留异源 Origin 与 Sec-Fetch，不全局剥离', async () => {
    const upstream = await startUpstream(AUTH_NAME)
    const center = await startCenter(upstream.port, undefined, { cookieIsolation: true })
    closers.push(center.close)
    await registerNode(center.port)
    const { cookie } = await switchAndGetCookie(center.port, 'mini')
    const raw = await openRaw(center.port)
    closers.push(async () => { raw.socket.destroy() })
    raw.socket.write(upgradeRequest('/h/mini/api/remote.mux', cookie, [
      'Origin: http://127.0.0.1:60350',
      'Sec-Fetch-Site: cross-site',
      'Sec-Fetch-Mode: websocket',
      'Sec-Fetch-Dest: websocket',
      'Sec-Fetch-User: ?1',
      'X-Custom: kept',
    ]))
    await raw.waitFor('101 Switching Protocols')
    const seen = upstream.upgrades[0]!
    expect(seen.headers.origin).toBe('http://127.0.0.1:60350')
    expect(seen.headers['sec-fetch-site']).toBe('cross-site')
    expect(seen.headers['sec-fetch-mode']).toBe('websocket')
    expect(seen.headers['sec-fetch-dest']).toBe('websocket')
    expect(seen.headers['sec-fetch-user']).toBe('?1')
    expect(seen.headers['x-custom']).toBe('kept')
    expect(seen.headers.cookie).toContain(`${AUTH_NAME}=abc`)
    expect(seen.headers.host).toBe('center.example.com')
  })

  it('升级请求命中 embed=1 + 白名单时补宽 frame-ancestors，未命中保持严格策略', async () => {
    const upstream = await startUpstream()
    const center = await startCenter(upstream.port, undefined, { embedFrameAncestors: ['http://127.0.0.1:*'] })
    closers.push(center.close)
    await registerNode(center.port)
    const { cookie } = await switchAndGetCookie(center.port, 'mini', { embed: true })

    const embedded = await openRaw(center.port)
    closers.push(() => new Promise<void>(resolve => { embedded.socket.destroy(); resolve() }))
    embedded.socket.write(upgradeRequest('/h/mini/api/remote.mux?embed=1', cookie))
    await embedded.waitFor('101 Switching Protocols')
    expect(embedded.text()).toContain("content-security-policy: frame-ancestors 'self' http://127.0.0.1:*")

    const strict = await openRaw(center.port)
    closers.push(() => new Promise<void>(resolve => { strict.socket.destroy(); resolve() }))
    strict.socket.write(upgradeRequest('/h/mini/api/remote.mux', cookie))
    await strict.waitFor('101 Switching Protocols')
    expect(strict.text().toLowerCase()).not.toContain('content-security-policy:')
  })

  it('升级请求转到节点真实路径 /api/remote.mux，Cookie 与查询串原样，字节双向通', async () => {
    const upstream = await startUpstream()
    const center = await startCenter(upstream.port)
    closers.push(center.close)
    await registerNode(center.port)
    const { cookie } = await switchAndGetCookie(center.port, 'mini')
    expect(cookie).toContain('th_slot=')

    const raw = await openRaw(center.port)
    closers.push(() => new Promise<void>(resolve => { raw.socket.destroy(); resolve() }))
    raw.socket.write(upgradeRequest('/h/mini/api/remote.mux?since=1', cookie))
    await raw.waitFor('101 Switching Protocols')
    expect(raw.text()).toContain('x-upstream: yes')

    expect(upstream.upgrades).toHaveLength(1)
    expect(upstream.upgrades[0]!.url).toBe('/api/remote.mux?since=1')
    expect(upstream.upgrades[0]!.headers.host).toBe('center.example.com')
    expect(upstream.upgrades[0]!.headers.cookie).toBe(cookie)

    raw.socket.write('ping')
    await raw.waitFor('ping')
    expect(raw.text()).toContain('ping')
  })

  it('没有标记的升级请求返回 401，不转给上游', async () => {
    const upstream = await startUpstream()
    const center = await startCenter(upstream.port)
    closers.push(center.close)
    await registerNode(center.port)

    const raw = await openRaw(center.port)
    closers.push(() => new Promise<void>(resolve => { raw.socket.destroy(); resolve() }))
    raw.socket.write(upgradeRequest('/h/mini/api/remote.mux', 'node_session=abc'))
    await raw.waitFor('401 Unauthorized')
    expect(upstream.upgrades).toHaveLength(0)
  })

  it('升级请求也遵守 404 与 502 两条分支', async () => {
    const upstream = await startUpstream()
    const center = await startCenter(upstream.port)
    closers.push(center.close)
    await registerNode(center.port, { heartbeat: false })

    const missing = await openRaw(center.port)
    missing.socket.write(upgradeRequest('/h/ghost/api/remote.mux'))
    await missing.waitFor('404 Not Found')
    missing.socket.destroy()

    const offline = await openRaw(center.port)
    offline.socket.write(upgradeRequest('/h/mini/api/remote.mux'))
    await offline.waitFor('502 Bad Gateway')
    offline.socket.destroy()
    expect(upstream.upgrades).toHaveLength(0)
  })
})
