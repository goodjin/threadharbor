/**
 * Switch grants, the marker cookie, and the cookie exchange (§5.8).
 *
 * Three secrets live here and nowhere else, all in memory:
 *
 * - the one-time switch grant a node asks for after the browser has already passed
 *   that node's own admission, bound to one target node and valid for a minute;
 * - the `th_slot` marker cookie, an HMAC over the node id and an expiry, path-limited
 *   to `/h/<id>/`, which is the only thing that lets a later request be forwarded;
 * - the launch token, which only ever leaves this process inside the query string of
 *   the exchange request to the node's own tunnel port.
 *
 * None of them is written to disk, logged, or echoed in a response body.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { MARKER_COOKIE_NAME } from './constants.ts'

/** Bytes of entropy in a switch grant (§5.8: a 32-byte random string). */
const GRANT_BYTES = 32

/** How long the exchange request waits for the node before giving up. */
const EXCHANGE_TIMEOUT_MS = 5_000

/** A grant as handed back to the node that asked for it. */
export type IssuedGrant = {
  readonly grant: string
  readonly toNodeId: string
  readonly expiresAt: number
}

/**
 * One-time switch grants.
 *
 * A grant is consumed by the first lookup that finds it, whatever the outcome: a
 * grant that could be tried twice would be a second session, and §5.8 says once.
 */
export class SwitchGrants {
  readonly #grants = new Map<string, { toNodeId: string; expiresAt: number }>()
  readonly #ttlMs: number

  constructor(ttlSec: number) {
    this.#ttlMs = ttlSec * 1000
  }

  /** Mint a grant for one target node. */
  issue(toNodeId: string, now: number): IssuedGrant {
    this.#prune(now)
    const grant = randomBytes(GRANT_BYTES).toString('base64url')
    const expiresAt = now + this.#ttlMs
    this.#grants.set(grant, { toNodeId, expiresAt })
    return { grant, toNodeId, expiresAt }
  }

  /**
   * Redeem a grant for one node. Returns true only when the grant exists, has not
   * expired, and was minted for exactly this node — and burns it either way.
   */
  consume(grant: string, toNodeId: string, now: number): boolean {
    const entry = this.#grants.get(grant)
    if (entry === undefined) return false
    this.#grants.delete(grant)
    return entry.toNodeId === toNodeId && entry.expiresAt > now
  }

  /** Number of grants still redeemable; exposed for tests. */
  get size(): number {
    return this.#grants.size
  }

  #prune(now: number): void {
    for (const [grant, entry] of this.#grants) {
      if (entry.expiresAt <= now) this.#grants.delete(grant)
    }
  }
}

/**
 * Signs and checks the `th_slot` marker cookie. The HMAC key is a per-process
 * random secret, never derived from any operator-held token; a center restart
 * therefore invalidates every old marker (accepted: users switch once again).
 */
export class MarkerSigner {
  readonly #key: Buffer
  readonly #ttlSec: number

  constructor(ttlSec: number) {
    this.#key = randomBytes(32)
    this.#ttlSec = ttlSec
  }

  /** The marker value for one node, valid for the configured lifetime. */
  sign(nodeId: string, now: number): string {
    const expiresAt = now + this.#ttlSec * 1000
    const body = Buffer.from(JSON.stringify({ nodeId, expiresAt }), 'utf8').toString('base64url')
    return `v1.${body}.${this.#signature(body).toString('base64url')}`
  }

  /** True when the value is an unexpired marker this process minted for this node. */
  verify(value: string | undefined, nodeId: string, now: number): boolean {
    if (value === undefined || value === '') return false
    const parts = value.split('.')
    if (parts.length !== 3 || parts[0] !== 'v1') return false
    const body = parts[1]!
    const signature = parts[2]!
    let actual: Buffer
    try {
      actual = Buffer.from(signature, 'base64url')
    } catch {
      return false
    }
    const expected = this.#signature(body)
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return false
    let payload: unknown
    try {
      payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    } catch {
      return false
    }
    if (typeof payload !== 'object' || payload === null) return false
    const record = payload as Record<string, unknown>
    return record['nodeId'] === nodeId
      && typeof record['expiresAt'] === 'number'
      && record['expiresAt'] > now
  }

