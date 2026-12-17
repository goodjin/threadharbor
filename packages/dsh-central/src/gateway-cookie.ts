/**
 * Full cookie translation for the multi-port gateway.
 *
 * Browsers share one cookie jar per hostname across ports. The gateway therefore
 * namespaces every cookie a node sets as `thn.<nodeId>.<name>` and, on the way
 * back to a node, keeps only that node's prefix and restores the original name.
 * Values are passed through byte for byte. Attributes are normalised so a
 * cookie set over the plaintext loopback hop is still safe in a browser:
 * `Domain` is removed, `Secure` is always added, `Partitioned` is removed, and
 * `SameSite=None` is forced for embedded (iframe) requests.
 */

type CookiePrefixResult = { readonly ok: true; readonly name: string } | { readonly ok: false }

const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

function cookiePrefix(nodeId: string): string {
  return `thn.${nodeId}.`
}

function validateNodeId(nodeId: string): void {
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(nodeId)) {
    throw new Error('invalid node id for cookie namespace')
  }
}

/** Prefix one cookie name, rejecting names that cannot be safely namespaced. */
export function prefixCookieName(name: string, nodeId: string): CookiePrefixResult {
  validateNodeId(nodeId)
  if (name === '' || !TOKEN.test(name)) return { ok: false }
  if (name.startsWith('__Host-') || name.startsWith('__Secure-')) return { ok: false }
  return { ok: true, name: `${cookiePrefix(nodeId)}${name}` }
}

/**
 * Browser `Cookie` header → what one node may see: only pairs carrying this
 * node's prefix, prefix stripped, everything else dropped.
 */
export function upstreamRequestCookie(header: string | undefined, nodeId: string): string | undefined {
  validateNodeId(nodeId)
  if (header === undefined || header.trim() === '') return undefined
  const prefix = cookiePrefix(nodeId)
  const pairs: string[] = []
  for (const segment of header.split(';')) {
    const at = segment.indexOf('=')
    if (at <= 0) continue
    const rawName = segment.slice(0, at).trim()
    if (!rawName.startsWith(prefix)) continue
    const name = rawName.slice(prefix.length)
    if (name === '' || !TOKEN.test(name)) continue
    const value = segment.slice(at + 1)
    pairs.push(`${name}=${value}`)
  }
  return pairs.length === 0 ? undefined : pairs.join('; ')
}

export type SetCookieOptions = {
  /** True when the request is an embed request (`embed=1` with a non-empty whitelist). */
  readonly embed: boolean
}

/**
 * One node `Set-Cookie` line → the browser-facing line with the node prefix and
 * normalised attributes. Returns undefined for unsafe names (dropped).
 */
export function convertSetCookie(line: string, nodeId: string, options: SetCookieOptions): string | undefined {
  validateNodeId(nodeId)
  const parts = line.split(';')
  const first = parts[0] ?? ''
  const at = first.indexOf('=')
  if (at <= 0) return undefined
  const rawName = first.slice(0, at).trim()
  const value = first.slice(at + 1)
  const prefixed = prefixCookieName(rawName, nodeId)
  if (!prefixed.ok) return undefined

  let path: string | undefined
  let httpOnly = false
  let sameSite: string | undefined
  const otherAttributes: string[] = []

  for (let i = 1; i < parts.length; i += 1) {
    const attribute = parts[i]!.trim()
    if (attribute === '') continue
    const eq = attribute.indexOf('=')
    const name = (eq === -1 ? attribute : attribute.slice(0, eq)).trim()
    const lower = name.toLowerCase()
    if (lower === 'domain' || lower === 'partitioned') continue
    if (lower === 'secure') continue // always appended below
    if (lower === 'httponly') {
      httpOnly = true
      continue
    }
    if (lower === 'path') {
      path = eq === -1 ? '/' : attribute.slice(eq + 1).trim()
      continue
    }
    if (lower === 'samesite') {
      sameSite = eq === -1 ? undefined : attribute.slice(eq + 1).trim()
      continue
    }
    otherAttributes.push(attribute)
  }

  const attributes: string[] = []
  attributes.push(`Path=${path === undefined || path === '' ? '/' : path}`)
  if (options.embed) attributes.push('SameSite=None')
  else if (sameSite !== undefined && sameSite !== '') attributes.push(`SameSite=${sameSite}`)
  for (const attribute of otherAttributes) attributes.push(attribute)
  if (httpOnly) attributes.push('HttpOnly')
  attributes.push('Secure')
  return `${prefixed.name}=${value}; ${attributes.join('; ')}`
}

/** Convert every `Set-Cookie` line for one node; unsafe names are dropped. */
export function convertSetCookies(
  lines: readonly string[],
  nodeId: string,
  options: SetCookieOptions,
): { readonly kept: string[]; readonly dropped: number } {
  const kept: string[] = []
  let dropped = 0
  for (const line of lines) {
    const converted = convertSetCookie(line, nodeId, options)
    if (converted === undefined) dropped += 1
    else kept.push(converted)
  }
  return { kept, dropped }
}

/** Convert the `Set-Cookie` header value of a Node response (array or single). */
export function convertSetCookieHeader(
  value: string | string[] | undefined,
  nodeId: string,
  options: SetCookieOptions,
): string[] {
  if (value === undefined) return []
  const lines = Array.isArray(value) ? value : [value]
  return convertSetCookies(lines, nodeId, options).kept
}
