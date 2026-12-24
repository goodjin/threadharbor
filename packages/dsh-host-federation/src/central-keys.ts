/**
 * 中心节点插件的线上词表与页面数据形状：同源路由、中心接口路径、设置槽里
 * 的键、旧键清单、连接页的缺项与命令输入。
 *
 * 单独一个模块的理由：浏览器 bundle 从包根入口 import，行为入口
 * （`./central-node`）拖着 `node:http` 与网络调用，绝不能顺着根入口进浏览器。
 * 这里只有纯字符串、纯类型与不碰 I/O 的解析/拼装。
 */

/** 节点浏览器插件的同源路径（挂在节点自己的 DSH 上，不是中心上）。 */
export const CENTRAL_NODES_PATH = '/api/threadharbor.central.nodes'
export const CENTRAL_SWITCH_PATH = '/api/threadharbor.central.switch'
export const CENTRAL_TITLE_PATH = '/api/threadharbor.central.title'
export const CENTRAL_TUNNEL_PATH = '/api/threadharbor.central.tunnel'
export const CENTRAL_CONNECT_PATH = '/api/threadharbor.central.connect'
export const CENTRAL_LEGACY_CLEANUP_PATH = '/api/threadharbor.central.legacy-cleanup'

/** 中心服务上的控制接口（见设计 §5）。 */
export const CENTRAL_REGISTER_PATH = '/central/v1/register'
export const CENTRAL_HEARTBEAT_PATH = '/central/v1/heartbeat'
export const CENTRAL_NODES_API_PATH = '/central/v1/nodes'
export const CENTRAL_SWITCH_API_PATH = '/central/v1/switch'

/** 心跳间隔固定 30 秒；失败按同一间隔重试。 */
export const CENTRAL_HEARTBEAT_INTERVAL_MS = 30_000

/** 节点 id 的字符集（设计 §5.1，比现有 isValidHostId 更严）。 */
export const CENTRAL_NODE_ID_PATTERN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/

/** 设置槽 data 里的显示名：改名后立即重新登记，中心列表即刷新。 */
export const CENTRAL_TITLE_KEY = 'dsh.central.title'

/** 设置槽 data 里的可选机器指纹覆盖（应对 VM/容器克隆；哈希后上报）。 */
export const CENTRAL_MACHINE_ID_KEY = 'dsh.central.machineId'

/** 名称上限：1–64 个 Unicode 码位，不含控制字符（与中心登记校验对齐）。 */
export const CENTRAL_TITLE_MAX_CODE_POINTS = 64

/** 校验节点显示名：1–64 码位、无控制字符（C0/C1/DEL）。 */
export function isValidCentralTitle(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const length = [...value].length
  return length >= 1 && length <= CENTRAL_TITLE_MAX_CODE_POINTS && !/[\u0000-\u001f\u007f-\u009f]/.test(value)
}

/** 设置槽 data 里的 SSH 事实（JSON）：只存路径，不存私钥正文与密码。 */
export const CENTRAL_SSH_KEY = 'dsh.central.ssh'

/**
 * 「旧的主机登记还在」要删的键（设计 §11.1）。
 *
 * `dsh.host.accessOrigin` 不在名单里：手机配对还在用它。
 */
export const CENTRAL_LEGACY_KEYS = [
  'dsh.host.registry',
  'dsh.host.identity',
  'dsh.host.self',
  'dsh.tailscale.peers',
  'dsh.tailscale.refresh',
  'dsh.tailscale.refreshed',
  'dsh.tailscale.error',
] as const

export type CentralLegacyKey = (typeof CENTRAL_LEGACY_KEYS)[number]

/** 连接页要填的 SSH 事实；字段与设计 §5.2 的登记 body 一致。 */
export type CentralSshFacts = {
  /** 节点拨过去的主机名或 IP。 */
  readonly target: string
  /** SSH 端口；缺省 22。 */
  readonly port?: number
  /** SSH 用户。 */
  readonly user: string
  /** 节点上的私钥路径；不填则命令里不写 `-i`。 */
  readonly identityFile?: string
  /** `ssh -J` 的参数，原样放进命令。 */
  readonly proxyJump?: string
}

/** 两个 `{ key, where }` 缺项里的 key：设置页与 profile 各补各的。 */
export type ConnectMissingKey =
  | 'centralBaseUrl'
  | 'sharedToken'
  | 'nodeId'
  | 'dshPort'
  | 'register'
  | 'managedTunnelSsh'
  | 'title'
  | 'sshTarget'
  | 'sshUser'
  | 'listenPort'
  | 'trustedHost'

export type ConnectMissing = {
  readonly key: ConnectMissingKey
  readonly where: string
}

export type TunnelStatus = {
  readonly state: 'off' | 'running' | 'backoff' | 'conflict'
  readonly attempts: number
  readonly lastExit?: string
  readonly conflict?: { readonly pid: number; readonly port: number }
}

