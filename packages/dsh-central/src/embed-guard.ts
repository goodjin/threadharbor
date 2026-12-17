/**
 * Narrow guard for iframe document navigations.
 *
 * Browsers mark an iframe navigation from a desktop page to the center as
 * cross-site; only the actual document navigation may have that marker
 * normalised so the node's CSRF check accepts it. API/fetch/POST/WebSocket
 * requests keep their original Origin/Sec-Fetch headers and are rejected by the
 * node as before. Shared by the legacy `/h/` forwarder and the port gateway.
 */

import type { IncomingMessage } from 'node:http'

export type EmbedGuardOptions = {
  readonly publicHost: string
  /** Public web port; omitted for the legacy 443 `/h/` path. */
  readonly publicPort?: number
  readonly embed?: boolean
  readonly embedFrameAncestors?: readonly string[]
}

/** True when `origin` is the center's own public origin. */
export function isPublicOrigin(origin: string, publicHost: string, publicPort?: number): boolean {
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  const host = publicHost.toLowerCase()
  const suffix = publicPort === undefined ? '' : `:${publicPort}`
  return url.origin === `https://${host}${suffix}` || url.origin === `http://${host}${suffix}`
}

/** True when `origin` is http(s) on the center's public host (any port). */
export function isSamePublicHost(origin: string, publicHost: string): boolean {
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  return url.hostname.toLowerCase() === publicHost.toLowerCase()
}

/**
 * Port mode lets any node page on the same public host be a parent: add
 * `https://<publicHost>:*` and `http://<publicHost>:*` to the effective
 * frame-ancestors whitelist. An empty configured whitelist stays empty (embedding
 * stays disabled); a non-empty one is extended for same-host node ports.
 */
export function withPublicHostAnyPortAncestors(
  ancestors: readonly string[],
  publicHost: string,
): string[] {
  if (ancestors.length === 0) return []
  const result = [...ancestors]
  const host = publicHost.toLowerCase()
  for (const scheme of ['https', 'http']) {
    const entry = `${scheme}://${host}:*`
    if (!result.includes(entry)) result.push(entry)
  }
  return result
}

/** True when an origin matches one entry of the configured frame-ancestors whitelist. */
export function originAllowedByWhitelist(origin: string, options: EmbedGuardOptions): boolean {
  let normalized: string
  try {
    normalized = new URL(origin).origin.toLowerCase()
  } catch {
    return false
  }
  for (const raw of options.embedFrameAncestors ?? []) {
    const entry = raw.toLowerCase()
    if (entry === "'self'") {
      if (isPublicOrigin(normalized, options.publicHost, options.publicPort)) return true
      continue
    }
    if (entry === normalized) return true
    if (entry.endsWith(':*')) {
      const prefix = entry.slice(0, -1)
      if (normalized.startsWith(prefix) && /^\d+$/.test(normalized.slice(prefix.length))) return true
    }
  }
  return false
}

/** True when an Origin is an allowed embed parent: same publicHost any port or configured whitelist. */
export function isAllowedParentOrigin(origin: string, options: EmbedGuardOptions): boolean {
  return isSamePublicHost(origin, options.publicHost) || originAllowedByWhitelist(origin, options)
}

/** True when the request is a GET/HEAD embed document navigation (mode navigate, dest document|iframe). */
export function isEmbedDocumentRequest(req: IncomingMessage, method: string): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false
  const mode = headerString(req.headers['sec-fetch-mode'])?.trim().toLowerCase()
  const dest = headerString(req.headers['sec-fetch-dest'])?.trim().toLowerCase()
  return mode === 'navigate' && (dest === 'document' || dest === 'iframe')
}

/** True when a Referer is absent or belongs to the public origin / embed whitelist. */
export function refererAllowed(referer: string | undefined, options: EmbedGuardOptions): boolean {
  if (referer === undefined) return true
  let origin: string
  try {
    origin = new URL(referer).origin.toLowerCase()
  } catch {
    return false
  }
  if (isPublicOrigin(origin, options.publicHost, options.publicPort)) return true
  if (options.publicPort !== undefined && isSamePublicHost(origin, options.publicHost)) return true
  return originAllowedByWhitelist(origin, options)
}

/**
 * A legitimate embed document navigation: GET/HEAD with `embed=1` enabled,
 * `Sec-Fetch-Mode: navigate`, `Sec-Fetch-Dest: document|iframe`, Origin absent or
 * the center's own public origin / an allowed embed parent, and Referer absent or
 * allowed by the same whitelist.
 */
export function isEmbedDocumentNavigation(
  req: IncomingMessage,
  method: string,
  options: EmbedGuardOptions,
): boolean {
  if (options.embed !== true) return false
  if (!isEmbedDocumentRequest(req, method)) return false
  const origin = headerString(req.headers['origin'])
  if (origin !== undefined
    && !isPublicOrigin(origin, options.publicHost, options.publicPort)
    && !(options.publicPort !== undefined && isSamePublicHost(origin, options.publicHost))
    && !originAllowedByWhitelist(origin, options)) return false
  return refererAllowed(headerString(req.headers['referer']), options)
}

/** One header value, taking the first when Node reports an array. */
export function headerString(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}
