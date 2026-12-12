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

type CookiePolicy = { allowEmbedding?: boolean; cookieIsolation?: boolean }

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
  return options.allowEmbedding ? crossSiteCookie(cookie) : cookie
}

/** Remove only frame-ancestors, including in comma-combined CSP policies. */
function withoutFrameAncestors(csp: string): string {
  return csp.split(',').map(policy => policy.split(';')
    .filter(directive => !/^\s*frame-ancestors(?:\s|$)/i.test(directive))
    .join(';')).join(',')
}

export function nodeResponseHeaders(
  headers: IncomingHttpHeaders,
  options: CookiePolicy & { nodeId: string },
): IncomingHttpHeaders {
  const result = { ...headers }
  for (const [key, value] of Object.entries(result)) {
    const lower = key.toLowerCase()
    if (options.allowEmbedding && lower === 'x-frame-options') delete result[key]
    if (options.allowEmbedding && lower === 'content-security-policy' && value !== undefined) {
      result[key] = Array.isArray(value) ? value.map(withoutFrameAncestors) : withoutFrameAncestors(value)
    }
    if ((options.allowEmbedding || options.cookieIsolation) && lower === 'set-cookie' && value !== undefined) {
      result[key] = (Array.isArray(value) ? value : [value]).map(line => nodeSetCookie(line, options.nodeId, options))
    }
  }
  return result
}
