/**
 * Path and body rules for per-node forwarding (§5.7).
 *
 * The browser stays on the center's domain and calls `/h/<nodeId>/...`. This module
 * decides which node such a path names, which path to ask the node for, and how the
 * returned page is rewritten so the app's own root-absolute calls stay under the same
 * prefix. No network here.
 *
 * The rewrite functions are the ones the node-side gateway used
 * (`packages/dsh-host-federation/src/host-gateway-path.ts`), copied here with the
 * prefix changed from `/threadharbor/gateway/<id>` to `/h/<id>`; the node-side copy is
 * deleted by the node line (§11.3), so this is the only implementation left.
 *
 * What did NOT come along: the gateway's injected host bar, its storage partitioning,
 * and its `document.cookie` blanking. Those existed because the old gateway framed a
 * remote page inside a local one and held the login cookie itself. Here the page is
 * top-level, the browser owns the cookie, and the sidebar does the switching (§7).
 */

import { REWRITE_LIMIT_BYTES } from './constants.ts'

/** HTTP prefix. Must not end with `/`: a node path is `prefix + '/' + id + ...`. */
export const FORWARD_PREFIX = '/h'

/** Bodies over this size are forwarded untouched (§5.7). */
export const FORWARD_REWRITE_LIMIT_BYTES = REWRITE_LIMIT_BYTES

/** One parsed `/h/<id>/...` request. */
export type ForwardRoute =
  | { readonly ok: true; readonly nodeId: string; readonly upstreamPath: string; readonly search: string }
  | { readonly ok: false; readonly status: 400 | 404; readonly message: string }

/** The page URL one node is served under. */
export function nodePagePath(nodeId: string): string {
  return `${FORWARD_PREFIX}/${nodeId}/`
}

/**
 * Split a forwarded request into a node id and the path to ask that node for.
 *
 * The raw request target is parsed by hand rather than through `new URL`, because URL
 * normalization silently resolves `..` segments: a request that tries to climb out of
 * the prefix has to be refused with 400 (§5.7), not quietly turned into some other
 * path. Each segment is decoded only to inspect it — `%2e%2e` is refused like `..` —
 * while the bytes forwarded upstream stay exactly as the browser sent them, so an
 * encoded space or slash cannot be turned into a different request line.
 */
export function parseForwardRequest(rawUrl: string): ForwardRoute {
  const queryAt = rawUrl.indexOf('?')
  const path = queryAt === -1 ? rawUrl : rawUrl.slice(0, queryAt)
  const search = queryAt === -1 ? '' : rawUrl.slice(queryAt)

  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\') || path.includes('\0')) {
    return { ok: false, status: 400, message: '路径不合法' }
  }

  if (path !== FORWARD_PREFIX && !path.startsWith(`${FORWARD_PREFIX}/`)) {
    return { ok: false, status: 404, message: '要在路径里写节点标识' }
  }
  const rest = path.slice(FORWARD_PREFIX.length + 1)
  if (rest === '') return { ok: false, status: 404, message: '要在路径里写节点标识' }
  const slash = rest.indexOf('/')
  const nodeId = slash === -1 ? rest : rest.slice(0, slash)
  const tail = slash === -1 ? '' : rest.slice(slash)
  if (!hasSafeSegments(`/${nodeId}${tail}`)) return { ok: false, status: 400, message: '路径不合法' }
  // An id that cannot be in the table (uppercase, a separator, a dot) is simply unknown: 404.
  return { ok: true, nodeId, upstreamPath: tail === '' ? '/' : tail, search }
}

/** Which text responses need their root-absolute URLs pointed at the prefix. */
export type RewriteKind = 'html' | 'css' | 'js'

