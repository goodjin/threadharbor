import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  AssetCache,
  cacheKey,
  isCacheableAssetPath,
  isCacheableAssetRequest,
  type AssetCacheOptions,
} from '../src/asset-cache.ts'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeCache(overrides: Partial<AssetCacheOptions> = {}): { cache: AssetCache; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'central-asset-cache-'))
  dirs.push(dir)
  const cache = new AssetCache({
    dir,
    maxBytes: 1024 * 1024,
    maxObjectBytes: 1024 * 1024,
    ttlMs: 60_000,
    now: () => 1_000,
    ...overrides,
  })
  return { cache, dir }
}

function headers(extra: Record<string, string> = {}): Record<string, string | string[]> {
  return {
    'content-type': 'application/javascript',
    'cache-control': 'public, max-age=31536000, immutable',
    etag: '"abc"',
    ...extra,
  }
}

describe('asset cache path validation and key', () => {
  it.each([
    ['GET', '/plugins/app.js?rev=1', true],
    ['HEAD', '/plugins/app.js?rev=1', true],
    ['GET', '/assets/style.css', true],
    ['POST', '/plugins/app.js?rev=1', false],
    ['GET', '/', false],
    ['GET', '/index.html', false],
    ['GET', '/api/settings/describe', false],
    ['GET', '/plugins/../api/secret', false],
    ['GET', '/plugins/app.js?token=secret', false],
    ['GET', '/plugins/app.js?switch=grant', false],
    ['GET', '/plugins/app.js?embed=1', false],
    ['GET', '/plugins/app.js?x=1&token=secret', false],
    ['GET', '//evil.example/plugins/app.js', false],
    ['GET', 'https://evil.example/plugins/app.js', false],
    ['GET', '/plugins/app.js?rev=1#frag', true],
  ])('isCacheableAssetRequest(%s, %s) = %s', (method, url, expected) => {
    expect(isCacheableAssetRequest(method, url)).toBe(expected)
  })

  it('rejects traversal anywhere in path', () => {
    expect(isCacheableAssetPath('/plugins/..%2fsecret')).toBe(false)
    expect(isCacheableAssetPath('/plugins/%2e%2e/api/secret')).toBe(false)
    expect(isCacheableAssetPath('/plugins/a/../b.js')).toBe(false)
    expect(isCacheableAssetPath('/plugins/\\evil.js')).toBe(false)
  })

  it('keys include nodeId, method, and raw path+search', () => {
    expect(cacheKey('mini', 'GET', '/plugins/a.js?rev=1')).not.toBe(cacheKey('mini', 'GET', '/plugins/a.js?rev=2'))
    expect(cacheKey('mini', 'GET', '/plugins/a.js?rev=1')).not.toBe(cacheKey('mini', 'HEAD', '/plugins/a.js?rev=1'))
    expect(cacheKey('mini', 'GET', '/plugins/a.js?rev=1')).not.toBe(cacheKey('other', 'GET', '/plugins/a.js?rev=1'))
  })
})

