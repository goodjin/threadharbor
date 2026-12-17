/**
 * The center process's configuration file (§12.1).
 *
 * One YAML file, owned by the operator, holding only facts that may live on disk:
 * the shared token, the loopback address, the public domain, the port range, the
 * ignore list, and the two TTLs. Node registrations and launch tokens never go near
 * it — the registry is memory-only (§4.3), so this file is the whole persistent
 * state of the process.
 *
 * Parsing is strict about the fields that decide routing and auth: a typo'd port
 * range would silently shrink the window nodes dial into, and a `publicHost` with a
 * scheme or a path would produce cookie exchanges nobody can use. Every problem is
 * collected in one pass and reported with the field name, so a broken file costs one
 * restart, not one per typo.
 *
 * The file's own permissions are NOT checked here: §12.1 asks for `0600` owned by
 * the service user, and that is an operator step the process cannot verify on a
 * file it may not own. The package README says so.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { checkGatewayPortOffset, DEFAULT_GATEWAY_PORT_OFFSET } from './gateway-ports.ts'

/** Every field the center reads, with the defaults §12.1 and §5.6 fix. */
export type CentralConfig = {
  /** Loopback address to listen on, as written in the file (`127.0.0.1:7090`). */
  readonly listen: string
  /** Host part of `listen`. Always a loopback name: the center never binds a public interface (§4.3). */
  readonly listenHost: string
  /** Port part of `listen`. */
  readonly listenPort: number
  /** Domain browsers and nginx use. Sent as `Host` when exchanging a cookie (§5.8). */
  readonly publicHost: string
  /** Observer/client bearer token: nodes/status and switch; can never register or heartbeat. */
  readonly sharedToken: string
  /** Per-node bearer tokens (nodeId → 1–2 tokens for rotation). register/heartbeat only accept this node's own token. */
  readonly nodeTokens: Readonly<Record<string, readonly string[]>>
  /** Inclusive lower bound of the loopback port range handed out to nodes. */
  readonly portBase: number
  /** Size of the window above `portBase`: `[portBase, portBase + portSpan)`. */
  readonly portSpan: number
  /** Node ids this process refuses to register; their ports are released (§5.6). */
  readonly ignoreNodeIds: readonly string[]
  /** JSON state file for nodeId → listenPort persistence; defaults next to the config file. */
  readonly portStateFile?: string
  /** How long a switch grant stays valid, in seconds (§5.8). */
  readonly switchGrantTtlSec: number
  /** How long the `th_slot` marker cookie stays valid, in seconds (§5.8). */
  readonly markerTtlSec: number
  /** Parent origins allowed to iframe /h/<id>/ when the request carries `embed=1`; empty = deny embedding. */
  readonly embedFrameAncestors: readonly string[]
  /** Opt-in: namespace DSH login cookies by node. Default false. */
  readonly cookieIsolation: boolean
  /** Browser web mode: legacy `/h/` paths (default) or per-node ports through the gateway. */
  readonly webMode?: 'path' | 'port'
  /** Loopback address for the second gateway listener; defaults to 127.0.0.1:7091. */
  readonly gatewayListen?: string
  /** Added to a node's tunnel port to get its public web port; default 10000. */
  readonly gatewayPortOffset?: number
  /** P1 static asset cache switch. Default true (only active in port mode). */
  readonly assetCacheEnabled: boolean
  /** Directory of the static asset cache (0700 dirs, 0600 files). */
  readonly assetCacheDir: string
  /** Total cache quota in bytes; default 256 MiB. */
  readonly assetCacheMaxBytes: number
  /** Per-object cache limit in bytes; default 32 MiB. */
  readonly assetCacheMaxObjectBytes: number
  /** Cache entry TTL in seconds; default 7 days. */
  readonly assetCacheTtlSec: number
  /** Warm download rate limit in bytes/sec; default 512 KiB/s. */
  readonly warmRateBytesPerSec: number
  /** Whole warm job timeout in ms; default 10 minutes. */
  readonly warmTimeoutMs: number
  /** Positive auth-probe cache TTL in seconds; default 300. */
  readonly cacheAuthCheckTtlSec: number
  /** Negative auth-probe cache TTL in seconds; default 10. */
  readonly cacheAuthCheckNegativeSec: number
}

