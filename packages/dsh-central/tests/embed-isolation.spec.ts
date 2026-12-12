import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import type { CentralConfig } from '../src/config.ts'
import { isolateSetCookie, nodeResponseHeaders, upstreamCookie } from '../src/forward-policy.ts'
import { call, cookieHeaderFrom, registerNode, setCookieLines, startCenter, startUpstream, switchAndGetCookie } from './live-support.ts'

// Captured from real DSH BrowserAuth over loopback HTTP, Host: center.example.com.
const NAME = 'dsh-auth-1KhMFoqPnRzZtgKLXXWBLOl2iHMhR0wNVcFms8ptl0g'
const ATTRS = '; Path=/; HttpOnly; SameSite=Strict; Secure; Expires=Wed, 01 Jan 2031 00:00:00 GMT'
const CSP = "default-src 'self'; frame-ancestors 'none'; script-src 'self'; img-src data:"
const closers: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of closers.reverse()) await close(); closers.length = 0 })

async function setup(config: Partial<CentralConfig> = {}, csp: string | undefined = CSP, nodeId = 'mini') {
  const upstream = await startUpstream((_req, res, seen) => {
    if (seen.url.startsWith('/?token=')) {
      res.writeHead(303, { 'set-cookie': `${NAME}=fresh${ATTRS}` })
    } else {
      res.writeHead(seen.url === '/expired' && !seen.headers.cookie?.includes(`${NAME}=fresh`) ? 401 : 200, {
        'content-type': seen.url === '/page' ? 'text/html' : 'text/plain',
        ...(csp === '' ? {} : { 'content-security-policy': csp ?? CSP }),
        'x-frame-options': 'DENY',
        'set-cookie': [`${NAME}=page${ATTRS}`, 'ordinary=unchanged; Path=/'],
      })
    }
    res.end('<html><head></head><body>ok</body></html>')
  })
  closers.push(upstream.close)
  const center = await startCenter(upstream.port, undefined, config)
  closers.push(center.close)
  await registerNode(center.port, { nodeId })
  const switched = await switchAndGetCookie(center.port, nodeId)
  return { upstream, center, ...switched }
}