/** 连接页应答：字段按设计 §8.1–§8.4，缺项不猜、命令只在齐了才给。 */
export type CentralConnectData = {
  readonly ready: boolean
  readonly missing: readonly ConnectMissing[]
  readonly listenPort?: number
  readonly tunnelUp?: boolean | null
  readonly managedTunnel?: boolean
  readonly tunnel?: TunnelStatus
  readonly command?: string
  readonly systemd?: { readonly path: string; readonly content: string }
  readonly launchd?: { readonly path: string; readonly content: string }
}

/** 节点列表里的一行：只保留设计 §5.4 列的字段，中心多给的都删掉。 */
export type CentralNodeRow = {
  readonly nodeId: string
  readonly title: string
  readonly online: boolean
  readonly tunnelUp: boolean
  readonly lastHeartbeatAt: number | null
  /** Hashed machine fingerprint; omitted by older nodes/centers. */
  readonly machineId?: string
  /** Public HTTPS port for the multi-port gateway; omitted by older centers or in path mode. */
  readonly webPort?: number
}

/** Center web serving mode: legacy `/h/` path mode (default) or per-node public port. */
export type CentralWebMode = 'path' | 'port'

/** 节点列表同源应答。 */
export type CentralNodesResponse = {
  readonly nodes: readonly CentralNodeRow[]
  readonly pageNodeId: string
  /** Public HTTP(S) origin only; never expose the node credentials. */
  readonly centralBaseUrl: string
  /** Center serving mode; omitted by older centers (clients fall back to path mode). */
  readonly webMode?: CentralWebMode
  /** This host's hashed machine fingerprint (including observer pages). */
  readonly selfMachineId?: string
}

/** Browser switch answer: legacy relative `/h/` path, or the validated port-mode URL. */
export type CentralSwitchResponse =
  | { readonly path: string }
  | { readonly url: string }

/** 从设置文档里解析 SSH 事实；坏 JSON 或非字符串字段一律当没填。 */
export function parseCentralSsh(value: string | undefined): Partial<CentralSshFacts> {
  if (value === undefined || value.trim() === '') return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return {}
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
  const record = parsed as Record<string, unknown>
  const target = nonEmpty(record['target'])
  const user = nonEmpty(record['user'])
  const port = typeof record['port'] === 'number' && Number.isInteger(record['port']) && record['port'] > 0 && record['port'] <= 65_535
    ? record['port']
    : undefined
  const identityFile = nonEmpty(record['identityFile'])
  const proxyJump = nonEmpty(record['proxyJump'])
  return {
    ...(target === undefined ? {} : { target }),
    ...(user === undefined ? {} : { user }),
    ...(port === undefined ? {} : { port }),
    ...(identityFile === undefined ? {} : { identityFile }),
    ...(proxyJump === undefined ? {} : { proxyJump }),
  }
}

/** 删掉中心应答里不认识的字段；形状不对的行整行丢掉。 */
export function parseCentralNodeRow(value: unknown): CentralNodeRow | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  const nodeId = nonEmpty(record['nodeId'])
  if (nodeId === undefined) return undefined
  const title = typeof record['title'] === 'string' ? record['title'] : nodeId
  const online = record['online'] === true
  const tunnelUp = record['tunnelUp'] === true
  const lastHeartbeatAt = typeof record['lastHeartbeatAt'] === 'number' && Number.isFinite(record['lastHeartbeatAt'])
    ? record['lastHeartbeatAt']
    : null
  const machineId = nonEmpty(record['machineId'])
  const webPort = validPort(record['webPort'])
  return {
    nodeId,
    title,
    online,
    tunnelUp,
    lastHeartbeatAt,
    ...(machineId === undefined ? {} : { machineId }),
    ...(webPort === undefined ? {} : { webPort }),
  }
}

/** Optional positive port field: absent or malformed values are dropped. */
export function validPort(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65_535 ? value : undefined
}

/**
 * 设置页/连接页写的 SSH 事实是否齐到能登记。
 * 中心要求 `ssh.target` 与 `ssh.user`，缺一个登记会被 400 拒掉。
 */
export function hasRequiredSshFacts(facts: Partial<CentralSshFacts>): facts is CentralSshFacts {
  return facts.target !== undefined && facts.user !== undefined
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

// Local sync route vocabulary lives in sync-types (pure); re-export here so the
// central-node route table and the browser share the same constants.
export {
  SYNC_CANCEL_PATH,
  SYNC_DELETE_PATH,
  SYNC_FILES_PATH,
  SYNC_MIRROR_PATH,
  SYNC_MIRROR_REMOVE_PATH,
  SYNC_OVERVIEW_PATH,
  SYNC_RETRY_PATH,
  SYNC_SESSION_PATH,
  SYNC_SESSIONS_PATH,
  SYNC_START_PATH,
  SYNC_WORKSPACES_PATH,
} from './sync-types.ts'