/** The fields a missing one is fatal for; the rest fall back to the documented defaults. */
const REQUIRED_FIELDS = ['publicHost', 'sharedToken'] as const

/** Every field the file may carry. Anything else is a typo, not a comment. */
const KNOWN_FIELDS = new Set<string>([
  'listen',
  'publicHost',
  'sharedToken',
  'portBase',
  'portSpan',
  'ignoreNodeIds',
  'portStateFile',
  'switchGrantTtlSec',
  'markerTtlSec',
  'nodeTokens',
  'embedFrameAncestors',
  'cookieIsolation',
  'webMode',
  'gatewayListen',
  'gatewayPortOffset',
  'assetCacheEnabled',
  'assetCacheDir',
  'assetCacheMaxBytes',
  'assetCacheMaxObjectBytes',
  'assetCacheTtlSec',
  'warmRateBytesPerSec',
  'warmTimeoutMs',
  'cacheAuthCheckTtlSec',
  'cacheAuthCheckNegativeSec',
])

/** Defaults for the fields §12.1 shows but does not call mandatory. */
const DEFAULTS = {
  listen: '127.0.0.1:7090',
  portBase: 19000,
  portSpan: 1000,
  switchGrantTtlSec: 60,
  markerTtlSec: 604800,
  webMode: 'path',
  gatewayListen: '127.0.0.1:7091',
  gatewayPortOffset: DEFAULT_GATEWAY_PORT_OFFSET,
  assetCacheDir: '/var/lib/threadharbor/asset-cache',
  assetCacheMaxBytes: 256 * 1024 * 1024,
  assetCacheMaxObjectBytes: 32 * 1024 * 1024,
  assetCacheTtlSec: 7 * 24 * 60 * 60,
  warmRateBytesPerSec: 512 * 1024,
  warmTimeoutMs: 10 * 60 * 1000,
  cacheAuthCheckTtlSec: 300,
  cacheAuthCheckNegativeSec: 10,
} as const

/** Bounds for the numeric fields. `portSpan` is capped by the range size, not by uint16. */
const LIMITS = {
  portBase: { min: 1, max: 65535 },
  portSpan: { min: 1, max: 65535 },
  switchGrantTtlSec: { min: 1, max: 86400 },
  markerTtlSec: { min: 1, max: 63072000 },
  gatewayPortOffset: { min: 1, max: 65535 },
  assetCacheMaxBytes: { min: 1, max: 1_000_000_000_000 },
  assetCacheMaxObjectBytes: { min: 1, max: 1_000_000_000_000 },
  assetCacheTtlSec: { min: 1, max: 31_536_000 },
  warmRateBytesPerSec: { min: 1, max: 1_000_000_000 },
  warmTimeoutMs: { min: 1, max: 86_400_000 },
  cacheAuthCheckTtlSec: { min: 1, max: 86_400 },
  cacheAuthCheckNegativeSec: { min: 1, max: 86_400 },
} as const

/** Node id charset (§5.1): lowercase alphanumerics and hyphens, 1–63 characters. */
const NODE_ID_PATTERN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/

/** One problem found in the config file: which field, and what is wrong with it. */
export type ConfigProblem = {
  readonly field: string
  readonly message: string
}

/** Thrown before the server starts; carries every problem found in one pass. */
export class ConfigError extends Error {
  readonly problems: readonly ConfigProblem[]
  constructor(readonly path: string, problems: readonly ConfigProblem[]) {
    super(`${path}: ${problems.map(problem => `${problem.field}: ${problem.message}`).join('; ')}`)
    this.name = 'ConfigError'
    this.problems = problems
  }
}

