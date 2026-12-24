/**
 * 连接页与旧数据清理要的三条本机同源接口（设计文档 §5.9、§8、§11.1）。
 *
 * 浏览器只打当前这台 DSH 的同源路径，不直连中心域名；这里的类型是客户端
 * 本地声明的契约：
 *
 * - `GET /api/threadharbor.central.connect` → `{ ready, missing: [{ key, where }],
 *   listenPort?, tunnelUp?, managedTunnel?, tunnel?, command?, systemd?, launchd? }`
 * - `GET /api/threadharbor.central.tunnel` → `{ tunnelUp }`
 * - `POST /api/threadharbor.central.legacy-cleanup` → 成功即 2xx
 *
 * 三条都按「拿不到就说拿不到」处理：路由不存在（404）、应答不是约定形状、
 * JSON 读不出来，一律是 `unavailable`——页面据此显示「本机插件尚未提供…」
 * 并保留上一次读到的内容，不把失败伪装成「没有缺项」或「隧道不通」。
 *
 * 应答里不认识的字段一律丢掉；私钥正文、密码、共享令牌不在任何一条的字段
 * 里，页面也就无从显示它们。
 */

/** 本机同源的三条路径。 */
export const CONNECT_PATH = '/api/threadharbor.central.connect'
export const TUNNEL_PATH = '/api/threadharbor.central.tunnel'
export const LEGACY_CLEANUP_PATH = '/api/threadharbor.central.legacy-cleanup'

/** 缺项清单里的一项：`key` 是稳定的标识，`where` 是宿主给的去哪补（可选）。 */
export type ConnectMissingItem = {
  readonly key: string
  readonly where?: string
}

/** 连接页读到的一份连接信息。 */
export type ConnectInfo = {
  /** 各项都齐、中心已给出端口。 */
  readonly ready: boolean
  /** 还缺什么；齐了就是空数组。 */
  readonly missing: readonly ConnectMissingItem[]
  /** 中心分配给这台节点的端口。 */
  readonly listenPort?: number
  /** 最近一次心跳里中心记下的隧道探测结果。 */
  readonly tunnelUp?: boolean
  readonly managedTunnel?: boolean
  readonly tunnel?: {
    readonly state: 'off' | 'running' | 'backoff' | 'conflict'
    readonly attempts: number
    readonly lastExit?: string
    readonly conflict?: { readonly pid: number; readonly port: number }
  }
  /** 可复制的 `ssh -R` 长命令（前台循环）。 */
  readonly command?: string
  /** systemd 单元文本。 */
  readonly systemd?: string
  /** launchd plist 文本。 */
  readonly launchd?: string
}

/** 读连接信息的结果。 */
export type ConnectResult =
  | { readonly ok: true; readonly info: ConnectInfo }
  | { readonly ok: false; readonly kind: 'unavailable' }
  | { readonly ok: false; readonly kind: 'error'; readonly message: string }

/** 隧道探测的结果。 */
export type TunnelResult =
  | { readonly ok: true; readonly tunnelUp: boolean }
  | { readonly ok: false; readonly kind: 'unavailable' }
  | { readonly ok: false; readonly kind: 'error'; readonly message: string }

/** 删除旧登记簿的结果。 */
export type LegacyCleanupResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly kind: 'unavailable' }
  | { readonly ok: false; readonly kind: 'error'; readonly message: string }

/** 这三条接口用到的最小 fetch 面；接线层把浏览器的 fetch 适配成它。 */
export type CentralFetchInit = {
  readonly method?: string
  readonly credentials?: 'same-origin'
}

/** 一次请求的应答面。 */
export type CentralResponse = {
  readonly ok: boolean
  readonly status: number
  json(): Promise<unknown>
}

/** 发请求的那一面。 */
export type CentralFetch = (input: string, init?: CentralFetchInit) => Promise<CentralResponse>

/**
 * 读连接信息。
 * @param fetcher - 同源请求面。
 * @returns 成功时是解析过的连接信息；404、坏形状、读不出 JSON 都是
 * `unavailable`，其余失败带原因。
 */
export async function loadConnectInfo(fetcher: CentralFetch): Promise<ConnectResult> {
  const answered = await request(fetcher, CONNECT_PATH, 'GET')
  if (!answered.ok) return answered
  const info = parseConnectInfo(await jsonOf(answered.response))
  return info === undefined ? { ok: false, kind: 'unavailable' } : { ok: true, info }
}

/**
 * 读隧道探测结果（节点插件看的是自己最近一次心跳应答里的 `tunnelUp`）。
 * @param fetcher - 同源请求面。
 * @returns 通或不通；拿不到时是 `unavailable` 或带原因的 `error`，不猜成 false。
 */
export async function loadTunnelState(fetcher: CentralFetch): Promise<TunnelResult> {
  const answered = await request(fetcher, TUNNEL_PATH, 'GET')
  if (!answered.ok) return answered
  const body = await jsonOf(answered.response)
  const tunnelUp = isRecord(body) ? body['tunnelUp'] : undefined
  return typeof tunnelUp === 'boolean'
    ? { ok: true, tunnelUp }
    : { ok: false, kind: 'unavailable' }
}