export function rewriteKind(contentType: string | undefined): RewriteKind | undefined {
  const type = (contentType ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? ''
  if (type === 'text/html' || type === 'application/xhtml+xml') return 'html'
  if (type === 'text/css') return 'css'
  if (
    type === 'text/javascript'
    || type === 'application/javascript'
    || type === 'application/x-javascript'
    || type === 'text/ecmascript'
    || type === 'application/ecmascript'
  ) return 'js'
  return undefined
}

/** Rewrite one text body. Callers skip this when the body is over the limit. */
export function rewriteBody(kind: RewriteKind, body: string, nodeId: string): string {
  if (kind === 'html') return rewriteHtml(body, nodeId)
  if (kind === 'css') return rewriteCss(body, nodeId)
  return rewriteJs(body, nodeId)
}

/**
 * Keep a redirect under the node prefix when it points at the node or at the center.
 *
 * Root-absolute locations get the prefix. Absolute ones are rewritten only when their
 * origin is one of `origins` — the node's tunnel endpoint and the public host — so a
 * redirect to some third-party site is left alone.
 */
export function rewriteLocation(location: string, origins: readonly string[], nodeId: string): string {
  const prefix = nodePagePath(nodeId).replace(/\/$/, '')
  if (location.startsWith('/') && !location.startsWith('//')) return prefix + location
  for (const origin of origins) {
    let base: URL
    try {
      base = new URL(origin)
    } catch {
      continue
    }
    try {
      const url = new URL(location, base)
      if (url.origin === base.origin) return prefix + url.pathname + url.search + url.hash
    } catch {
      return location
    }
  }
  return location
}

/**
 * First thing in `<head>`: the base URL, then a script that sends root-absolute
 * fetches, XHRs, and the mux WebSocket through this node's prefix.
 */
export function rewriteHtml(html: string, nodeId: string): string {
  const root = nodePagePath(nodeId)
  const rewritten = html
    .replace(
      /(\s(?:src|href|action|poster)\s*=\s*)(['"])\/(?!\/)/gi,
      (_match, lead: string, quote: string) => `${lead}${quote}${root}`,
    )
    // The manifest is fetched without the page's credentials, and the center refuses
    // any `/h/<id>/` request that arrives without the marker cookie (§5.8). Dropping
    // the tag avoids a 401 on every load; nothing else in the app reads it.
    .replace(/<link\b[^>]*\brel\s*=\s*["']?manifest["']?[^>]*>/gi, '')
  const inject = `<base href="${root}"><script>${forwardClientScript(nodeId)}</script>`
  if (/<head\b[^>]*>/i.test(rewritten)) {
    return rewritten.replace(/<head\b[^>]*>/i, match => `${match}${inject}`)
  }
  if (/<html\b[^>]*>/i.test(rewritten)) {
    return rewritten.replace(/<html\b[^>]*>/i, match => `${match}<head>${inject}</head>`)
  }
  return `<!DOCTYPE html><head>${inject}</head>${rewritten}`
}

export function rewriteCss(css: string, nodeId: string): string {
  const root = nodePagePath(nodeId)
  return css.replace(/url\(\s*(['"]?)\/(?!\/)/gi, (_match, quote: string) => `url(${quote}${root}`)
}

export function rewriteJs(js: string, nodeId: string): string {
  const root = nodePagePath(nodeId)
  return js
    .replace(/(['"`])\/assets\//g, (_match, quote: string) => `${quote}${root}assets/`)
    // Copied with the rest of the function. The old gateway's host bar read this
    // global to open a session picked on the parent page; nothing reads it now, and
    // the assignment leaves the original expression's value untouched.
    .replace(/ctx\.get\((['"])uiWorkspace\1\)/g, '(window.__thUiWorkspace=ctx.get($1uiWorkspace$1))')
    .replace(/ctx\.uiWorkspace\b/g, '(window.__thUiWorkspace=ctx.uiWorkspace)')
}

/**
 * Runs in the forwarded page before the node's app.
 *
 * Root-absolute URLs are prefixed, and the mux WebSocket is opened at
 * `/h/<id>/api/remote.mux` — the node's real upgrade path
 * (`reference/deepseek-harness/packages/api/gateway/src/stream-protocol.ts:7`).
 * Service worker registration is refused: a worker registered from this page would
 * be scoped to the center's origin and would outlive the node it was loaded from.
 */
export function forwardClientScript(nodeId: string): string {
  const prefix = scriptLiteral(nodePagePath(nodeId).replace(/\/$/, ''))
  return `(function(){
var prefix=${prefix};
function toUrl(input){try{return new URL(String(input),document.baseURI);}catch(e){return null;}}
function underPrefix(url){return url.pathname===prefix||url.pathname.indexOf(prefix+"/")===0;}
function rewriteHttp(input){
var url=toUrl(input);
if(!url||url.origin!==location.origin||underPrefix(url))return input;
return prefix+url.pathname+url.search+url.hash;
}
var origFetch=window.fetch;
if(typeof origFetch==="function"){
window.fetch=function(input,init){
if(typeof input==="string"||input instanceof URL)return origFetch.call(this,rewriteHttp(String(input)),init);
return origFetch.call(this,input,init);
};
}
var origOpen=XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open=function(method,url){
var args=[method,typeof url==="string"?rewriteHttp(url):url];
for(var i=2;i<arguments.length;i++)args.push(arguments[i]);
return origOpen.apply(this,args);
};
var OrigWS=window.WebSocket;
function wsUrl(input){
var url=toUrl(input);
// Compare hosts, not origins: the app passes ws:// while the page is https://,
// and the two origins never match even though it is the same machine.
if(!url||url.host!==location.host)return String(input);
if(underPrefix(url))return String(input);
var proto=location.protocol==="https:"?"wss:":"ws:";
return proto+"//"+location.host+prefix+url.pathname+url.search;
}
class WrappedWS extends OrigWS{
constructor(url,protocols){
if(protocols===undefined)super(wsUrl(url));
else super(wsUrl(url),protocols);
}
}
window.WebSocket=WrappedWS;
try{
if(navigator.serviceWorker){
navigator.serviceWorker.register=function(){return Promise.reject(new Error("forwarded page does not register service workers"));};
}
}catch(e){}
})();`
}

/**
 * A JS string literal safe to drop inside a `<script>` element.
 *
 * `JSON.stringify` escapes quotes, backslashes, control characters, and
 * U+2028/U+2029, but leaves `<`, `>`, and `&` untouched — any of which could
 * close the surrounding tag or open an entity when a hostile node id is echoed
 * back. Escape those too so the literal can never spell `</script`.
 */
function scriptLiteral(value: string): string {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

/**
 * True when every segment decodes to something that stays inside the prefix.
 *
 * A dot segment is refused whether written literally or percent-encoded, and a
 * segment that decodes to a separator or NUL is refused too: those would let one
 * path be read as another.
 */
function hasSafeSegments(path: string): boolean {
  for (const segment of path.split('/')) {
    let decoded: string
    try {
      decoded = decodeURIComponent(segment)
    } catch {
      return false
    }
    if (decoded === '.' || decoded === '..') return false
    if (decoded.includes('/') || decoded.includes('\\') || decoded.includes('\0')) return false
  }
  return true
}