/**
 * Read and validate the config file.
 *
 * @param path path passed on the command line
 * @throws {ConfigError} when the file is missing, unparseable, or fails a field check
 */
export function loadConfig(path: string): CentralConfig {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    throw new ConfigError(path, [{ field: 'file', message: `读不到配置文件（${readableError(error)}）` }])
  }

  let document: unknown
  try {
    document = parseYaml(text)
  } catch (error) {
    throw new ConfigError(path, [{ field: 'file', message: `YAML 解析失败：${readableError(error)}` }])
  }

  if (document === null || typeof document !== 'object' || Array.isArray(document)) {
    throw new ConfigError(path, [{ field: 'file', message: '顶层必须是键值映射' }])
  }

  const raw = document as Record<string, unknown>
  const problems: ConfigProblem[] = []

  for (const field of REQUIRED_FIELDS) {
    if (!isPresent(raw[field])) problems.push({ field, message: '必填字段缺失' })
  }
  for (const key of Object.keys(raw)) {
    if (key === 'allowEmbedding') continue
    if (!KNOWN_FIELDS.has(key)) problems.push({ field: key, message: '未知字段' })
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'allowEmbedding')) {
    problems.push({
      field: 'allowEmbedding',
      message: '字段已移除：请改用 embedFrameAncestors 白名单（空或省略 = 禁止嵌入）',
    })
  }

  const listen = parseListenField(raw.listen, 'listen', DEFAULTS.listen, problems)
  const gatewayListen = parseListenField(raw.gatewayListen, 'gatewayListen', DEFAULTS.gatewayListen, problems)
  const webMode = parseWebMode(raw.webMode, problems)
  const publicHost = parsePublicHost(raw.publicHost, problems)
  const sharedToken = parseSharedToken(raw.sharedToken, problems)
  const portBase = parseInteger(raw.portBase, 'portBase', DEFAULTS.portBase, problems)
  const portSpan = parseInteger(raw.portSpan, 'portSpan', DEFAULTS.portSpan, problems)
  if (portBase !== undefined && portSpan !== undefined && portBase + portSpan > 65536) {
    problems.push({ field: 'portSpan', message: `portBase + portSpan = ${portBase + portSpan}，超出可用端口上限 65536` })
  }
  const gatewayPortOffset = parseInteger(raw.gatewayPortOffset, 'gatewayPortOffset', DEFAULTS.gatewayPortOffset, problems)
  if (portBase !== undefined && portSpan !== undefined && gatewayPortOffset !== undefined) {
    const check = checkGatewayPortOffset(portBase, portSpan, gatewayPortOffset)
    if (!check.ok) problems.push({ field: 'gatewayPortOffset', message: check.message })
  }
  if (webMode === 'port' && listen !== undefined && gatewayListen !== undefined
    && listen.port === gatewayListen.port
    && canonicalLoopbackHost(listen.host) === canonicalLoopbackHost(gatewayListen.host)) {
    problems.push({ field: 'gatewayListen', message: '与 listen 使用同一个地址与端口' })
  }
  const switchGrantTtlSec = parseInteger(raw.switchGrantTtlSec, 'switchGrantTtlSec', DEFAULTS.switchGrantTtlSec, problems)
  const markerTtlSec = parseInteger(raw.markerTtlSec, 'markerTtlSec', DEFAULTS.markerTtlSec, problems)
  const ignoreNodeIds = parseIgnoreNodeIds(raw.ignoreNodeIds, problems)
  const portStateFile = parsePortStateFile(raw.portStateFile, path, problems)
  const nodeTokens = parseNodeTokens(raw.nodeTokens, problems)
  const embedFrameAncestors = parseEmbedFrameAncestors(raw.embedFrameAncestors, problems, publicHost)

  const cookieIsolation = parseBoolean(raw.cookieIsolation, 'cookieIsolation', problems)
  const assetCacheEnabled = parseBooleanWithDefault(raw.assetCacheEnabled, 'assetCacheEnabled', true, problems)
  const assetCacheDir = parseAssetCacheDir(raw.assetCacheDir, path, problems)
  const assetCacheMaxBytes = parseInteger(raw.assetCacheMaxBytes, 'assetCacheMaxBytes', DEFAULTS.assetCacheMaxBytes, problems)
  const assetCacheMaxObjectBytes = parseInteger(raw.assetCacheMaxObjectBytes, 'assetCacheMaxObjectBytes', DEFAULTS.assetCacheMaxObjectBytes, problems)
  const assetCacheTtlSec = parseInteger(raw.assetCacheTtlSec, 'assetCacheTtlSec', DEFAULTS.assetCacheTtlSec, problems)
  const warmRateBytesPerSec = parseInteger(raw.warmRateBytesPerSec, 'warmRateBytesPerSec', DEFAULTS.warmRateBytesPerSec, problems)
  const warmTimeoutMs = parseInteger(raw.warmTimeoutMs, 'warmTimeoutMs', DEFAULTS.warmTimeoutMs, problems)
  const cacheAuthCheckTtlSec = parseInteger(raw.cacheAuthCheckTtlSec, 'cacheAuthCheckTtlSec', DEFAULTS.cacheAuthCheckTtlSec, problems)
  const cacheAuthCheckNegativeSec = parseInteger(raw.cacheAuthCheckNegativeSec, 'cacheAuthCheckNegativeSec', DEFAULTS.cacheAuthCheckNegativeSec, problems)

  if (problems.length > 0) throw new ConfigError(path, problems)

  return {
    listen: listen!.text,
    listenHost: listen!.host,
    listenPort: listen!.port,
    publicHost: publicHost!,
    sharedToken: sharedToken!,
    portBase: portBase!,
    portSpan: portSpan!,
    ignoreNodeIds,
    portStateFile,
    nodeTokens,
    embedFrameAncestors,
    cookieIsolation,
    webMode: webMode!,
    gatewayListen: gatewayListen!.text,
    gatewayPortOffset: gatewayPortOffset!,
    switchGrantTtlSec: switchGrantTtlSec!,
    markerTtlSec: markerTtlSec!,
    assetCacheEnabled,
    assetCacheDir,
    assetCacheMaxBytes: assetCacheMaxBytes!,
    assetCacheMaxObjectBytes: assetCacheMaxObjectBytes!,
    assetCacheTtlSec: assetCacheTtlSec!,
    warmRateBytesPerSec: warmRateBytesPerSec!,
    warmTimeoutMs: warmTimeoutMs!,
    cacheAuthCheckTtlSec: cacheAuthCheckTtlSec!,
    cacheAuthCheckNegativeSec: cacheAuthCheckNegativeSec!,
  }
}