describe('AssetCache store, headers, and permissions', () => {
  it('stores and serves entries with whitelisted headers and no set-cookie', () => {
    const { cache, dir } = makeCache()
    const body = Buffer.from('console.log(1)')
    expect(cache.put({
      nodeId: 'mini',
      method: 'GET',
      url: '/plugins/app.js?rev=1',
      headers: headers(),
      body,
      rev: '1',
    })).toBe(true)
    const got = cache.get('mini', 'GET', '/plugins/app.js?rev=1', 1_001)
    expect(got?.body.equals(body)).toBe(true)
    expect(got?.entry).toMatchObject({
      nodeId: 'mini',
      method: 'GET',
      url: '/plugins/app.js?rev=1',
      rev: '1',
      status: 200,
      contentType: 'application/javascript',
      cacheControl: 'public, max-age=31536000, immutable',
      etag: '"abc"',
      bytes: body.length,
      contentLength: body.length,
    })
    expect(statSync(dir).mode & 0o777).toBe(0o700)
    expect(statSync(join(dir, 'index.json')).mode & 0o777).toBe(0o600)
    expect(statSync(join(dir, 'objects')).mode & 0o777).toBe(0o700)
  })

  it('rejects HTML, non-200, Set-Cookie, uncacheable URLs, and oversized objects', () => {
    const { cache } = makeCache({ maxObjectBytes: 8 })
    expect(cache.put({ nodeId: 'mini', method: 'GET', url: '/plugins/a.js', headers: { 'content-type': 'text/html' }, body: Buffer.from('x') })).toBe(false)
    expect(cache.put({ nodeId: 'mini', method: 'GET', url: '/plugins/a.js', status: 302, headers: headers(), body: Buffer.from('x') })).toBe(false)
    expect(cache.put({ nodeId: 'mini', method: 'GET', url: '/plugins/a.js', headers: headers({ 'set-cookie': 'a=b' }), body: Buffer.from('x') })).toBe(false)
    expect(cache.put({ nodeId: 'mini', method: 'GET', url: '/api/x', headers: headers(), body: Buffer.from('x') })).toBe(false)
    expect(cache.put({ nodeId: 'mini', method: 'POST', url: '/plugins/a.js', headers: headers(), body: Buffer.from('x') })).toBe(false)
    expect(cache.put({ nodeId: 'mini', method: 'GET', url: '/plugins/big.js', headers: headers(), body: Buffer.alloc(9, 1) })).toBe(false)
    expect(cache.stats().entries).toBe(0)
  })

  it('isolates nodes and GET/HEAD keys', () => {
    const { cache } = makeCache()
    cache.put({ nodeId: 'mini', method: 'GET', url: '/assets/a.css', headers: headers(), body: Buffer.from('mini-get') })
    cache.put({ nodeId: 'other', method: 'GET', url: '/assets/a.css', headers: headers(), body: Buffer.from('other-get') })
    cache.put({ nodeId: 'mini', method: 'HEAD', url: '/assets/a.css', headers: headers(), body: Buffer.from('') })
    expect(cache.get('mini', 'GET', '/assets/a.css')?.body.toString()).toBe('mini-get')
    expect(cache.get('other', 'GET', '/assets/a.css')?.body.toString()).toBe('other-get')
    expect(cache.get('mini', 'HEAD', '/assets/a.css')?.body.length).toBe(0)
    expect(cache.lookup('missing', 'GET', '/assets/a.css')).toBeUndefined()
  })

  it('expires entries by TTL', () => {
    let now = 10_000
    const { cache } = makeCache({ ttlMs: 1_000, now: () => now })
    cache.put({ nodeId: 'mini', method: 'GET', url: '/plugins/a.js', headers: headers(), body: Buffer.from('a') }, now)
    expect(cache.lookup('mini', 'GET', '/plugins/a.js', now + 999)).toBeDefined()
    expect(cache.lookup('mini', 'GET', '/plugins/a.js', now + 1_000)).toBeUndefined()
    expect(cache.get('mini', 'GET', '/plugins/a.js', now + 1_000)).toBeUndefined()
  })

  it('evicts least recently used entries to the 80% watermark', () => {
    let now = 1_000
    const { cache } = makeCache({ maxBytes: 100, maxObjectBytes: 100, now: () => now })
    cache.put({ nodeId: 'mini', method: 'GET', url: '/plugins/a.js', headers: headers(), body: Buffer.alloc(40, 1) }, now)
    now += 1
    cache.put({ nodeId: 'mini', method: 'GET', url: '/plugins/b.js', headers: headers(), body: Buffer.alloc(40, 2) }, now)
    now += 1
    cache.get('mini', 'GET', '/plugins/a.js', now) // a becomes recently used
    now += 1
    cache.put({ nodeId: 'mini', method: 'GET', url: '/plugins/c.js', headers: headers(), body: Buffer.alloc(40, 3) }, now)
    expect(cache.lookup('mini', 'GET', '/plugins/b.js', now)).toBeUndefined()
    expect(cache.lookup('mini', 'GET', '/plugins/a.js', now)).toBeDefined()
    expect(cache.lookup('mini', 'GET', '/plugins/c.js', now)).toBeDefined()
    expect(cache.stats().bytes).toBe(80)
  })
})

describe('AssetCache reload and prune', () => {
  it('loads index from disk on restart and prunes expired entries', () => {
    let now = 1_000
    const { cache, dir } = makeCache({ now: () => now })
    cache.put({ nodeId: 'mini', method: 'GET', url: '/plugins/a.js', headers: headers(), body: Buffer.from('a') }, now)
    cache.put({ nodeId: 'mini', method: 'GET', url: '/assets/b.css', headers: headers(), body: Buffer.from('b') }, now)
    cache.flush()
    const reloaded = new AssetCache({
      dir,
      maxBytes: 1024,
      maxObjectBytes: 1024,
      ttlMs: 60_000,
      now: () => now,
    })
    expect(reloaded.get('mini', 'GET', '/plugins/a.js', now)?.body.toString()).toBe('a')
    expect(reloaded.stats().entries).toBe(2)
    now += 60_000
    expect(reloaded.prune(now)).toBe(2)
    expect(reloaded.stats().entries).toBe(0)
  })
})
