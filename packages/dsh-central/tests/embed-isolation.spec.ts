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
const WHITELIST = ['https://dsh.agentlab.fun', 'http://127.0.0.1:*']
const ANCESTORS = `'self' https://dsh.agentlab.fun http://127.0.0.1:*`
const closers: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of closers.reverse()) await close(); closers.length = 0 })

async function setup(config: Partial<CentralConfig> = {}, csp: string | undefined = CSP, nodeId = 'mini') {
  const upstream = await startUpstream((_req, res, seen) => {
    if (seen.url.startsWith('/?token=')) {
      res.writeHead(303, { 'set-cookie': `${NAME}=fresh${ATTRS}` })
    } else {
      res.writeHead(seen.url.startsWith('/expired') && !seen.headers.cookie?.includes(`${NAME}=fresh`) ? 401 : 200, {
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

describe('request-level embedding policy', () => {
  it.each(['/page', '/stream'])('embed=1 + whitelist rewrites frame-ancestors and removes XFO, retaining other directives (%s)', async path => {
    const { center, cookie } = await setup({ embedFrameAncestors: WHITELIST })
    const reply = await call(center.port, 'GET', `/h/mini${path}?embed=1`, { cookie })
    expect(reply.headers['content-security-policy']).toBe(
      `default-src 'self'; frame-ancestors ${ANCESTORS}; script-src 'self'; img-src data:`,
    )
    expect(reply.headers['x-frame-options']).toBeUndefined()
  })

  it('adds a frame-ancestors-only CSP when upstream has none in embed mode', async () => {
    const { center, cookie } = await setup({ embedFrameAncestors: WHITELIST }, '')
    const reply = await call(center.port, 'GET', '/h/mini/?embed=1', { cookie })
    expect(reply.headers['content-security-policy']).toBe(`frame-ancestors ${ANCESTORS}`)
    expect(reply.headers['x-frame-options']).toBeUndefined()
  })

  it('whitelist configured but no embed=1 keeps upstream strict headers and strict cookies', async () => {
    const { center, upstream, cookie } = await setup({ embedFrameAncestors: WHITELIST })
    for (const path of ['/h/mini/', '/h/mini/?embed=0']) {
      const reply = await call(center.port, 'GET', path, { cookie })
      expect(reply.headers['content-security-policy']).toBe(CSP)
      expect(reply.headers['x-frame-options']).toBe('DENY')
      expect(setCookieLines(reply)).toEqual([`${NAME}=page${ATTRS}`, 'ordinary=unchanged; Path=/'])
      expect(upstream.seen.at(-1)!.headers.cookie).toBe(cookie)
    }
    const marker = setCookieLines((await switchAndGetCookie(center.port, 'mini')).reply).find(line => line.startsWith('th_slot='))
    expect(marker).toContain('SameSite=Strict')
  })

  it('default (no whitelist) keeps strict headers even when embed=1 is requested', async () => {
    const { center, cookie } = await setup()
    const reply = await call(center.port, 'GET', '/h/mini/?embed=1', { cookie })
    expect(reply.headers['content-security-policy']).toBe(CSP)
    expect(reply.headers['x-frame-options']).toBe('DENY')
    expect(setCookieLines(reply)).toEqual([`${NAME}=page${ATTRS}`, 'ordinary=unchanged; Path=/'])
    const marker = setCookieLines((await switchAndGetCookie(center.port, 'mini')).reply).find(line => line.startsWith('th_slot='))
    expect(marker).toContain('SameSite=Strict')
  })

  it.each([false, true])('embed=1 + whitelist enables cross-site cookies on switch and 401 replay (isolation=%s)', async cookieIsolation => {
    const { center } = await setup({ embedFrameAncestors: WHITELIST, cookieIsolation })
    const switched = await switchAndGetCookie(center.port, 'mini', { embed: true })
    const login = cookieIsolation ? `${NAME}--mini` : NAME
    const attrs = ATTRS.replace('SameSite=Strict', 'SameSite=None')
    const marker = expect.stringMatching(/^th_slot=[^;]+; Path=\/h\/mini\/; Max-Age=\d+; HttpOnly; SameSite=None; Secure$/)
    expect(setCookieLines(switched.reply)).toEqual([`${login}=fresh${attrs}`, marker])
    const reply = await call(center.port, 'GET', '/h/mini/expired?embed=1', {
      cookie: switched.cookie.replace('=fresh', '=stale'),
    })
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
    const on = await setup({ embedFrameAncestors: WHITELIST, cookieIsolation: true })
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
  const embedOptions = { nodeId: 'mini', embed: true, embedFrameAncestors: ['https://app.example'] }

  it.each([
    ['sid=a=b; SameSite=Strict; HttpOnly', 'sid=a=b; SameSite=None; HttpOnly; Secure'],
    ['sid=; Max-Age=0; sAmEsItE = Lax; secure', 'sid=; Max-Age=0; SameSite=None; secure'],
    ['lang=en; SameSite=None', 'lang=en; SameSite=None; Secure'],
    ['Secure=SameSite=Strict; Path=/secure', 'Secure=SameSite=Strict; Path=/secure; SameSite=None; Secure'],
    ['theme=dark', 'theme=dark; SameSite=None; Secure'],
  ])('only changes cookie attributes when embed is active: %s', (input, expected) => {
    const headers = { 'set-cookie': [input] }
    const updated = nodeResponseHeaders(headers, embedOptions)
    expect(updated['set-cookie']).toEqual([expected])
    expect(nodeResponseHeaders(updated, embedOptions)).toEqual(updated)
    expect(nodeResponseHeaders(headers, { ...embedOptions, embed: false })['set-cookie']).toEqual([input])
    expect(nodeResponseHeaders(headers, { ...embedOptions, embedFrameAncestors: [] })['set-cookie']).toEqual([input])
  })

  it('handles repeated policies, mixed case and frame-ancestors as the only directive', () => {
    const result = nodeResponseHeaders({
      'content-security-policy': "frame-ancestors 'none', default-src 'self'; FRAME-ANCESTORS https://example.com; frame-src 'self'",
      'content-security-policy-report-only': "frame-ancestors 'none'",
    }, embedOptions)
    const sources = `'self' https://app.example`
    expect(result['content-security-policy']).toBe(
      `frame-ancestors ${sources}, default-src 'self'; frame-ancestors ${sources}; frame-src 'self'`,
    )
    expect(result['content-security-policy-report-only']).toBe("frame-ancestors 'none'")
    expect(nodeResponseHeaders({ 'content-security-policy': "frame-ancestors 'none'" }, embedOptions)['content-security-policy'])
      .toBe(`frame-ancestors ${sources}`)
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
  it('defaults nodeTokens and embedFrameAncestors to empty, cookieIsolation to false, portStateFile next to config', () => {
    expect(config('')).toMatchObject({
      nodeTokens: {},
      embedFrameAncestors: [],
      cookieIsolation: false,
      portStateFile: join(directory, 'central-ports.json'),
    })
  })
  it('accepts publicHost wildcard-port embed ancestors and rejects wildcards for other hosts', () => {
    const parsed = config('embedFrameAncestors:\n  - https://center.example.com:*\n  - http://center.example.com:*\n')
    expect(parsed.embedFrameAncestors).toEqual([
      'https://center.example.com:*',
      'http://center.example.com:*',
    ])
    expect(() => config('embedFrameAncestors:\n  - https://other.example:*\n')).toThrow('embedFrameAncestors')
  })
  it('accepts explicit portStateFile (resolved against config directory) and rejects empty/non-string', () => {
    expect(config('portStateFile: state/ports.json').portStateFile).toBe(join(directory, 'state/ports.json'))
    expect(config('portStateFile: /var/lib/threadharbor/ports.json').portStateFile).toBe('/var/lib/threadharbor/ports.json')
    expect(() => config('portStateFile: ""')).toThrow('portStateFile')
    expect(() => config('portStateFile: 3')).toThrow('portStateFile')
  })
  it('parses nodeTokens (single token or 1–2 array) and normalizes embedFrameAncestors', () => {
    const parsed = config([
      'nodeTokens:',
      '  bridge1: tok-one',
      '  macmini: [old-tok, new-tok]',
      'embedFrameAncestors:',
      '  - https://dsh.agentlab.fun',
      '  - http://127.0.0.1:*',
      '  - http://localhost:*',
      '  - http://[::1]:*',
      '  - HTTP://LocalHost:3091',
      '  - "\'self\'"',
      'cookieIsolation: true',
      '',
    ].join('\n'))
    expect(parsed.nodeTokens).toEqual({ bridge1: ['tok-one'], macmini: ['old-tok', 'new-tok'] })
    expect(parsed.embedFrameAncestors).toEqual([
      'https://dsh.agentlab.fun',
      'http://127.0.0.1:*',
      'http://localhost:*',
      'http://[::1]:*',
      'http://localhost:3091',
      "'self'",
    ])
    expect(parsed.cookieIsolation).toBe(true)
  })
  it.each(['"false"', '1', 'null', '[]'])('rejects non-boolean flag %s', value => {
    expect(() => config(`cookieIsolation: ${value}`)).toThrow('cookieIsolation')
  })
  it.each(['true', 'false'])('rejects removed allowEmbedding:%s with migration hint', value => {
    expect(() => config(`allowEmbedding: ${value}`)).toThrow(/allowEmbedding.*embedFrameAncestors/)
  })
  it.each([
    'nodeTokens: not-a-map',
    'nodeTokens:\n  BAD_ID: tok',
    'nodeTokens:\n  bridge1: ""',
    'nodeTokens:\n  bridge1: []',
    'nodeTokens:\n  bridge1: [a, b, c]',
    'nodeTokens:\n  bridge1: [a, 3]',
    'embedFrameAncestors: https://a.example',
    'embedFrameAncestors: ["https://a.example/path"]',
    'embedFrameAncestors: ["https://a.example?q=1"]',
    'embedFrameAncestors: ["https://user@a.example"]',
    'embedFrameAncestors: ["ftp://a.example"]',
    'embedFrameAncestors: ["https://example.com:*"]',
    'embedFrameAncestors: ["https://a.example; script-src *"]',
    'embedFrameAncestors: ["https://a.example\'"]',
  ])('rejects invalid config: %s', snippet => {
    expect(() => config(`${snippet}\n`)).toThrow()
  })
  it('defaults webMode to path, gatewayListen to 127.0.0.1:7091, gatewayPortOffset to 10000', () => {
    expect(config('')).toMatchObject({
      webMode: 'path',
      gatewayListen: '127.0.0.1:7091',
      gatewayPortOffset: 10_000,
    })
  })
  it('accepts explicit webMode/gatewayListen/gatewayPortOffset for port mode', () => {
    const parsed = config('webMode: port\ngatewayListen: 127.0.0.1:8081\ngatewayPortOffset: 20000\n')
    expect(parsed.webMode).toBe('port')
    expect(parsed.gatewayListen).toBe('127.0.0.1:8081')
    expect(parsed.gatewayPortOffset).toBe(20_000)
  })
  it.each(['webMode: proxy', 'webMode: 1', 'webMode: ""'])('rejects invalid webMode: %s', snippet => {
    expect(() => config(`${snippet}\n`)).toThrow('webMode')
  })
  it.each([
    'gatewayListen: 0.0.0.0:7091',
    'gatewayListen: 127.0.0.1',
    'gatewayListen: 127.0.0.1:0',
    'gatewayListen: 70000',
    'gatewayListen: 3',
  ])('rejects invalid gatewayListen: %s', snippet => {
    expect(() => config(`${snippet}\n`)).toThrow('gatewayListen')
  })
  it('rejects gatewayListen identical to listen in port mode (including loopback aliases) but allows it in path mode', () => {
    expect(() => config('webMode: port\ngatewayListen: 127.0.0.1:7090\n')).toThrow('gatewayListen')
    expect(() => config('webMode: port\ngatewayListen: localhost:7090\n')).toThrow('gatewayListen')
    expect(() => config('webMode: port\nlisten: localhost:7090\ngatewayListen: 127.0.0.1:7090\n')).toThrow('gatewayListen')
    expect(() => config('webMode: port\nlisten: "[::1]:7090"\ngatewayListen: "::1:7090"\n')).toThrow('gatewayListen')
    expect(config('gatewayListen: 127.0.0.1:7090\n').webMode).toBe('path')
  })
  it.each([
    'gatewayPortOffset: 0',
    'gatewayPortOffset: -1',
    'gatewayPortOffset: 500',
    'portBase: 60000\nportSpan: 1000\ngatewayPortOffset: 10000',
  ])('rejects invalid gatewayPortOffset: %s', snippet => {
    expect(() => config(`${snippet}\n`)).toThrow('gatewayPortOffset')
  })
  it('rejects more than 32 embedFrameAncestors', () => {
    const list = Array.from({ length: 33 }, (_, index) => `  - https://h${index}.example`).join('\n')
    expect(() => config(`embedFrameAncestors:\n${list}\n`)).toThrow('embedFrameAncestors')
  })
})