/** Distinguish "absent" from "present but null": both mean the default applies. */
function isPresent(value: unknown): boolean {
  return value !== undefined && value !== null
}

function readableError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * `127.0.0.1:7090`, host first. The host must be a loopback name: §4.3 says the
 * center listens on `127.0.0.1` and never on `0.0.0.0`, and a config that could
 * bind a public interface would put the control plane on the internet.
 */
function parseListenField(
  value: unknown,
  field: 'listen' | 'gatewayListen',
  fallback: string,
  problems: ConfigProblem[],
): { text: string; host: string; port: number } | undefined {
  if (!isPresent(value)) return splitListen(fallback)
  if (typeof value !== 'string') {
    problems.push({ field, message: '必须是字符串' })
    return undefined
  }
  const text = value.trim()
  const match = /^(\S+):(\d+)$/.exec(text)
  if (!match) {
    problems.push({ field, message: `必须写成 host:port，收到 ${JSON.stringify(value)}` })
    return undefined
  }
  const host = match[1]!
  const port = Number(match[2])
  if (port < 1 || port > 65535) {
    problems.push({ field, message: `端口 ${port} 不在 1～65535` })
    return undefined
  }
  if (!LOOPBACK_HOSTS.has(host.toLowerCase())) {
    problems.push({ field, message: `只能监听回环地址（127.0.0.1、::1、localhost），收到 ${JSON.stringify(host)}` })
    return undefined
  }
  return { text, host, port }
}

