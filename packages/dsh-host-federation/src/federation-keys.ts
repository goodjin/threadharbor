/**
 * The browser side of the central node's pairing surface.
 *
 * Kept pure and free of node imports: the host entry (./central-node) uses
 * these to read the configured access origin and to answer the pairing URL
 * route, while the browser side (the pairing panel) reads the same key through
 * the settings channel. One module means the two halves cannot drift apart.
 *
 * The host-to-host announce/push/self vocabulary that used to live here went
 * away with the old mesh federation: the central node now proxies the browser's
 * calls, and peers no longer push records at each other.
 */

/** The federation URL prefix the pairing route hangs off. */
export const FEDERATION_PREFIX = '/threadharbor/federation'

/**
 * Pairing URL for the full DSH UI (not the relay's reduced SPA). It lives
 * under the federation prefix on purpose: the legacy mobile entry and the
 * relay still serve `/threadharbor/mobile/pair-url` for their reduced SPA, and
 * registering the same exact route twice fails the whole plugin. Every host
 * running the central-node entry serves the path below, so a phone pairs with
 * one machine and can then switch to any host that machine knows.
 */
export const FULL_UI_PAIR_PATH = `${FEDERATION_PREFIX}/pair-url`

/**
 * The origin peers (and phones) should use for this machine, when the origin
 * the browser happens to be on is not reachable from outside (localhost).
 */
export const HOST_ACCESS_ORIGIN_KEY = 'dsh.host.accessOrigin'

/** An origin the operator configured for outside access. Only the origin is kept: a path would make the minted pairing URL land somewhere else than the DSH index, and the token exchange only happens at the root. */
export type AccessOriginProblem = 'empty' | 'syntax' | 'protocol' | 'credentials'

export function normalizeAccessOrigin(
  value: string,
): { readonly ok: true; readonly origin: string } | { readonly ok: false; readonly reason: AccessOriginProblem; readonly detail: string } {
  const trimmed = value.trim()
  if (trimmed === '') return { ok: false, reason: 'empty', detail: '访问地址不能为空' }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, reason: 'syntax', detail: '访问地址要带协议，例如 https://mac1.example.ts.net' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'protocol', detail: `只支持 http/https 地址，收到的是 ${parsed.protocol}` }
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, reason: 'credentials', detail: '访问地址里不能带用户名或密码' }
  }
  return { ok: true, origin: parsed.origin }
}

/** The origin a request was addressed to, as this process sees it. */
export function originOfRequest(headers: Readonly<Record<string, string | string[] | undefined>>, encrypted: boolean): string | undefined {
  const host = headerString(headers['host'])
  if (host === undefined || host.trim() === '') return undefined
  const forwarded = headerString(headers['x-forwarded-proto'])?.split(',', 1)[0]?.trim().toLowerCase()
  const proto = forwarded === 'https' || forwarded === 'http' ? forwarded : encrypted ? 'https' : 'http'
  try {
    const url = new URL(`${proto}://${host.trim()}`)
    return url.origin
  } catch {
    return undefined
  }
}

/** Whether an origin only means something on the machine itself. */
export function isLoopbackOrigin(origin: string): boolean {
  try {
    const url = new URL(origin)
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    return host === 'localhost' || host === '::1' || host === '0.0.0.0' || /^127\./.test(host)
  } catch {
    return false
  }
}

function headerString(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0]
  return value
}