describe('opt-in forwarding policies', () => {
  it.each(['/page', '/stream'])('removes frame-ancestors and XFO, retains other directives (%s)', async path => {
    const { center, cookie } = await setup({ allowEmbedding: true })
    const reply = await call(center.port, 'GET', `/h/mini${path}`, { cookie })
    expect(reply.headers['content-security-policy']).toBe("default-src 'self'; script-src 'self'; img-src data:")
    expect(reply.headers['x-frame-options']).toBeUndefined()
  })

  it('does not add CSP when absent', async () => {
    const { center, cookie } = await setup({ allowEmbedding: true }, '')
    const reply = await call(center.port, 'GET', '/h/mini/', { cookie })
    expect(reply.headers['content-security-policy']).toBeUndefined()
    expect(reply.headers['x-frame-options']).toBeUndefined()
  })

  it('disabled flags preserve upstream headers and cookies', async () => {
    const { center, upstream, cookie } = await setup()
    const reply = await call(center.port, 'GET', '/h/mini/', { cookie })
    expect(reply.headers['content-security-policy']).toBe(CSP)
    expect(reply.headers['x-frame-options']).toBe('DENY')
    expect(setCookieLines(reply)).toEqual([`${NAME}=page${ATTRS}`, 'ordinary=unchanged; Path=/'])
    expect(upstream.seen.at(-1)!.headers.cookie).toBe(cookie)
  })

  it.each([false, true])('enables cross-site cookies on switch and 401 replay (isolation=%s)', async cookieIsolation => {
    const { center, cookie, reply: switched } = await setup({ allowEmbedding: true, cookieIsolation })
    const login = cookieIsolation ? `${NAME}--mini` : NAME
    const attrs = ATTRS.replace('SameSite=Strict', 'SameSite=None')
    const marker = expect.stringMatching(/^th_slot=[^;]+; Path=\/h\/mini\/; Max-Age=\d+; HttpOnly; SameSite=None; Secure$/)
    expect(setCookieLines(switched)).toEqual([`${login}=fresh${attrs}`, marker])
    const reply = await call(center.port, 'GET', '/h/mini/expired', { cookie: cookie.replace('=fresh', '=stale') })
    expect(reply.status).toBe(200)
    expect(setCookieLines(reply)).toEqual([
      `${login}=page${attrs}`, 'ordinary=unchanged; Path=/; SameSite=None; Secure',
      `${login}=fresh${attrs}`, marker,
    ])
  })

  it('renames switch and regular Set-Cookie, then restores request Cookie without changing attributes', async () => {
    const { center, upstream, cookie, reply: switched } = await setup({ cookieIsolation: true })
    expect(setCookieLines(switched)[0]).toBe(`${NAME}--mini=fresh${ATTRS}`)
    const marker = setCookieLines(switched)[1]!
    expect(marker).toContain('th_slot=')
    expect(marker).toContain('Path=/h/mini/;')
    expect(marker).toContain('HttpOnly; SameSite=Strict; Secure')
    const reply = await call(center.port, 'GET', '/h/mini/', { cookie: `${cookie}; other=a=b` })
    expect(upstream.seen.at(-1)!.headers.cookie).toBe(`${cookie.replace(`${NAME}--mini`, NAME)}; other=a=b`)
    expect(setCookieLines(reply)).toEqual([`${NAME}--mini=page${ATTRS}`, 'ordinary=unchanged; Path=/'])
    // Cookie isolation does not implicitly opt into embedding.
    expect(reply.headers['x-frame-options']).toBe('DENY')
  })

  it('401 replay uses fresh original name, returns isolated name, and never forwards another node login', async () => {
    const { center, upstream, cookie } = await setup({ cookieIsolation: true })
    const stale = cookie.replace('=fresh', '=stale') + `; ${NAME}--other=foreign; ${NAME}=legacy`
    const reply = await call(center.port, 'GET', '/h/mini/expired', { cookie: stale })
    expect(reply.status).toBe(200)
    const pages = upstream.seen.filter(entry => entry.url === '/expired')
    expect(pages).toHaveLength(2)
    expect(pages[0]!.headers.cookie).toContain(`${NAME}=stale`)
    expect(pages[1]!.headers.cookie).toContain(`${NAME}=fresh`)
    for (const page of pages) {
      expect(page.headers.cookie).not.toMatch(/--mini|--other|foreign|legacy/)
      expect(page.headers.cookie!.split(NAME)).toHaveLength(2)
    }
    expect(cookieHeaderFrom(reply)).toContain(`${NAME}--mini=fresh`)
    expect(setCookieLines(reply).some(line => line.startsWith(`${NAME}=`))).toBe(false)
  })

  it('two nodes with the same authority hash receive only their own login', async () => {
    const a = await setup({ cookieIsolation: true }, CSP, 'node-a')
    const b = await setup({ cookieIsolation: true }, CSP, 'node-b')
    // A real browser sends both Path=/ auth cookies, but only the selected path marker.
    const logins = `${NAME}--node-a=alice; ${NAME}--node-b=bob; theme=dark`
    for (const [node, context, value] of [['node-a', a, 'alice'], ['node-b', b, 'bob']] as const) {
      const marker = context.cookie.split(';')[0]!
      const reply = await call(context.center.port, 'GET', `/h/${node}/`, { cookie: `${marker}; ${logins}` })
      expect(setCookieLines(reply).filter(line => line.startsWith(NAME))).toEqual([`${NAME}--${node}=page${ATTRS}`])
      expect(context.upstream.seen.at(-1)!.headers.cookie).toBe(`${marker}; ${NAME}=${value}; theme=dark`)
    }
  })

  it('does not change central control or other site responses', async () => {
    const off = await setup()
    const on = await setup({ allowEmbedding: true, cookieIsolation: true })
    for (const path of ['/central/', '/central/v1/status', '/central/v1/unknown', '/missing', '/']) {
      const a = await call(off.center.port, 'GET', path)
      const b = await call(on.center.port, 'GET', path)
      expect(b.status).toBe(a.status)
      for (const key of ['content-security-policy', 'x-frame-options', 'set-cookie', 'content-type']) {
        expect(b.headers[key]).toEqual(a.headers[key])
      }
    }
  })
})

