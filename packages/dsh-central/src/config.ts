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
import { parse as parseYaml } from 'yaml'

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
  /** Bearer token every control endpoint compares against (§5.1). */
  readonly sharedToken: string
  /** Inclusive lower bound of the loopback port range handed out to nodes. */
  readonly portBase: number
  /** Size of the window above `portBase`: `[portBase, portBase + portSpan)`. */
  readonly portSpan: number
  /** Node ids this process refuses to register; their ports are released (§5.6). */
  readonly ignoreNodeIds: readonly string[]
  /** How long a switch grant stays valid, in seconds (§5.8). */
  readonly switchGrantTtlSec: number
  /** How long the `th_slot` marker cookie stays valid, in seconds (§5.8). */
  readonly markerTtlSec: number
  /** Opt-in: relax anti-framing headers and allow cross-site cookies for node routes only. Default false. */
  readonly allowEmbedding: boolean
  /** Opt-in: namespace DSH login cookies by node. Default false. */
  readonly cookieIsolation: boolean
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
  'switchGrantTtlSec',
  'markerTtlSec',
  'allowEmbedding',
  'cookieIsolation',
])

/** Defaults for the fields §12.1 shows but does not call mandatory. */
const DEFAULTS = {
  listen: '127.0.0.1:7090',
  portBase: 19000,
  portSpan: 1000,
  switchGrantTtlSec: 60,
  markerTtlSec: 604800,
} as const

/** Bounds for the numeric fields. `portSpan` is capped by the range size, not by uint16. */
const LIMITS = {
  portBase: { min: 1, max: 65535 },
  portSpan: { min: 1, max: 65535 },
  switchGrantTtlSec: { min: 1, max: 86400 },
  markerTtlSec: { min: 1, max: 63072000 },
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
    if (!KNOWN_FIELDS.has(key)) problems.push({ field: key, message: '未知字段' })
  }

  const listen = parseListen(raw.listen, problems)
  const publicHost = parsePublicHost(raw.publicHost, problems)
  const sharedToken = parseSharedToken(raw.sharedToken, problems)
  const portBase = parseInteger(raw.portBase, 'portBase', DEFAULTS.portBase, problems)
  const portSpan = parseInteger(raw.portSpan, 'portSpan', DEFAULTS.portSpan, problems)
  if (portBase !== undefined && portSpan !== undefined && portBase + portSpan > 65536) {
    problems.push({ field: 'portSpan', message: `portBase + portSpan = ${portBase + portSpan}，超出可用端口上限 65536` })
  }
  const switchGrantTtlSec = parseInteger(raw.switchGrantTtlSec, 'switchGrantTtlSec', DEFAULTS.switchGrantTtlSec, problems)
  const markerTtlSec = parseInteger(raw.markerTtlSec, 'markerTtlSec', DEFAULTS.markerTtlSec, problems)
  const ignoreNodeIds = parseIgnoreNodeIds(raw.ignoreNodeIds, problems)

  const allowEmbedding = parseBoolean(raw.allowEmbedding, 'allowEmbedding', problems)
  const cookieIsolation = parseBoolean(raw.cookieIsolation, 'cookieIsolation', problems)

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
    allowEmbedding,
    cookieIsolation,
    switchGrantTtlSec: switchGrantTtlSec!,
    markerTtlSec: markerTtlSec!,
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
function parseListen(value: unknown, problems: ConfigProblem[]): { text: string; host: string; port: number } | undefined {
  if (!isPresent(value)) return splitListen(DEFAULTS.listen)
  if (typeof value !== 'string') {
    problems.push({ field: 'listen', message: '必须是字符串' })
    return undefined
  }
  const text = value.trim()
  const match = /^(\S+):(\d+)$/.exec(text)
  if (!match) {
    problems.push({ field: 'listen', message: `必须写成 host:port，收到 ${JSON.stringify(value)}` })
    return undefined
  }
  const host = match[1]!
  const port = Number(match[2])
  if (port < 1 || port > 65535) {
    problems.push({ field: 'listen', message: `端口 ${port} 不在 1～65535` })
    return undefined
  }
  if (!LOOPBACK_HOSTS.has(host.toLowerCase())) {
    problems.push({ field: 'listen', message: `只能监听回环地址（127.0.0.1、::1、localhost），收到 ${JSON.stringify(host)}` })
    return undefined
  }
  return { text, host, port }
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

/** Flags must be actual YAML booleans; quoted "false" must never enable a policy. */
function parseBoolean(value: unknown, field: string, problems: ConfigProblem[]): boolean {
  if (value === undefined) return false
  if (typeof value === 'boolean') return value
  problems.push({ field, message: '必须是布尔值' })
  return false
}