/** `webMode`: `path` (legacy /h/) or `port` (per-node port gateway). */
function parseWebMode(value: unknown, problems: ConfigProblem[]): 'path' | 'port' | undefined {
  if (!isPresent(value)) return DEFAULTS.webMode
  if (typeof value !== 'string') {
    problems.push({ field: 'webMode', message: '必须是字符串 path 或 port' })
    return undefined
  }
  const mode = value.trim()
  if (mode !== 'path' && mode !== 'port') {
    problems.push({ field: 'webMode', message: `只能是 path 或 port，收到 ${JSON.stringify(value)}` })
    return undefined
  }
  return mode
}

/** The loopback spellings `node:http` accepts. */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', '[::1]', 'localhost'])

function splitListen(text: string): { text: string; host: string; port: number } {
  const at = text.lastIndexOf(':')
  return { text, host: text.slice(0, at), port: Number(text.slice(at + 1)) }
}

/**
 * A bare domain: no scheme, no port, no path, no userinfo.
 *
 * It is interpolated into the `Host` header of the cookie exchange and into the
 * URLs the browser is redirected to, so anything but `[A-Za-z0-9.-]` is a
 * malformed command rather than a hostname.
 */
function parsePublicHost(value: unknown, problems: ConfigProblem[]): string | undefined {
  if (!isPresent(value)) return undefined
  if (typeof value !== 'string') {
    problems.push({ field: 'publicHost', message: '必须是字符串' })
    return undefined
  }
  const host = value.trim()
  if (host === '') {
    problems.push({ field: 'publicHost', message: '不能为空' })
    return undefined
  }
  if (!/^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(host)) {
    problems.push({ field: 'publicHost', message: `必须是纯域名，不带协议、端口或路径，收到 ${JSON.stringify(value)}` })
    return undefined
  }
  return host
}

/** Non-empty string. §9.1 asks for a cryptographically random value; that is an operator rule. */
function parseSharedToken(value: unknown, problems: ConfigProblem[]): string | undefined {
  if (!isPresent(value)) return undefined
  if (typeof value !== 'string') {
    problems.push({ field: 'sharedToken', message: '必须是字符串' })
    return undefined
  }
  if (value.trim() === '') {
    problems.push({ field: 'sharedToken', message: '不能为空' })
    return undefined
  }
  return value
}

function parseInteger(value: unknown, field: keyof typeof LIMITS, fallback: number, problems: ConfigProblem[]): number | undefined {
  if (!isPresent(value)) return fallback
  const limits = LIMITS[field]
  const asNumber = typeof value === 'number'
    ? value
    : typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : NaN
  if (!Number.isInteger(asNumber)) {
    problems.push({ field, message: '必须是整数' })
    return undefined
  }
  if (asNumber < limits.min || asNumber > limits.max) {
    problems.push({ field, message: `${asNumber} 不在 ${limits.min}～${limits.max}` })
    return undefined
  }
  return asNumber
}

/** Ids here must already satisfy the id charset; anything else is a typo worth failing on. */
function parseIgnoreNodeIds(value: unknown, problems: ConfigProblem[]): string[] {
  if (!isPresent(value)) return []
  if (!Array.isArray(value)) {
    problems.push({ field: 'ignoreNodeIds', message: '必须是字符串数组' })
    return []
  }
  const ids: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string') {
      problems.push({ field: 'ignoreNodeIds', message: `元素必须是字符串，收到 ${JSON.stringify(entry)}` })
      continue
    }
    if (!NODE_ID_PATTERN.test(entry)) {
      problems.push({ field: 'ignoreNodeIds', message: `${JSON.stringify(entry)} 不是合法的节点 id（小写字母、数字、连字符，最长 63）` })
      continue
    }
    if (!ids.includes(entry)) ids.push(entry)
  }
  return ids
}

