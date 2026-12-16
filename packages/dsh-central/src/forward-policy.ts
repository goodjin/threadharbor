/** Opt-in policies, called only on the /h/<nodeId>/ forwarding boundary. */
import type { IncomingHttpHeaders } from 'node:http'
import { isValidNodeId } from './registry.ts'

// DSH BrowserAuth uses base64url(SHA-256(authority)), exactly 43 characters.
// A fixed-width hash also makes `--` inside a hash or node id unambiguous.
const AUTH_NAME = /^dsh-auth-[A-Za-z0-9_-]{43}$/
const SCOPED_AUTH_NAME = /^(dsh-auth-[A-Za-z0-9_-]{43})--(.+)$/

function checkNodeId(nodeId: string): void {
  if (!isValidNodeId(nodeId) || /[^a-z0-9-]/.test(nodeId)) throw new Error('Invalid cookie isolation node id')
}

/** Rename just the login cookie name; values and every attribute remain byte-identical. */
export function isolateSetCookie(line: string, nodeId: string): string {
  checkNodeId(nodeId)
  const at = line.indexOf('=')
  if (at < 0 || !AUTH_NAME.test(line.slice(0, at))) return line
  return `${line.slice(0, at)}--${nodeId}${line.slice(at)}`
}

/**
 * Only this node's namespaced login reaches the upstream. Drop other nodes' login
 * cookies and legacy unscoped logins (otherwise stale/duplicate names can win).
 * This never deletes cookies in the browser; it only filters this upstream hop.
 * All non-login cookies, including the path-limited th_slot, remain untouched.
 */
export function upstreamCookie(header: string | undefined, nodeId: string): string | undefined {
  checkNodeId(nodeId)
  if (header === undefined) return undefined
  const pairs = header.split(';').flatMap(segment => {
    const at = segment.indexOf('=')
    if (at < 0) return [segment]
    const name = segment.slice(0, at).trim()
    const scoped = SCOPED_AUTH_NAME.exec(name)
    if (scoped) {
      if (scoped[2] !== nodeId) return []
      return [segment.replace(name, scoped[1]!)]
    }
    return AUTH_NAME.test(name) ? [] : [segment]
  })
  return pairs.join(';').trim() || undefined
}

export type CookiePolicy = {
  /** Request-level embed mode: true only when the whitelist is non-empty and the request carries embed=1. */
  embed?: boolean
  /** Configured parent origins allowed to frame this response. */
  embedFrameAncestors?: readonly string[]
  cookieIsolation?: boolean
}

/** Embed mode is active only with a configured whitelist and an explicit embed request. */
function embedActive(options: CookiePolicy): boolean {
  return options.embed === true && (options.embedFrameAncestors?.length ?? 0) > 0
}

/** Keep the name/value and unrelated attributes intact, including commas in Expires. */
function crossSiteCookie(line: string): string {
  const parts = line.split(';')
  let sameSite = false
  let secure = false
  for (let i = 1; i < parts.length; i++) {
    const attribute = parts[i]!.trim()
    if (/^samesite\s*=/i.test(attribute)) {
      parts[i] = ' SameSite=None'
      sameSite = true
    }
    if (/^secure$/i.test(attribute)) secure = true
  }
  if (!sameSite) parts.push(' SameSite=None')
  if (!secure) parts.push(' Secure')
  return parts.join(';')
}

/** Apply the same browser-facing policy to node responses and token exchanges. */
export function nodeSetCookie(line: string, nodeId: string, options: CookiePolicy): string {
  const cookie = options.cookieIsolation ? isolateSetCookie(line, nodeId) : line
  return embedActive(options) ? crossSiteCookie(cookie) : cookie
}

/** `frame-ancestors` source list: always includes 'self', then the configured whitelist. */
function ancestorSources(entries: readonly string[]): string {
  const sources: string[] = ["'self'"]
  for (const entry of entries) {
    if (!sources.includes(entry)) sources.push(entry)
  }
  return sources.join(' ')
}

/** Rewrite (or add) frame-ancestors in every comma-separated policy, keeping all other directives. */
function withFrameAncestors(csp: string, sources: string): string {
  return csp.split(',').map(policy => {
    const directives = policy.split(';').map(directive => directive.trim()).filter(directive => directive !== '')
    let replaced = false
    const next: string[] = []
    for (const directive of directives) {
      if (/^frame-ancestors(?:\s|$)/i.test(directive)) {
        if (!replaced) {
          next.push(`frame-ancestors ${sources}`)
          replaced = true
        }
      } else {
        next.push(directive)
      }
    }
    if (!replaced) next.push(`frame-ancestors ${sources}`)
    return next.join('; ')
  }).join(', ')
}

/**
 * Embed response header policy: remove X-Frame-Options and force frame-ancestors
 * to `'self'` plus the configured whitelist when embed mode is active. Returns a
 * copy; callers that are not in embed mode get an unchanged copy.
 */
export function embedResponseHeaders(
  headers: IncomingHttpHeaders,
  options: CookiePolicy,
): IncomingHttpHeaders {
  const result = { ...headers }
  if (!embedActive(options)) return result
  for (const key of Object.keys(result)) {
    if (key.toLowerCase() === 'x-frame-options') delete result[key]
  }
  const sources = ancestorSources(options.embedFrameAncestors ?? [])
  const cspKeys = Object.keys(result).filter(key => key.toLowerCase() === 'content-security-policy')
  if (cspKeys.length === 0) {
    result['content-security-policy'] = `frame-ancestors ${sources}`
  } else {
    for (const key of cspKeys) {
      const value = result[key]
      if (value === undefined) {
        result[key] = `frame-ancestors ${sources}`
        continue
      }
      result[key] = Array.isArray(value)
        ? value.map(entry => withFrameAncestors(entry, sources))
        : withFrameAncestors(value, sources)
    }
  }
  return result
}

export function nodeResponseHeaders(
  headers: IncomingHttpHeaders,
  options: CookiePolicy & { nodeId: string },
): IncomingHttpHeaders {
  const result = embedResponseHeaders(headers, options)
  for (const [key, value] of Object.entries(result)) {
    if (key.toLowerCase() === 'set-cookie' && value !== undefined && (embedActive(options) || options.cookieIsolation)) {
      result[key] = (Array.isArray(value) ? value : [value]).map(line => nodeSetCookie(line, options.nodeId, options))
    }
  }
  return result
}