/**
 * 请本机插件删除旧登记簿里的旧键（§11.1：用户点确认之后才删）。
 * @param fetcher - 同源请求面。
 * @returns 2xx 即成功；404 是接口还不存在。
 */
export async function requestLegacyCleanup(fetcher: CentralFetch): Promise<LegacyCleanupResult> {
  const answered = await request(fetcher, LEGACY_CLEANUP_PATH, 'POST')
  return answered.ok ? { ok: true } : answered
}

/** 连接页与旧数据清理读数据的口。 */
export type CentralPort = {
  connect(): Promise<ConnectResult>
  tunnel(): Promise<TunnelResult>
  /** 现在还留着哪些旧键。 */
  legacyKeys(): Promise<readonly string[]>
  legacyCleanup(): Promise<LegacyCleanupResult>
}

/**
 * 把三条接口与旧键读取装成连接页要的口。
 * @param fetcher - 同源请求面。
 * @param readLegacyKeys - 读设置槽与浏览器存储里还留着哪些旧键。
 * @returns 连接页与旧数据清理共用的口。
 */
export function createCentralPort(fetcher: CentralFetch, readLegacyKeys: () => Promise<readonly string[]>): CentralPort {
  return {
    connect: () => loadConnectInfo(fetcher),
    tunnel: () => loadTunnelState(fetcher),
    legacyKeys: readLegacyKeys,
    legacyCleanup: () => requestLegacyCleanup(fetcher),
  }
}

/** 一次请求：网络层失败与 HTTP 失败分开说。 */
async function request(
  fetcher: CentralFetch,
  path: string,
  method: 'GET' | 'POST',
): Promise<{ readonly ok: true; readonly response: CentralResponse } | { readonly ok: false; readonly kind: 'unavailable' } | { readonly ok: false; readonly kind: 'error'; readonly message: string }> {
  let response: CentralResponse
  try {
    response = await fetcher(path, { method, credentials: 'same-origin' })
  } catch (error: unknown) {
    return { ok: false, kind: 'error', message: error instanceof Error ? error.message : String(error) }
  }
  if (response.status === 404) return { ok: false, kind: 'unavailable' }
  if (!response.ok) return { ok: false, kind: 'error', message: `HTTP ${response.status}` }
  return { ok: true, response }
}

/** 应答正文；读不出 JSON 时按「没有正文」处理。 */
async function jsonOf(response: CentralResponse): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return undefined
  }
}

/** 按契约解析连接信息；不是约定形状就整个不认。 */
function parseConnectInfo(value: unknown): ConnectInfo | undefined {
  if (!isRecord(value)) return undefined
  const ready = value['ready']
  if (typeof ready !== 'boolean') return undefined
  const rawMissing = value['missing']
  if ((ready === false || rawMissing !== undefined) && !Array.isArray(rawMissing)) return undefined
  const missing: ConnectMissingItem[] = []
  for (const entry of Array.isArray(rawMissing) ? rawMissing as unknown[] : []) {
    if (!isRecord(entry)) continue
    const key = entry['key']
    if (typeof key !== 'string' || key === '') continue
    const where = entry['where']
    missing.push(typeof where === 'string' && where !== '' ? { key, where } : { key })
  }
  const listenPort = value['listenPort']
  const tunnelUp = value['tunnelUp']
  const managedTunnel = value['managedTunnel'] === true
  const tunnel = managedTunnel ? parseManagedTunnel(value['tunnel']) : undefined
  const command = value['command']
  const systemd = value['systemd']
  const launchd = value['launchd']
  return {
    ready,
    missing,
    ...(isPort(listenPort) ? { listenPort } : {}),
    ...(typeof tunnelUp === 'boolean' ? { tunnelUp } : {}),
    ...(managedTunnel ? { managedTunnel } : {}),
    ...(tunnel === undefined ? {} : { tunnel }),
    ...(!managedTunnel && isText(command) ? { command } : {}),
    ...(!managedTunnel && isText(systemd) ? { systemd } : {}),
    ...(!managedTunnel && isText(launchd) ? { launchd } : {}),
  }
}

function parseManagedTunnel(value: unknown): ConnectInfo['tunnel'] {
  if (!isRecord(value)) return undefined
  const { state, attempts, lastExit } = value
  if (state !== 'off' && state !== 'running' && state !== 'backoff' && state !== 'conflict') return undefined
  if (typeof attempts !== 'number' || !Number.isSafeInteger(attempts) || attempts < 0) return undefined
  const conflict = state === 'conflict' && isRecord(value['conflict']) ? value['conflict'] : undefined
  const pid = conflict?.['pid']
  const port = conflict?.['port']
  return {
    state, attempts,
    ...(isText(lastExit) ? { lastExit } : {}),
    ...(typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 1 && isPort(port) ? { conflict: { pid, port } } : {}),
  }
}

function isPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value !== ''
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