/**
 * Where nodeId → listenPort mappings persist across center restarts. Defaults to
 * `central-ports.json` next to the config file; a missing or unreadable state
 * file never blocks startup (the server falls back to memory).
 */
function parsePortStateFile(value: unknown, configPath: string, problems: ConfigProblem[]): string {
  const base = dirname(configPath)
  if (!isPresent(value)) return resolve(base, 'central-ports.json')
  if (typeof value !== 'string') {
    problems.push({ field: 'portStateFile', message: '必须是文件路径字符串' })
    return resolve(base, 'central-ports.json')
  }
  const text = value.trim()
  if (text === '') {
    problems.push({ field: 'portStateFile', message: '不能为空' })
    return resolve(base, 'central-ports.json')
  }
  return resolve(base, text)
}

/** Per-node bearer tokens: a non-empty string or a 1–2 element array (rotation window). */
function parseNodeTokens(value: unknown, problems: ConfigProblem[]): Record<string, string[]> {
  if (!isPresent(value)) return {}
  if (typeof value !== 'object' || Array.isArray(value)) {
    problems.push({ field: 'nodeTokens', message: '必须是 nodeId → 令牌（或 1–2 个令牌数组）的映射' })
    return {}
  }
  const tokens: Record<string, string[]> = {}
  for (const [nodeId, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!NODE_ID_PATTERN.test(nodeId)) {
      problems.push({ field: 'nodeTokens', message: `${JSON.stringify(nodeId)} 不是合法的节点 id（小写字母、数字、连字符，最长 63）` })
      continue
    }
    const entries = Array.isArray(raw) ? raw : [raw]
    if (entries.length < 1 || entries.length > 2) {
      problems.push({ field: 'nodeTokens', message: `${nodeId} 必须给 1–2 个令牌` })
      continue
    }
    const parsed: string[] = []
    let ok = true
    for (const entry of entries) {
      if (typeof entry !== 'string') {
        problems.push({ field: 'nodeTokens', message: `${nodeId} 的令牌必须是字符串` })
        ok = false
        continue
      }
      const token = entry.trim()
      if (token === '') {
        problems.push({ field: 'nodeTokens', message: `${nodeId} 的令牌不能为空` })
        ok = false
        continue
      }
      parsed.push(token)
    }
    if (ok) tokens[nodeId] = parsed
  }
  return tokens
}

/** Loopback wildcard-port entries let desktop/platform pages on random ports be a parent origin. */
const LOOPBACK_WILDCARD = /^(https?):\/\/(127\.0\.0\.1|localhost|\[::1\]):\*$/i