describe('policy edge cases', () => {
  it.each([
    ['sid=a=b; SameSite=Strict; HttpOnly', 'sid=a=b; SameSite=None; HttpOnly; Secure'],
    ['sid=; Max-Age=0; sAmEsItE = Lax; secure', 'sid=; Max-Age=0; SameSite=None; secure'],
    ['lang=en; SameSite=None', 'lang=en; SameSite=None; Secure'],
    ['Secure=SameSite=Strict; Path=/secure', 'Secure=SameSite=Strict; Path=/secure; SameSite=None; Secure'],
    ['theme=dark', 'theme=dark; SameSite=None; Secure'],
  ])('only changes cookie attributes with embedding enabled: %s', (input, expected) => {
    const headers = { 'set-cookie': [input] }
    const options = { nodeId: 'mini', allowEmbedding: true }
    const updated = nodeResponseHeaders(headers, options)
    expect(updated['set-cookie']).toEqual([expected])
    expect(nodeResponseHeaders(updated, options)).toEqual(updated)
    expect(nodeResponseHeaders(headers, { ...options, allowEmbedding: false })['set-cookie']).toEqual([input])
  })

  it('handles repeated policies, mixed case and frame-ancestors as the only directive', () => {
    const result = nodeResponseHeaders({
      'content-security-policy': "frame-ancestors 'none', default-src 'self'; FRAME-ANCESTORS https://example.com; frame-src 'self'",
      'content-security-policy-report-only': "frame-ancestors 'none'",
    }, { nodeId: 'mini', allowEmbedding: true })
    expect(result['content-security-policy']).toBe(", default-src 'self'; frame-src 'self'")
    expect(result['content-security-policy-report-only']).toBe("frame-ancestors 'none'")
    expect(nodeResponseHeaders({ 'content-security-policy': "frame-ancestors 'none'" }, { nodeId: 'mini', allowEmbedding: true })['content-security-policy']).toBe('')
  })

  it('keeps deletion attributes and does not double-namespace or rename lookalikes', () => {
    expect(isolateSetCookie(`${NAME}=; Max-Age=0; Path=/`, 'node--a')).toBe(`${NAME}--node--a=; Max-Age=0; Path=/`)
    expect(upstreamCookie(`${NAME}--node--a=; other=yes`, 'node--a')).toBe(`${NAME}=; other=yes`)
    for (const line of ['th_slot=x; Path=/h/mini/', 'dsh-auth-short=x; Path=/', `${NAME}--mini=x`]) {
      expect(isolateSetCookie(line, 'mini')).toBe(line)
    }
  })

  it.each(['a\n', 'a\r', 'a\r\nInjected: yes', 'a;b', 'a=b', 'A', '../a', 'a'.repeat(64), ''])('rejects unsafe node ids: %j', nodeId => {
    expect(() => isolateSetCookie(`${NAME}=x`, nodeId)).toThrow('Invalid cookie isolation node id')
    expect(() => upstreamCookie(`${NAME}=x`, nodeId)).toThrow('Invalid cookie isolation node id')
  })
})

describe('configuration', () => {
  const directory = mkdtempSync(join(tmpdir(), 'central-embed-config-'))
  const path = join(directory, 'config.yml')
  function config(extra: string) {
    writeFileSync(path, `publicHost: center.example.com\nsharedToken: test-only\n${extra}`)
    return loadConfig(path)
  }
  it('defaults both flags to false', () => {
    expect(config('')).toMatchObject({ allowEmbedding: false, cookieIsolation: false })
  })
  it('accepts explicit booleans independently', () => {
    expect(config('allowEmbedding: true\ncookieIsolation: false')).toMatchObject({ allowEmbedding: true, cookieIsolation: false })
    expect(config('allowEmbedding: false\ncookieIsolation: true')).toMatchObject({ allowEmbedding: false, cookieIsolation: true })
  })
  it.each(['"false"', '1', 'null', '[]'])('rejects non-boolean flag %s', value => {
    expect(() => config(`allowEmbedding: ${value}`)).toThrow('allowEmbedding')
    expect(() => config(`cookieIsolation: ${value}`)).toThrow('cookieIsolation')
  })
})
