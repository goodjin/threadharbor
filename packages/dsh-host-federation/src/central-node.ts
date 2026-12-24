/**
 * 节点宿主插件：向中心登记、30 秒心跳，并把浏览器要的几件事代理过去。
 *
 * 浏览器只打本节点（设计 §5.9）：页面同源调用 `/api/threadharbor.central.*`，
 * 本进程加上共享令牌再请求中心。共享令牌与启动令牌都不进设置文档、不进
 * 浏览器；显示名与 SSH 事实反过来从现有设置槽的 `data` 里读——那是设置页
 * 写的地方（设计 §6.1）。
 *
 * 失败只记日志并按间隔重试：中心没起、令牌错、网络断，都不能拖垮 DSH。
 * 本步不删旧能力：ssh-deploy / tailscale / federation-sync / host-gateway 的
 * 组合行与路由原样保留，删除是下一步。
 */

import Schema from '@deepseek-ai/schemastery'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { HOST_STORE_ENTRY_ID } from './host-store-id.ts'
import {
  CENTRAL_CONNECT_PATH,
  CENTRAL_HEARTBEAT_INTERVAL_MS,
  CENTRAL_HEARTBEAT_PATH,
  CENTRAL_LEGACY_CLEANUP_PATH,
  CENTRAL_LEGACY_KEYS,
  CENTRAL_MACHINE_ID_KEY,
  CENTRAL_NODES_API_PATH,
  CENTRAL_NODES_PATH,
  CENTRAL_NODE_ID_PATTERN,
  CENTRAL_REGISTER_PATH,
  CENTRAL_SWITCH_API_PATH,
  CENTRAL_SWITCH_PATH,
  CENTRAL_SSH_KEY,
  CENTRAL_TITLE_KEY,
  CENTRAL_TITLE_PATH,
  CENTRAL_TUNNEL_PATH,
  hasRequiredSshFacts,
  isValidCentralTitle,
  parseCentralNodeRow,
  parseCentralSsh,
  validPort,
  type CentralConnectData,
  type CentralSshFacts,
  type CentralNodesResponse,
  type CentralSwitchResponse,
  type CentralWebMode,
  type ConnectMissing,
  type TunnelStatus,
} from './central-keys.ts'
import { computeMachineId } from './machine-id.ts'
import { SyncEngine, SyncEngineError } from './sync-engine.ts'
import { validateManagedSsh } from './managed-ssh.ts'
import { createTunnelSupervisor, type TunnelSupervisor } from './tunnel-supervisor.ts'
import {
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
  isValidSyncId,
  parseNonNegInt,
  parseSyncStartRequest,
} from './sync-types.ts'
import {
  LAUNCHD_PLIST_PATH,
  SYSTEMD_UNIT_PATH,
  launchdPlist,
  systemdUnit,
  tunnelCommand,
  type TunnelCommandFacts,
} from './central-command.ts'
import {
  FULL_UI_PAIR_PATH,
  HOST_ACCESS_ORIGIN_KEY,
  isLoopbackOrigin,
  normalizeAccessOrigin,
  originOfRequest,
} from './federation-keys.ts'

export const name = 'threadharbor-central-node'

/** webServer 挂同源路由；connection 过浏览器准入并铸启动令牌。 */
export const inject = ['webServer', 'connection']

/** 节点配置（设计 §6.2）：进程启动就要，且不能经设置通道进浏览器。 */
export type Config = {
  centralBaseUrl: string
  sharedToken: string
  nodeId: string
  dshPort?: number
  register?: boolean
  managedTunnel?: boolean
  managedTunnelSsh?: unknown
  /** Local sync backend toggle (default true; overview reports it as `enabled`). */
  readonly syncEnabled?: boolean
}