/** Wildcard-port entries for the center's own public host (port mode node pages). */
const PUBLIC_HOST_WILDCARD = /^(https?):\/\/([A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?):\*$/i

/** Treat spelling aliases of the same loopback address as equal for conflict checks. */
function canonicalLoopbackHost(host: string): string {
  const lower = host.toLowerCase()
  if (lower === 'localhost' || lower === '127.0.0.1') return '127.0.0.1'
  if (lower === '[::1]' || lower === '::1') return '::1'
  return lower
}

/**
 * Parent origins allowed to frame node pages. Each entry is either a pure
 * http(s) origin, `'self'`, a loopback wildcard-port origin
 * (`http://127.0.0.1:*`, `http://localhost:*`, `http://[::1]:*`), or the
 * center public host with a wildcard port (`https://<publicHost>:*`) for
 * nested switching between node ports in port mode.
 */
function parseEmbedFrameAncestors(
  value: unknown,
  problems: ConfigProblem[],
  publicHost: string | undefined,
): string[] {
  if (!isPresent(value)) return []
  if (!Array.isArray(value)) {
    problems.push({ field: 'embedFrameAncestors', message: '必须是字符串数组' })
    return []
  }
  if (value.length > 32) {
    problems.push({ field: 'embedFrameAncestors', message: `最多 32 条，收到 ${value.length} 条` })
    return []
  }
  const entries: string[] = []
  for (const raw of value) {
    if (typeof raw !== 'string') {
      problems.push({ field: 'embedFrameAncestors', message: `元素必须是字符串，收到 ${JSON.stringify(raw)}` })
      continue
    }
    const text = raw.trim()
    if (text === '') {
      problems.push({ field: 'embedFrameAncestors', message: '不能为空' })
      continue
    }
    if (text === "'self'") {
      if (!entries.includes(text)) entries.push(text)
      continue
    }
    if (/[\s;'",]/.test(text)) {
      problems.push({ field: 'embedFrameAncestors', message: `${JSON.stringify(raw)} 含不允许的字符` })
      continue
    }
    if (LOOPBACK_WILDCARD.test(text)) {
      const match = LOOPBACK_WILDCARD.exec(text)!
      const normalized = `${match[1]!.toLowerCase()}://${match[2]!.toLowerCase()}:*`
      if (!entries.includes(normalized)) entries.push(normalized)
      continue
    }
    const hostWildcard = PUBLIC_HOST_WILDCARD.exec(text)
    if (hostWildcard !== null) {
      const scheme = hostWildcard[1]!.toLowerCase()
      const host = hostWildcard[2]!.toLowerCase()
      if (publicHost !== undefined && host === publicHost.toLowerCase()) {
        const normalized = `${scheme}://${host}:*`
        if (!entries.includes(normalized)) entries.push(normalized)
        continue
      }
      problems.push({
        field: 'embedFrameAncestors',
        message: `${JSON.stringify(raw)} 的通配端口只能用于回环地址或中心 publicHost`,
      })
      continue
    }
    let url: URL
    try {
      url = new URL(text)
    } catch {
      problems.push({ field: 'embedFrameAncestors', message: `${JSON.stringify(raw)} 必须是 http(s)://host[:port] 形式的纯 origin` })
      continue
    }
    if ((url.protocol !== 'http:' && url.protocol !== 'https:')
      || url.username !== '' || url.password !== ''
      || url.pathname !== '/' || url.search !== '' || url.hash !== ''
      || url.hostname.includes('*')) {
      problems.push({ field: 'embedFrameAncestors', message: `${JSON.stringify(raw)} 必须是 http(s)://host[:port] 形式的纯 origin（无路径、查询、用户信息）` })
      continue
    }
    if (!entries.includes(url.origin)) entries.push(url.origin)
  }
  return entries
}

/** Flags must be actual YAML booleans; quoted "false" must never enable a policy. */
function parseBoolean(value: unknown, field: string, problems: ConfigProblem[]): boolean {
  if (value === undefined) return false
  if (typeof value === 'boolean') return value
  problems.push({ field, message: '必须是布尔值' })
  return false
}

function parseBooleanWithDefault(
  value: unknown,
  field: string,
  fallback: boolean,
  problems: ConfigProblem[],
): boolean {
  if (!isPresent(value)) return fallback
  return parseBoolean(value, field, problems)
}

/** Asset cache directory: absolute or resolved against the config directory; empty/non-string rejected. */
function parseAssetCacheDir(value: unknown, configPath: string, problems: ConfigProblem[]): string {
  if (!isPresent(value)) return DEFAULTS.assetCacheDir
  if (typeof value !== 'string') {
    problems.push({ field: 'assetCacheDir', message: '必须是目录路径字符串' })
    return DEFAULTS.assetCacheDir
  }
  const text = value.trim()
  if (text === '') {
    problems.push({ field: 'assetCacheDir', message: '不能为空' })
    return DEFAULTS.assetCacheDir
  }
  return resolve(dirname(configPath), text)
}