  /** The `Set-Cookie` line for a marker: path-limited, HttpOnly, Secure and Strict unless embedded (§5.8). */
  cookie(nodeId: string, value: string, embed = false): string {
    return `${MARKER_COOKIE_NAME}=${value}; Path=/h/${nodeId}/; Max-Age=${this.#ttlSec}; HttpOnly; SameSite=${embed ? 'None' : 'Strict'}; Secure`
  }

  #signature(body: string): Buffer {
    return createHmac('sha256', this.#key).update(body).digest()
  }
}

/** The `Cookie` header as name → value. Only what the marker check needs, so no general decoder. */
export function parseCookieHeader(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>()
  if (header === undefined) return cookies
  for (const segment of header.split(';')) {
    const at = segment.indexOf('=')
    if (at === -1) continue
    const name = segment.slice(0, at).trim()
    if (name === '') continue
    cookies.set(name, segment.slice(at + 1).trim())
  }
  return cookies
}

/** The `name=value` pairs of a set of `Set-Cookie` lines, as a `Cookie` header for a replay. */
export function cookieHeaderFromSetCookie(setCookie: readonly string[]): string {
  const pairs: string[] = []
  for (const line of setCookie) {
    const first = line.split(';', 1)[0] ?? ''
    const at = first.indexOf('=')
    if (at <= 0) continue
    pairs.push(`${first.slice(0, at).trim()}=${first.slice(at + 1).trim()}`)
  }
  return pairs.join('; ')
}

/** Merge fresh cookie pairs over the browser's own `Cookie` header, replacing same-named entries. */
export function mergeCookieHeader(browserCookie: string | undefined, fresh: string): string {
  if (browserCookie === undefined || browserCookie.trim() === '') return fresh
  if (fresh === '') return browserCookie
  const merged = new Map<string, string>()
  for (const segment of browserCookie.split(';')) {
    const at = segment.indexOf('=')
    if (at === -1) continue
    merged.set(segment.slice(0, at).trim(), segment.slice(at + 1).trim())
  }
  for (const segment of fresh.split(';')) {
    const at = segment.indexOf('=')
    if (at === -1) continue
    merged.set(segment.slice(0, at).trim(), segment.slice(at + 1).trim())
  }
  return [...merged].map(([name, value]) => `${name}=${value}`).join('; ')
}

/** What an exchange attempt produced. */
export type ExchangeResult =
  | { readonly ok: true; readonly setCookie: readonly string[] }
  | { readonly ok: false; readonly reason: 'unreachable' | 'no-cookie' }

/**
 * Ask one node for a browser cookie: `GET /?token=<launch token>` on its tunnel port
 * with `Host: <hostHeader>` (§5.8 rule 3). The legacy `/h/` path passes the bare
 * public host; the port gateway passes `publicHost:<webPort>` so the node names
 * the cookie after the browser's authority.
 *
 * The `Host` is the domain the browser is about to use, never `127.0.0.1`: the node
 * names the cookie after the request authority and refuses a cookie whose authority
 * does not match the request (`browser-auth.ts:106-108,287-294`). The 303 is not
 * followed — the `Set-Cookie` it carries is the whole point.
 */
export function exchangeCookie(port: number, launchToken: string, hostHeader: string): Promise<ExchangeResult> {
  return new Promise(resolve => {
    const settled = { done: false }
    const finish = (result: ExchangeResult): void => {
      if (settled.done) return
      settled.done = true
      clearTimeout(timer)
      resolve(result)
    }
    const request = httpRequest({
      host: '127.0.0.1',
      port,
      method: 'GET',
      path: `/?token=${encodeURIComponent(launchToken)}`,
      headers: { host: hostHeader, accept: '*/*' },
    }, response => {
      response.resume()
      const setCookie = response.headers['set-cookie']
      const list = setCookie === undefined ? [] : Array.isArray(setCookie) ? setCookie : [setCookie]
      finish(list.length > 0 ? { ok: true, setCookie: list } : { ok: false, reason: 'no-cookie' })
    })
    request.on('error', () => finish({ ok: false, reason: 'unreachable' }))
    const timer = setTimeout(() => {
      request.destroy()
      finish({ ok: false, reason: 'unreachable' })
    }, EXCHANGE_TIMEOUT_MS)
    request.end()
  })
}