export const Config: Schema = Schema.object({
  centralBaseUrl: Schema.string().description('中心地址，只含协议、主机、端口，不含路径'),
  sharedToken: Schema.string().description('本节点的中心令牌（central.yml 的 nodeTokens[nodeId]；观察者填中心 sharedToken），只留在配置里'),
  nodeId: Schema.string().description('节点 id，匹配 ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
  dshPort: Schema.natural().min(1).max(65_535).description('本机 DSH 固定端口；不填则由 register 决定是否用实际监听端口'),
  register: Schema.boolean().description('无固定端口时，使用实际监听端口登记（默认不登记）'),
  managedTunnel: Schema.boolean().default(false).description('由插件维护 SSH 反向隧道（默认关）'),
  managedTunnelSsh: Schema.any().description('仅由可信宿主配置提供的 SSH 事实；不会从浏览器设置读取'),
  syncEnabled: Schema.boolean().default(true).description('本机“同步数据”后端开关（默认开）'),
})

const FETCH_TIMEOUT_MS = 8_000
const CONNECT_LIMIT_BYTES = 4 * 1024
const SWITCH_LIMIT_BYTES = 4 * 1024
const TITLE_LIMIT_BYTES = 1024

type Admission = { readonly peer: unknown } | { readonly rejection: 401 | 403 }

type ConnectionFace = {
  admit(req: IncomingMessage): Admission
  authenticatedUrl?(baseUrl: string): string | undefined
  /**
   * 部署声明的可信主机串。DSH 的 connection 上这是运行时字段（TS 里 private，
   * 但普通属性）；读不到就按设计 §6.3 标成「未能确认」，不假装通过。
   */
  trustedHosts?: readonly string[]
}

type SettingsFace = {
  describe(): Promise<unknown>
  mutate(ns: string, ops: readonly unknown[], expectedRevision?: number): Promise<unknown>
}

type WebServerFace = {
  readonly port?: number
  register(route: {
    readonly kind: 'exact'
    readonly path: string
    handler(req: IncomingMessage, res: ServerResponse, peer?: unknown): void | Promise<void>
  }): () => void
}

type DocSnapshot = {
  readonly data: Record<string, string>
  readonly revision: number | undefined
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

type CentralReply =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly status: number; readonly error?: string }

export type CentralNodeState = {
  readonly listenPort: number | undefined
  readonly tunnelUp: boolean | null
  readonly registrationError: string | undefined
  readonly lastHeartbeatAt: number | undefined
  readonly tunnel?: TunnelStatus
}

export type CentralNodeDeps = {
  readonly config: Config
  settings(): SettingsFace | undefined
  readonly connection: ConnectionFace
  listenPort?(): number | undefined
  /** Override supervision in registration tests without starting SSH. */
  readonly createTunnel?: typeof createTunnelSupervisor
  readonly fetch?: FetchLike
  readonly log?: (message: string) => void
  readonly now?: () => number
  readonly intervalMs?: number
  /** Test override for the snapshot root (`~/.dsh/threadharbor`). */
  readonly snapshotRoot?: string
  /** Optional separate fetch for sync RPCs; defaults to `fetch`. */
  readonly syncFetch?: FetchLike
}

export type CentralNodeRuntime = {
  /** 立刻登记一次并开始 30 秒心跳；返回停止函数。 */
  start(): () => void
  stop(): void
  /** 跑一轮（测试与重试都用它）。 */
  tick(): Promise<void>
  state(): CentralNodeState
  handleNodes(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void>
  handleSwitch(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void>
  handlePairUrl(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void>
  handleTunnel(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void>
  handleConnect(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void>
  handleLegacyCleanup(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void>
  handleTitle(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void>
  handleSyncOverview(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void>
  handleSyncStart(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void>
  handleSyncCancel(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void>
  handleSyncRetry(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void>
  handleSyncDelete(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void>
  handleSyncWorkspaces(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void>
  handleSyncFiles(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void>
  handleSyncMirror(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void>
  handleSyncMirrorRemove(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void>
  handleSyncSessions(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void>
  handleSyncSession(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void>
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/**
 * 建一个节点运行体。`apply` 用它接线，测试也直接用它——不经过 cordis 才能
 * 用假设置、假 connection 与短间隔把登记/心跳跑起来。
 */
export function createCentralNode(deps: CentralNodeDeps): CentralNodeRuntime {
  const config: Config = {
    ...deps.config,
    centralBaseUrl: normalizeBaseUrl(deps.config.centralBaseUrl),
    sharedToken: deps.config.sharedToken.trim(),
    nodeId: deps.config.nodeId.trim(),
  }
  const fetchImpl: FetchLike = deps.fetch ?? ((input, init) => fetch(input, init))
  const log = deps.log ?? say
  const now = deps.now ?? Date.now
  const intervalMs = deps.intervalMs ?? CENTRAL_HEARTBEAT_INTERVAL_MS
  const wantsRegister = config.dshPort !== undefined || config.register === true
  const managedTunnel = config.managedTunnel === true
  let tunnel: TunnelSupervisor | undefined
  let stopped = false
  let currentMachineId = computeMachineId()
  const syncFetch = deps.syncFetch ?? deps.fetch
  const syncEngine = new SyncEngine({
    config: {
      centralBaseUrl: config.centralBaseUrl,
      sharedToken: config.sharedToken,
      nodeId: config.nodeId,
    },
    machineId: () => currentMachineId,
    log: message => log(`sync: ${message}`),
    ...(deps.snapshotRoot === undefined ? {} : { snapshotRoot: deps.snapshotRoot }),
    ...(syncFetch === undefined ? {} : { fetch: syncFetch }),
    ...(deps.now === undefined ? {} : { now: deps.now }),
    ...(config.syncEnabled === undefined ? {} : { enabled: config.syncEnabled }),
  })

  let running = false
  let active = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let listenPort: number | undefined
  let tunnelUp: boolean | null = null
  let registeredToken: string | undefined
  let registeredTitle: string | undefined
  let registeredDshPort: number | undefined
  /** 未配置时只提示一次，避免每次心跳都刷同一条日志。 */
  let notedProblem: string | undefined
  let registrationError: string | undefined
  let lastHeartbeatAt: number | undefined
  let lastLoggedFailure: string | undefined

  function tunnelStatus(): TunnelStatus {
    return tunnel?.status() ?? { state: 'off', attempts: 0 }
  }

  function state(): CentralNodeState {
    return { listenPort, tunnelUp, registrationError, lastHeartbeatAt, ...(managedTunnel ? { tunnel: tunnelStatus() } : {}) }
  }

  function failure(message: string): void {
    if (lastLoggedFailure === message) return
    lastLoggedFailure = message
    log(message)
  }

  function success(message: string): void {
    lastLoggedFailure = undefined
    log(message)
  }

  function effectiveDshPort(): number | undefined {
    return validPort(config.dshPort ?? (wantsRegister ? deps.listenPort?.() : undefined))
  }

  function configProblem(dshPort: number | undefined): string | undefined {
    if (config.centralBaseUrl === '') return 'central-base-url-invalid'
    if (config.sharedToken === '') return 'shared-token-missing'
    if (config.nodeId === '') return 'node-id-missing'
    if (!CENTRAL_NODE_ID_PATTERN.test(config.nodeId)) return 'node-id-invalid'
    if (!wantsRegister) return managedTunnel ? 'managed-tunnel-needs-register' : 'observer-mode'
    if (dshPort === undefined) return config.dshPort === undefined ? 'dsh-port-unresolved' : 'dsh-port-invalid'
    return undefined
  }

  /**
   * 只看不做节点时也要能用：地址与共享令牌齐了，就能拉列表、申请切换。
   * 登记仍走 configProblem，缺 nodeId 或处于观察者模式时只跳过登记。
   */
  function proxyProblem(): string | undefined {
    if (config.centralBaseUrl === '') return 'central-base-url-invalid'
    if (config.sharedToken === '') return 'shared-token-missing'
    return undefined
  }

  /** 本进程的启动令牌：只从 connection 的带令牌入口取，不落盘。 */
  function launchToken(dshPort: number): string | undefined {
    const authenticatedUrl = deps.connection.authenticatedUrl
    if (authenticatedUrl === undefined) return undefined
    const raw = authenticatedUrl(`http://127.0.0.1:${dshPort}/`)
    if (raw === undefined) return undefined
    let url: URL
    try {
      url = new URL(raw)
    } catch {
      return undefined
    }
    const token = url.searchParams.get('token')
    return token === null || token === '' ? undefined : token
  }

  function titleOf(doc: DocSnapshot): string {
    const title = doc.data[CENTRAL_TITLE_KEY]?.trim()
    return title === undefined || title === '' ? config.nodeId : title.slice(0, 64)
  }

  function registrationBody(token: string, doc: DocSnapshot, dshPort: number, trustedSsh?: CentralSshFacts): Record<string, unknown> {
    const title = titleOf(doc)
    const ssh = managedTunnel ? trustedSsh ?? {} : parseCentralSsh(doc.data[CENTRAL_SSH_KEY])
    return {
      nodeId: config.nodeId,
      title,
      dshPort,
      launchToken: token,
      machineId: computeMachineId(doc.data[CENTRAL_MACHINE_ID_KEY]),
      ssh: {
        target: ssh.target ?? '',
        ...(ssh.port === undefined ? {} : { port: ssh.port }),
        user: ssh.user ?? '',
        ...(ssh.identityFile === undefined ? {} : { identityFile: ssh.identityFile }),
        ...(ssh.proxyJump === undefined ? {} : { proxyJump: ssh.proxyJump }),
      },
    }
  }

  async function central(method: 'GET' | 'POST', path: string, body?: unknown): Promise<CentralReply> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${config.sharedToken}`,
      accept: 'application/json',
    }
    if (body !== undefined) headers['content-type'] = 'application/json'
    try {
      const response = await fetchImpl(`${config.centralBaseUrl}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      })
      if (!response.ok) {
        const value: unknown = await response.json().catch(() => undefined)
        const error = isRecord(value) && typeof value['error'] === 'string' && value['error'] !== ''
          ? value['error']
          : undefined
        return { ok: false, status: response.status, ...(error === undefined ? {} : { error }) }
      }
      const value: unknown = await response.json().catch(() => undefined)
      return { ok: true, value }
    } catch {
      return { ok: false, status: 0 }
    }
  }

  function errorCodeOf(reply: Extract<CentralReply, { ok: false }>): string {
    // 中心在非 2xx 时回 `{"error":"..."}`；读不到就按状态码说。
    if (reply.status === 0) return 'central-unreachable'
    return reply.error ?? `http-${reply.status}`
  }

  async function register(token: string, doc: DocSnapshot, dshPort: number, trustedSsh?: CentralSshFacts): Promise<void> {
    const reply = await central('POST', CENTRAL_REGISTER_PATH, registrationBody(token, doc, dshPort, trustedSsh))
    if (!reply.ok) {
      const code = errorCodeOf(reply)
      registrationError = code
      failure(`register failed: ${code}`)
      return
    }
    const value = reply.value
    const port = isRecord(value) ? validPort(value['listenPort']) : undefined
    if (port === undefined) {
      registrationError = 'bad-register-response'
      failure('register failed: response has no listenPort')
      return
    }
    listenPort = port
    registrationError = undefined
    registeredToken = token
    registeredTitle = titleOf(doc)
    registeredDshPort = dshPort
    success(`registered with center as ${config.nodeId}, listen port ${port}, local DSH port ${dshPort}`)
  }

  /** Returns true when the center forgot this node and the caller should register now. */
  async function heartbeat(token: string): Promise<boolean> {
    const body: Record<string, unknown> = { nodeId: config.nodeId }
    if (token !== registeredToken) body['launchToken'] = token
    const reply = await central('POST', CENTRAL_HEARTBEAT_PATH, body)
    if (!reply.ok) {
      if (reply.status === 404) {
        // 中心重启后内存里没有这个 id；本轮立刻重新登记，启动令牌只在登记时送。
        listenPort = undefined
        registrationError = 'unknown-node'
        success('heartbeat says unknown-node — registering again now')
        return true
      }
      const code = errorCodeOf(reply)
      registrationError = code
      // 心跳失败不改 tunnelUp：设计 §8.5 不给「中心不可达」猜成 false。
      failure(`heartbeat failed: ${code}`)
      return false
    }
    const value = isRecord(reply.value) ? reply.value : {}
    listenPort = validPort(value['listenPort']) ?? listenPort
    tunnelUp = value['tunnelUp'] === true
    lastHeartbeatAt = now()
    registeredToken = token
    registrationError = undefined
    if (lastLoggedFailure !== undefined) success('heartbeat recovered')
    return false
  }

  async function reconcileTunnel(dshPort: number): Promise<void> {
    if (stopped || !managedTunnel) return
    if (listenPort === undefined || dshPort !== registeredDshPort) {
      await tunnel?.reconcile(undefined)
      return
    }
    const validated = await validateManagedSsh(config.managedTunnelSsh)
    if (stopped || listenPort === undefined || dshPort !== registeredDshPort) return
    if (!validated.ok) {
      registrationError = 'managed-tunnel-ssh-invalid'
      await tunnel?.reconcile(undefined)
      failure(`not starting tunnel: ${validated.error}`)
      return
    }
    const ssh = validated.ssh
    tunnel ??= (deps.createTunnel ?? createTunnelSupervisor)({ log, retry: () => { void tick() } })
    await tunnel.reconcile({ listenPort, dshPort, ssh })
  }

  async function tick(): Promise<void> {
    if (running || stopped) return
    running = true
    try {
      const dshPort = effectiveDshPort()
      const problem = configProblem(dshPort)
      if (problem !== undefined || dshPort === undefined) {
        tunnel?.reconcile(undefined)
        registrationError = problem
        if (notedProblem !== problem) {
          notedProblem = problem
          failure(problem === 'managed-tunnel-needs-register'
            ? 'not registering: managedTunnel needs register: true when dshPort is omitted'
            : problem === 'dsh-port-unresolved' ? 'not registering: waiting for the DSH listening port' : `not registering: ${problem}`)
        }
        return
      }
      notedProblem = undefined
      if (dshPort !== registeredDshPort) tunnel?.reconcile(undefined)
      const settings = deps.settings()
      if (settings === undefined) {
        failure('not registering: settings-unavailable')
        return
      }
      const doc = await readDoc(settings).catch(() => undefined)
      if (doc === undefined) {
        failure('not registering: settings-unreadable')
        return
      }
      const validated = managedTunnel ? await validateManagedSsh(config.managedTunnelSsh) : undefined
      if (stopped) return
      if (validated?.ok === false) {
        registrationError = 'managed-tunnel-ssh-invalid'
        await tunnel?.reconcile(undefined)
        failure(`not registering: ${validated.error}`)
        return
      }
      const trustedSsh = validated?.ssh
      currentMachineId = computeMachineId(doc.data[CENTRAL_MACHINE_ID_KEY])
      const token = launchToken(dshPort)
      if (token === undefined) {
        registrationError = 'launch-token-unavailable'
        failure('not registering: launch-token-unavailable')
        return
      }
      if (listenPort === undefined || dshPort !== registeredDshPort || titleOf(doc) !== registeredTitle) {
        await register(token, doc, dshPort, trustedSsh)
      } else if (await heartbeat(token)) {
        // 同一 tick 只补一次 register，避免中心异常时形成重试风暴。
        await register(token, doc, dshPort, trustedSsh)
      }
      await reconcileTunnel(dshPort)
    } catch (error) {
      failure(`tick failed: ${messageOf(error)}`)
    } finally {
      running = false
    }
  }

  function scheduleNext(): void {
    if (!active) return
    // Slight jitter so nodes do not heartbeat in lockstep after a center restart.
    const spread = Math.min(intervalMs * 0.2, 5_000)
    const jitter = Math.round((Math.random() - 0.5) * spread)
    timer = setTimeout(() => {
      timer = undefined
      if (!active) return
      void tick().finally(() => { scheduleNext() })
    }, Math.max(1, intervalMs + jitter))
  }

  function start(): () => void {
    stopped = false
    active = true
    void tick()
    scheduleNext()
    return stop
  }

  function stop(): void {
    stopped = true
    active = false
    tunnel?.dispose()
    tunnel = undefined
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    syncEngine.dispose()
  }

  /**
   * Only admitted browsers are answered; everything else is rejected as DSH does.
   * 0.3.0 的 webserver 已 authorize 并把可信 peer 作为 handler 第三参传入，
   * 直接用 { peer } 可绕开 cordis 4.2 对 connection.authentication 的守卫；
   * 0.2.2 没有第三参，回退 connection.admit(req)，行为不变。
   */
  function denied(req: IncomingMessage, res: ServerResponse, peer?: unknown): boolean {
    const admission = peer !== undefined ? { peer } : deps.connection.admit(req)
    if ('rejection' in admission) {
      res.writeHead(admission.rejection)
      res.end(admission.rejection === 401 ? 'unauthorized' : 'forbidden')
      return true
    }
    return false
  }

  async function handleNodes(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void> {
    if (denied(req, res, peer)) return
    const nodeProblem = proxyProblem()
    if (nodeProblem !== undefined) return json(res, 503, { error: 'central-not-configured', detail: nodeProblem })
    if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
    const reply = await central('GET', CENTRAL_NODES_API_PATH)
    if (!reply.ok) {
      return json(res, 502, { error: reply.status === 401 ? 'central-unauthorized' : 'central-unreachable' })
    }
    const raw = isRecord(reply.value) && Array.isArray(reply.value['nodes']) ? reply.value['nodes'] : []
    const nodes = raw.flatMap(item => {
      const row = parseCentralNodeRow(item)
      return row === undefined ? [] : [row]
    })
    const webMode = webModeOf(isRecord(reply.value) ? reply.value['webMode'] : undefined)
    const settings = deps.settings()
    const doc = settings === undefined ? undefined : await readDoc(settings).catch(() => undefined)
    currentMachineId = computeMachineId(doc?.data[CENTRAL_MACHINE_ID_KEY])
    const body: CentralNodesResponse = {
      nodes,
      pageNodeId: config.nodeId,
      centralBaseUrl: config.centralBaseUrl,
      ...(webMode === undefined ? {} : { webMode }),
      selfMachineId: currentMachineId,
    }
    return json(res, 200, body, true)
  }

  async function handleSwitch(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void> {
    if (denied(req, res, peer)) return
    const switchProblem = proxyProblem()
    if (switchProblem !== undefined) return json(res, 503, { error: 'central-not-configured', detail: switchProblem })
    if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
    const body = await readJson(req, SWITCH_LIMIT_BYTES)
    if (!body.ok) return json(res, body.status, { error: body.error })
    const nodeId = nonEmpty(body.value['nodeId'])
    if (nodeId === undefined) return json(res, 400, { error: 'bad-request' })
    // 中心 §5.8 口径是 fromNodeId/toNodeId：本机发起方在前，浏览器给的 nodeId 在后。
    const reply = await central('POST', CENTRAL_SWITCH_API_PATH, { fromNodeId: config.nodeId === '' ? 'local' : config.nodeId, toNodeId: nodeId })
    if (!reply.ok) return json(res, 502, { error: 'central-unreachable' })
    // 中心 §5.8 发的是 { grant, toNodeId, expiresAt }，port 模式另带 webMode/toWebPort：
    // 节点用它拼出浏览器要跳的地址。
    const issued = isRecord(reply.value) ? reply.value : undefined
    const grant = issued !== undefined && typeof issued['grant'] === 'string' ? issued['grant'] : undefined
    const target = issued !== undefined && typeof issued['toNodeId'] === 'string' ? issued['toNodeId'] : undefined
    if (grant === undefined || target === undefined) return json(res, 502, { error: 'central-bad-response' })
    const webMode = webModeOf(issued?.['webMode'])
    let answer: CentralSwitchResponse
    if (webMode === 'port') {
      const webPort = validPort(issued?.['toWebPort'])
      const base = config.centralBaseUrl === '' ? undefined : new URL(config.centralBaseUrl)
      if (webPort === undefined || base === undefined) return json(res, 502, { error: 'central-bad-response' })
      answer = { url: `${base.protocol}//${base.hostname}:${webPort}/?switch=${encodeURIComponent(grant)}` }
    } else {
      answer = { path: `/h/${encodeURIComponent(target)}/?switch=${encodeURIComponent(grant)}` }
    }
    // 应答只回 { path } 或 { url }：中心多给的字段不进浏览器。
    return json(res, 200, answer, true)
  }

  async function handleTunnel(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void> {
    if (denied(req, res, peer)) return
    const tunnelProblem = proxyProblem()
    if (tunnelProblem !== undefined) return json(res, 503, { error: 'central-not-configured', detail: tunnelProblem })
    if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
    return json(res, 200, { tunnelUp }, true)
  }

  async function handleConnect(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void> {
    if (denied(req, res, peer)) return
    if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
    const settings = deps.settings()
    const doc = settings === undefined ? undefined : await readDoc(settings).catch(() => undefined)
    const data = doc?.data ?? {}
    const missing: ConnectMissing[] = []
    const configWhere = 'profile 里该插件的 config，然后重启'
    if (config.centralBaseUrl === '') missing.push({ key: 'centralBaseUrl', where: configWhere })
    if (config.sharedToken === '') missing.push({ key: 'sharedToken', where: configWhere })
    if (config.nodeId === '') missing.push({ key: 'nodeId', where: configWhere })
    else if (!CENTRAL_NODE_ID_PATTERN.test(config.nodeId)) {
      missing.push({ key: 'nodeId', where: `${configWhere}（须匹配 ${CENTRAL_NODE_ID_PATTERN.source}）` })
    }
    const dshPort = effectiveDshPort()
    if (managedTunnel && !wantsRegister) {
      missing.push({ key: 'register', where: `${configWhere}：未填写 dshPort 时，managedTunnel 需要 register: true` })
    }
    if (wantsRegister && dshPort === undefined) {
      missing.push({ key: 'dshPort', where: config.dshPort === undefined ? '等待 DSH 宿主开始监听' : configWhere })
    }
    const title = data[CENTRAL_TITLE_KEY]?.trim()
    if (title === undefined || title === '') missing.push({ key: 'title', where: '设置页' })
    const ssh = parseCentralSsh(data[CENTRAL_SSH_KEY])
    if (managedTunnel) {
      const validated = await validateManagedSsh(config.managedTunnelSsh)
      if (!validated.ok) missing.push({ key: 'managedTunnelSsh', where: `${configWhere}: ${validated.error}` })
    } else {
      if (ssh.target === undefined) missing.push({ key: 'sshTarget', where: '设置页' })
      if (ssh.user === undefined) missing.push({ key: 'sshUser', where: '设置页' })
    }
    if (listenPort === undefined) {
      missing.push({
        key: 'listenPort',
        where: registrationError === undefined ? '先看登记错误（还没登记成功）' : `先看登记错误：${registrationError}`,
      })
    }
    const trust = trustedHostState()
    if (trust !== 'ok') {
      const host = centralHostname()
      missing.push({
        key: 'trustedHost',
        where: trust === 'unknown'
          ? `Connection 的 trustedHosts 或 DSH 启动参数（--trusted-host ${host ?? '<中心域名>'}），未能确认`
          : `Connection 的 trustedHosts 或 DSH 启动参数（--trusted-host ${host ?? '<中心域名>'}）`,
      })
    }
    const ready = missing.length === 0
    const result = {
      ready,
      missing,
      ...(listenPort === undefined ? {} : { listenPort }),
      tunnelUp,
      ...(managedTunnel ? { managedTunnel: true, tunnel: tunnelStatus() } : {}),
    } as { -readonly [K in keyof CentralConnectData]: CentralConnectData[K] }
    if (!managedTunnel && ready && listenPort !== undefined && dshPort !== undefined && hasRequiredSshFacts(ssh)) {
      const facts: TunnelCommandFacts = { listenPort, dshPort, ssh }
      result.command = tunnelCommand(facts)
      if (process.platform === 'linux') {
        result.systemd = { path: SYSTEMD_UNIT_PATH, content: systemdUnit(facts, runAsUser()) }
      } else if (process.platform === 'darwin') {
        result.launchd = { path: LAUNCHD_PLIST_PATH, content: launchdPlist(facts) }
      }
    }
    return json(res, 200, result, true)
  }

  async function handleLegacyCleanup(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void> {
    if (denied(req, res, peer)) return
    if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
    const settings = deps.settings()
    if (settings === undefined) return json(res, 503, { error: 'settings-unavailable' })
    const doc = await readDoc(settings).catch(() => undefined)
    if (doc === undefined) return json(res, 503, { error: 'settings-unreadable' })
    const present = CENTRAL_LEGACY_KEYS.filter(key => Object.prototype.hasOwnProperty.call(doc.data, key))
    if (present.length > 0) {
      try {
        await settings.mutate(
          HOST_STORE_ENTRY_ID,
          present.map(key => ({ op: 'unset', path: ['data', key] })),
          doc.revision,
        )
      } catch (error) {
        return json(res, 503, { error: 'settings-write-failed', detail: messageOf(error) })
      }
      success(`legacy keys removed after user confirmation: ${present.join(', ')}`)
    }
    return json(res, 200, { removed: present }, true)
  }

  async function handleTitle(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void> {
    if (denied(req, res, peer)) return
    if (req.method === 'GET') {
      const settings = deps.settings()
      if (settings === undefined) return json(res, 503, { error: 'settings-unavailable' })
      const doc = await readDoc(settings).catch(() => undefined)
      return json(res, 200, { title: doc?.data[CENTRAL_TITLE_KEY]?.trim() ?? '', nodeId: config.nodeId }, true)
    }
    if (req.method !== 'POST') return methodNotAllowed(res, 'GET, POST')
    const settings = deps.settings()
    if (settings === undefined) return json(res, 503, { error: 'settings-unavailable' })
    const body = await readJson(req, TITLE_LIMIT_BYTES)
    if (!body.ok) return json(res, body.status, { error: body.error })
    const rawTitle = body.value['title']
    const title = typeof rawTitle === 'string' ? rawTitle.trim() : ''
    if (!isValidCentralTitle(title)) return json(res, 400, { error: 'title-invalid' })
    const doc = await readDoc(settings).catch(() => undefined)
    if (doc === undefined) return json(res, 503, { error: 'settings-unreadable' })
    try {
      await settings.mutate(
        HOST_STORE_ENTRY_ID,
        [{ op: 'set', path: ['data', CENTRAL_TITLE_KEY], value: title }],
        doc.revision,
      )
    } catch (error) {
      return json(res, 503, { error: 'settings-write-failed', detail: messageOf(error) })
    }
    const nextDoc: DocSnapshot = {
      data: { ...doc.data, [CENTRAL_TITLE_KEY]: title },
      revision: doc.revision === undefined ? undefined : doc.revision + 1,
    }
    // 中心的心跳不带 title；重新登记同一 nodeId 会更新 title 并保留端口（设计 §5.2）。
    let synced = false
    const dshPort = effectiveDshPort()
    const token = dshPort === undefined ? undefined : launchToken(dshPort)
    if (!stopped && dshPort !== undefined && token !== undefined && configProblem(dshPort) === undefined) {
      const validated = managedTunnel ? await validateManagedSsh(config.managedTunnelSsh) : undefined
      if (!stopped && validated?.ok !== false) {
        await register(token, nextDoc, dshPort, validated?.ssh)
        await reconcileTunnel(dshPort)
      }
      synced = !stopped && validated?.ok !== false && listenPort !== undefined && registrationError === undefined
    }
    return json(res, 200, { title, synced }, true)
  }

  async function handlePairUrl(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void> {
    if (denied(req, res, peer)) return
    if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
    const settings = deps.settings()
    if (settings === undefined) return json(res, 503, { error: 'settings-unavailable' })
    const authenticatedUrl = deps.connection.authenticatedUrl
    if (authenticatedUrl === undefined) return json(res, 500, { error: 'authenticated-url-unavailable' })
    const doc = await readDoc(settings).catch(() => undefined)
    const configured = doc?.data[HOST_ACCESS_ORIGIN_KEY]
    const access = configured === undefined ? undefined : normalizeAccessOrigin(configured)
    const origin = access !== undefined && access.ok ? access.origin : originOfRequest(req.headers, socketEncrypted(req))
    if (origin === undefined) return json(res, 500, { error: 'origin-unknown' })
    const url = authenticatedUrl(`${origin}/`)
    if (url === undefined) return json(res, 500, { error: 'authenticated-url-unavailable' })
    // no-store: the URL carries the process token.
    return json(res, 200, { url, origin, loopback: isLoopbackOrigin(origin) }, true)
  }

  function centralHostname(): string | undefined {
    try {
      return new URL(config.centralBaseUrl).hostname
    } catch {
      return undefined
    }
  }

  /** 配置里的中心域名是否在本机 DSH 的 --trusted-host 里。 */
  function trustedHostState(): 'ok' | 'unknown' | 'missing' {
    const hosts = deps.connection.trustedHosts
    if (!Array.isArray(hosts)) return 'unknown'
    const host = centralHostname()
    if (host === undefined) return 'missing'
    let port = ''
    try {
      port = new URL(config.centralBaseUrl).port
    } catch {
      return 'missing'
    }
    const wanted = host.toLowerCase()
    const matched = hosts.some(raw => {
      const entry = raw.trim().toLowerCase()
      if (entry === '') return false
      if (entry === wanted) return true
      if (port !== '' && entry === `${wanted}:${port}`) return true
      return false
    })
    return matched ? 'ok' : 'missing'
  }

  const SYNC_BODY_LIMIT = 64 * 1024
  const SYNC_HOST_LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])

  /** Sync routes accept only loopback Host requests that did not pass through a proxy. */
  function isLocalSyncRequest(req: IncomingMessage): boolean {
    if (req.headers['x-forwarded-for'] !== undefined || req.headers['x-forwarded-host'] !== undefined) return false
    const host = req.headers.host
    if (typeof host !== 'string' || host === '') return false
    try {
      const url = new URL(`http://${host}`)
      return SYNC_HOST_LOOPBACK.has(url.hostname.toLowerCase())
    } catch {
      return false
    }
  }

  /**
   * Browser-origin gate for sync routes: a cross-site fetch is refused, and a
   * present Origin must match the loopback Host (scheme from the socket).
   * Requests without Origin (local curl / desktop shell) stay allowed after
   * the loopback Host check.
   */
  function syncOriginAllowed(req: IncomingMessage): boolean {
    const site = req.headers['sec-fetch-site']
    if (typeof site === 'string' && site.trim().toLowerCase() === 'cross-site') return false
    const origin = req.headers.origin
    if (origin === undefined) return true
    if (typeof origin !== 'string' || origin.trim() === '' || origin.trim().toLowerCase() === 'null') return false
    const host = req.headers.host
    if (typeof host !== 'string' || host === '') return false
    try {
      const url = new URL(origin)
      const expectedProtocol = socketEncrypted(req) ? 'https:' : 'http:'
      if (url.protocol !== expectedProtocol) return false
      return url.host.toLowerCase() === host.toLowerCase()
    } catch {
      return false
    }
  }

  function beginSync(req: IncomingMessage, res: ServerResponse, peer: unknown, method: 'GET' | 'POST'): boolean {
    if (denied(req, res, peer)) return false
    if (!isLocalSyncRequest(req)) {
      json(res, 403, { error: 'local-only' }, true)
      return false
    }
    if (!syncOriginAllowed(req)) {
      json(res, 403, { error: 'cross-origin' }, true)
      return false
    }
    if (req.method !== method) {
      methodNotAllowed(res, method)
      return false
    }
    return true
  }

  function syncFailed(res: ServerResponse, error: unknown): void {
    if (error instanceof SyncEngineError) return json(res, error.status, { error: error.code }, true)
    const code = isRecord(error) && typeof error['code'] === 'string' ? error['code'] : undefined
    if (code === 'bad-id' || code === 'bad-path' || code === 'symlink') return json(res, 400, { error: 'bad-request' }, true)
    return json(res, 500, { error: 'sync-failed' }, true)
  }

  async function syncBody(req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | undefined> {
    const body = await readJson(req, SYNC_BODY_LIMIT)
    if (!body.ok) {
      json(res, body.status, { error: body.error }, true)
      return undefined
    }
    return body.value
  }

  function queryOf(req: IncomingMessage): URLSearchParams {
    try {
      return new URL(req.url ?? '/', 'http://127.0.0.1').searchParams
    } catch {
      return new URLSearchParams()
    }
  }

  async function handleSyncOverview(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void> {
    if (!beginSync(req, res, peer, 'GET')) return
    try {
      return json(res, 200, await syncEngine.overview(), true)
    } catch (error) {
      return syncFailed(res, error)
    }
  }

  async function handleSyncStart(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void> {
    if (!beginSync(req, res, peer, 'POST')) return
    const body = await syncBody(req, res)
    if (body === undefined) return
    const request = parseSyncStartRequest(body)
    if (request === undefined) return json(res, 400, { error: 'bad-request' }, true)
    try {
      return json(res, 200, await syncEngine.start(request), true)
    } catch (error) {
      return syncFailed(res, error)
    }
  }

  async function handleSyncCancel(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void> {
    if (!beginSync(req, res, peer, 'POST')) return
    const body = await syncBody(req, res)
    if (body === undefined) return
    const nodeId = body['nodeId']
    if (!isValidSyncId(nodeId)) return json(res, 400, { error: 'bad-request' }, true)
    try {
      return json(res, 200, await syncEngine.cancel(nodeId), true)
    } catch (error) {
      return syncFailed(res, error)
    }
  }

  async function handleSyncRetry(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void> {
    if (!beginSync(req, res, peer, 'POST')) return
    const body = await syncBody(req, res)
    if (body === undefined) return
    const nodeId = body['nodeId']
    if (!isValidSyncId(nodeId)) return json(res, 400, { error: 'bad-request' }, true)
    try {
      return json(res, 200, await syncEngine.retry(nodeId), true)
    } catch (error) {
      return syncFailed(res, error)
    }
  }

  async function handleSyncDelete(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void> {
    if (!beginSync(req, res, peer, 'POST')) return
    const body = await syncBody(req, res)
    if (body === undefined) return
    const nodeId = body['nodeId']
    const what = body['what']
    const workspaceId = body['workspaceId']
    if (!isValidSyncId(nodeId) || (what !== 'snapshot' && what !== 'mirror' && what !== 'all')
      || (workspaceId !== undefined && !isValidSyncId(workspaceId))) {
      return json(res, 400, { error: 'bad-request' }, true)
    }
    try {
      return json(res, 200, await syncEngine.remove(nodeId, what, workspaceId), true)
    } catch (error) {
      return syncFailed(res, error)
    }
  }

  async function handleSyncWorkspaces(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void> {
    if (!beginSync(req, res, peer, 'GET')) return
    const nodeId = queryOf(req).get('nodeId')
    if (!isValidSyncId(nodeId)) return json(res, 400, { error: 'bad-request' }, true)
    try {
      return json(res, 200, await syncEngine.workspaces(nodeId), true)
    } catch (error) {
      return syncFailed(res, error)
    }
  }

  async function handleSyncFiles(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void> {
    if (!beginSync(req, res, peer, 'GET')) return
    const query = queryOf(req)
    const nodeId = query.get('nodeId')
    const workspaceId = query.get('workspaceId')
    if (!isValidSyncId(nodeId) || !isValidSyncId(workspaceId)) return json(res, 400, { error: 'bad-request' }, true)
    const offset = parseNonNegInt(query.get('offset'), 0)
    const limit = Math.max(1, parseNonNegInt(query.get('limit'), 100, 500))
    try {
      return json(res, 200, await syncEngine.files(nodeId, workspaceId, offset, limit), true)
    } catch (error) {
      return syncFailed(res, error)
    }
  }

  async function handleSyncMirror(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void> {
    if (!beginSync(req, res, peer, 'POST')) return
    const body = await syncBody(req, res)
    if (body === undefined) return
    const nodeId = body['nodeId']
    const workspaceId = body['workspaceId']
    if (!isValidSyncId(nodeId) || !isValidSyncId(workspaceId)) return json(res, 400, { error: 'bad-request' }, true)
    try {
      return json(res, 200, await syncEngine.mirror(nodeId, workspaceId), true)
    } catch (error) {
      return syncFailed(res, error)
    }
  }

  async function handleSyncMirrorRemove(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void> {
    if (!beginSync(req, res, peer, 'POST')) return
    const body = await syncBody(req, res)
    if (body === undefined) return
    const nodeId = body['nodeId']
    const workspaceId = body['workspaceId']
    if (!isValidSyncId(nodeId) || !isValidSyncId(workspaceId)) return json(res, 400, { error: 'bad-request' }, true)
    try {
      return json(res, 200, await syncEngine.remove(nodeId, 'mirror', workspaceId), true)
    } catch (error) {
      return syncFailed(res, error)
    }
  }

  async function handleSyncSessions(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void> {
    if (!beginSync(req, res, peer, 'GET')) return
    const query = queryOf(req)
    const nodeId = query.get('nodeId')
    if (!isValidSyncId(nodeId)) return json(res, 400, { error: 'bad-request' }, true)
    const offset = parseNonNegInt(query.get('offset'), 0)
    const limit = Math.max(1, parseNonNegInt(query.get('limit'), 100, 500))
    try {
      return json(res, 200, await syncEngine.sessions(nodeId, offset, limit), true)
    } catch (error) {
      return syncFailed(res, error)
    }
  }

  async function handleSyncSession(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void> {
    if (!beginSync(req, res, peer, 'GET')) return
    const query = queryOf(req)
    const nodeId = query.get('nodeId')
    const sessionId = query.get('sessionId')
    if (!isValidSyncId(nodeId) || !isValidSyncId(sessionId)) return json(res, 400, { error: 'bad-request' }, true)
    const offset = parseNonNegInt(query.get('offset'), 0)
    const limit = Math.max(1, parseNonNegInt(query.get('limit'), 50, 200))
    try {
      return json(res, 200, await syncEngine.session(nodeId, sessionId, offset, limit), true)
    } catch (error) {
      return syncFailed(res, error)
    }
  }

  return {
    start,
    stop,
    tick,
    state,
    handleNodes,
    handleSwitch,
    handleTunnel,
    handleConnect,
    handleLegacyCleanup,
    handleTitle,
    handlePairUrl,
    handleSyncOverview,
    handleSyncStart,
    handleSyncCancel,
    handleSyncRetry,
    handleSyncDelete,
    handleSyncWorkspaces,
    handleSyncFiles,
    handleSyncMirror,
    handleSyncMirrorRemove,
    handleSyncSessions,
    handleSyncSession,
  }
}

/** 挂载组合行：五条同源路由、设置槽绑定、登记与心跳。 */
export function apply(ctx: unknown, rawConfig?: unknown): void {
  const connection = connectionOf(ctx)
  const web = webServerOf(ctx)
  const effect = effectOf(ctx)
  const holder: { settings?: SettingsFace } = {}
  const runtime = createCentralNode({
    config: configOf(rawConfig),
    settings: () => holder.settings,
    connection,
    listenPort: () => web.port,
    log: say,
  })

  const routes = [
    { path: CENTRAL_NODES_PATH, handler: runtime.handleNodes },
    { path: CENTRAL_SWITCH_PATH, handler: runtime.handleSwitch },
    { path: CENTRAL_TUNNEL_PATH, handler: runtime.handleTunnel },
    { path: CENTRAL_CONNECT_PATH, handler: runtime.handleConnect },
    { path: CENTRAL_LEGACY_CLEANUP_PATH, handler: runtime.handleLegacyCleanup },
    { path: CENTRAL_TITLE_PATH, handler: runtime.handleTitle },
    { path: FULL_UI_PAIR_PATH, handler: runtime.handlePairUrl },
    { path: SYNC_OVERVIEW_PATH, handler: runtime.handleSyncOverview },
    { path: SYNC_START_PATH, handler: runtime.handleSyncStart },
    { path: SYNC_CANCEL_PATH, handler: runtime.handleSyncCancel },
    { path: SYNC_RETRY_PATH, handler: runtime.handleSyncRetry },
    { path: SYNC_DELETE_PATH, handler: runtime.handleSyncDelete },
    { path: SYNC_WORKSPACES_PATH, handler: runtime.handleSyncWorkspaces },
    { path: SYNC_FILES_PATH, handler: runtime.handleSyncFiles },
    { path: SYNC_MIRROR_PATH, handler: runtime.handleSyncMirror },
    { path: SYNC_MIRROR_REMOVE_PATH, handler: runtime.handleSyncMirrorRemove },
    { path: SYNC_SESSIONS_PATH, handler: runtime.handleSyncSessions },
    { path: SYNC_SESSION_PATH, handler: runtime.handleSyncSession },
  ] as const
  for (const route of routes) {
    effect(
      () => web.register({ kind: 'exact', path: route.path, handler: route.handler }),
      `threadharbor-central-node: ${route.path}`,
    )
  }

  bindSettings(ctx, face => {
    holder.settings = face
    void runtime.tick()
  })
  effect(() => runtime.start(), 'threadharbor-central-node: register and heartbeat')
  say('mounted: registers with the center, heartbeats every 30s, proxies the browser\'s same-origin calls')
}

function configOf(value: unknown): Config {
  const record = isRecord(value) ? value : {}
  const text = (key: string): string => {
    const entry = record[key]
    return typeof entry === 'string' ? entry : ''
  }
  const port = record['dshPort']
  const syncEnabled = record['syncEnabled']
  return {
    centralBaseUrl: normalizeBaseUrl(text('centralBaseUrl')),
    sharedToken: text('sharedToken'),
    nodeId: text('nodeId').trim(),
    ...(typeof port === 'number' ? { dshPort: port } : {}),
    ...(record['register'] === true ? { register: true } : {}),
    ...(record['managedTunnel'] === true ? { managedTunnel: true, managedTunnelSsh: record['managedTunnelSsh'] } : {}),
    ...(typeof syncEnabled === 'boolean' ? { syncEnabled } : {}),
  }
}

/** Center mode field: keep only the two known values; older centers omit it. */
function webModeOf(value: unknown): CentralWebMode | undefined {
  return value === 'path' || value === 'port' ? value : undefined
}

/** 中心地址只留协议/主机/端口；末尾斜杠与路径都丢掉（设计 §6.2）。 */
function normalizeBaseUrl(value: string): string {
  const trimmed = value.trim()
  if (trimmed === '') return ''
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
    return url.origin
  } catch {
    return ''
  }
}

/** Read the host-store document; undefined when the namespace is absent. */
async function readDoc(settings: SettingsFace): Promise<DocSnapshot | undefined> {
  const described: unknown = await settings.describe()
  const rows = Array.isArray(described)
    ? described
    : isRecord(described) && Array.isArray(described['namespaces'])
      ? described['namespaces']
      : []
  const view = rows.find(row => isRecord(row) && row['ns'] === HOST_STORE_ENTRY_ID)
  if (!isRecord(view)) return undefined
  const value = isRecord(view['value']) ? view['value'] : {}
  const data = isRecord(value['data']) ? value['data'] : {}
  const plain: Record<string, string> = {}
  for (const [key, entry] of Object.entries(data)) {
    if (typeof entry === 'string') plain[key] = entry
  }
  return {
    data: plain,
    revision: typeof view['revision'] === 'number' ? view['revision'] : undefined,
  }
}

async function readJson(req: IncomingMessage, limit: number): Promise<
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly status: 400 | 413; readonly error: string }
> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    total += (chunk as Buffer).length
    if (total > limit) return { ok: false, status: 413, error: 'body-too-large' }
    chunks.push(chunk as Buffer)
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!isRecord(parsed)) return { ok: false, status: 400, error: 'body-not-object' }
    return { ok: true, value: parsed }
  } catch {
    return { ok: false, status: 400, error: 'body-not-json' }
  }
}

function json(res: ServerResponse, status: number, body: unknown, noStore = false): void {
  const text = JSON.stringify(body)
  const headers: Record<string, string | number> = {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(text),
  }
  if (noStore) headers['cache-control'] = 'no-store'
  res.writeHead(status, headers)
  res.end(text)
}

function methodNotAllowed(res: ServerResponse, allow: string): void {
  res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8', allow })
  res.end('method not allowed')
}

function socketEncrypted(req: IncomingMessage): boolean {
  const socket = req.socket as { encrypted?: boolean }
  return socket.encrypted === true
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function runAsUser(): string | undefined {
  const user = process.env['USER'] ?? process.env['LOGNAME']
  return user === undefined || user === '' ? undefined : user
}

function connectionOf(ctx: unknown): ConnectionFace {
  if (!isRecord(ctx) || !isRecord(ctx['connection']) || typeof ctx['connection']['admit'] !== 'function') {
    throw new Error('threadharbor-central-node requires the host connection service')
  }
  const connection = ctx['connection'] as Record<string, unknown>
  const face: ConnectionFace = {
    admit: req => (connection['admit'] as (request: IncomingMessage) => Admission).call(connection, req),
  }
  if (typeof connection['authenticatedUrl'] === 'function') {
    face.authenticatedUrl = (baseUrl: string) => {
      try {
        const url = (connection['authenticatedUrl'] as (url: string) => unknown).call(connection, baseUrl)
        return typeof url === 'string' ? url : undefined
      } catch {
        return undefined
      }
    }
  } else {
    const viaEntryUrl = entryUrlResolver(ctx)
    if (viaEntryUrl !== undefined) face.authenticatedUrl = viaEntryUrl
  }
  if (Array.isArray(connection['trustedHosts'])) {
    face.trustedHosts = connection['trustedHosts'] as string[]
  }
  return face
}

/**
 * 0.3.0：connection 不再暴露 authenticatedUrl，进程令牌只由
 * dsh-host-authentication-token 经 webServer 的 webserver/entry-url 事件贡献。
 * 按官方 remote-connection 的规则挑同 origin+pathname、恰有一个非空 token 的条目。
 */
function entryUrlResolver(ctx: unknown): ((baseUrl: string) => string | undefined) | undefined {
  if (!isRecord(ctx) || typeof ctx['emit'] !== 'function' || ctx['webServer'] === undefined) return undefined
  const emit = ctx['emit'] as (thisArg: unknown, event: string, baseUrl: string, entries: unknown[]) => void
  const webServer = ctx['webServer']
  return baseUrl => {
    const entries: unknown[] = []
    try {
      emit.call(ctx, webServer, 'webserver/entry-url', baseUrl, entries)
    } catch {
      return undefined
    }
    return pickEntryTokenUrl(baseUrl, entries)
  }
}

function pickEntryTokenUrl(baseUrl: string, entries: readonly unknown[]): string | undefined {
  let base: URL
  try {
    base = new URL(baseUrl)
  } catch {
    return undefined
  }
  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry['url'] !== 'string') continue
    let candidate: URL
    try {
      candidate = new URL(entry['url'])
    } catch {
      continue
    }
    if (candidate.origin !== base.origin || candidate.pathname !== base.pathname) continue
    const tokens = candidate.searchParams.getAll('token').filter(token => token !== '')
    if (tokens.length === 1) return entry['url']
  }
  return undefined
}

function webServerOf(ctx: unknown): WebServerFace {
  if (!isRecord(ctx) || !isRecord(ctx['webServer']) || typeof ctx['webServer']['register'] !== 'function') {
    throw new Error('threadharbor-central-node requires the host web server')
  }
  return ctx['webServer'] as WebServerFace
}

function effectOf(ctx: unknown): (run: () => unknown, label?: string) => void {
  if (!isRecord(ctx) || typeof ctx['effect'] !== 'function') return run => { run() }
  const effect = ctx['effect'] as (run: () => unknown, label?: string) => void
  return (run, label) => { effect(run, label) }
}

function bindSettings(ctx: unknown, accept: (face: SettingsFace) => void): void {
  if (!isRecord(ctx) || typeof ctx['inject'] !== 'function') {
    say('settings service not reachable — registration and heartbeats stay closed')
    return
  }
  const inject = ctx['inject'] as (names: readonly string[], run: (child: unknown) => void) => void
  inject(['settings'], child => {
    if (!isRecord(child) || !isRecord(child['settings'])) {
      say('settings service did not arrive — registration and heartbeats stay closed')
      return
    }
    const service = child['settings'] as Record<string, unknown>
    if (typeof service['describe'] !== 'function' || typeof service['mutate'] !== 'function') {
      say('settings service lacks describe/mutate — registration and heartbeats stay closed')
      return
    }
    const describe = service['describe'] as () => Promise<unknown>
    const mutate = service['mutate'] as (ns: string, ops: readonly unknown[], revision?: number) => Promise<unknown>
    accept({
      describe: () => describe.call(service),
      mutate: (ns, ops, revision) => mutate.call(service, ns, ops, revision),
    })
  })
}

function say(message: string): void {
  process.stderr.write(`[threadharbor] central-node: ${message}\n`)
}
