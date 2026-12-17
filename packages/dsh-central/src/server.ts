/**
 * The HTTP server: every control endpoint, in one request handler (§5.1–§5.5).
 *
 * One listening port carries the register, heartbeat, nodes, health, and status
 * endpoints, plus the `/h/` prefix (§5.7) and the switch grant endpoint (§5.8).
 * Each handler is small and returns a `Response`; the routing table at the bottom
 * decides which one runs. Everything that leaves the process — JSON or HTML — is
 * built by the modules this file composes, so the rules about tokens, ports, and
 * no-store headers live in one place each.
 *
 * The forwarding handlers are the only place where two things the browser sends
 * matter that are not part of the control plane: its `Cookie` header (passed to the
 * node untouched, §5.7) and the path-limited `th_slot` marker (§5.8). A request that
 * carries neither a valid marker nor a fresh switch grant never reaches a node.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http'
import type { Duplex } from 'node:stream'
import type { CentralConfig } from './config.ts'
import { constantTimeEquals, isValidNodeId, NodeRegistry, publicSshFacts, type NodeRecord } from './registry.ts'
import { probeLoopbackPort, probePortFree } from './tunnel.ts'
import { renderStatusPage, statusRow, type StatusPageData } from './status-page.ts'
import { HEARTBEAT_INTERVAL_SEC, MARKER_COOKIE_NAME, OFFLINE_AFTER_SEC, SWITCH_QUERY } from './constants.ts'
import { nodeSetCookie, upstreamCookie } from './forward-policy.ts'
import { forwardHttp, forwardUpgrade, type RefreshOutcome } from './forward.ts'
import { PortGateway } from './gateway.ts'
import { DEFAULT_GATEWAY_PORT_OFFSET, publicPortOf } from './gateway-ports.ts'
import { AssetCache } from './asset-cache.ts'
import { CacheAuthChecker } from './cache-auth.ts'
import { WarmManager, isWarmNodeId } from './warm.ts'
import { FORWARD_PREFIX, parseForwardRequest } from './rewrite.ts'
import {
  cookieHeaderFromSetCookie,
  exchangeCookie,
  MarkerSigner,
  mergeCookieHeader,
  parseCookieHeader,
  SwitchGrants,
} from './switch.ts'
import {
  BodyTooLargeError,
  bearerToken,
  isLoopback,
  parseJsonBody,
  readBody,
  sendError,
  sendJson,
} from './http.ts'

/** The control paths this process answers. `/h/` is handled separately (§5.7). */
const ROUTED_PATHS = new Set([
  '/central/v1/register',
  '/central/v1/heartbeat',
  '/central/v1/nodes',
  '/central/v1/switch',
  '/central/v1/health',
  '/central/v1/status',
  '/central/v1/warm',
  '/central/v1/warm/status',
  '/central/v1/warm/cancel',
  '/central/',
])

/** The verb each routed path answers. A routed path hit with another verb is a client bug (405). */
const EXPECTED_METHOD: Readonly<Record<string, string>> = {
  '/central/v1/register': 'POST',
  '/central/v1/heartbeat': 'POST',
  '/central/v1/nodes': 'GET',
  '/central/v1/switch': 'POST',
  '/central/v1/health': 'GET',
  '/central/v1/status': 'GET',
  '/central/v1/warm': 'POST',
  '/central/v1/warm/status': 'GET',
  '/central/v1/warm/cancel': 'POST',
  '/central/': 'GET',
}

/** The 401 body when a `/h/` request has no valid marker: it tells a person what to do, nothing else (§5.8). */
/** Hashed machine fingerprint: printable token, 1–128 characters. */
const MACHINE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/

const NO_MARKER_MESSAGE = '这个地址需要先从那台主机切换过来：回到任意一台已经打开的节点，再点一次切换。'
/** The 401 body when a switch grant is unknown, used, or past its minute (§5.8). */
const BAD_GRANT_MESSAGE = '切换凭据无效或已过期，请回到任意一台已经打开的节点再点一次切换。'

/** One node's facts as returned by `/central/v1/nodes` (§5.4): no ports, no SSH, no token. */
type NodeListItem = {
  readonly nodeId: string
  readonly title: string
  readonly online: boolean
  readonly tunnelUp: boolean | null
  readonly lastHeartbeatAt: number | null
  readonly machineId?: string
  readonly webPort?: number
}

/** One node's facts as returned by `/central/v1/status` (§5.5): the list item plus the port and SSH facts. */
type NodeStatusItem = NodeListItem & {
  readonly listenPort: number
  readonly dshPort: number
  readonly ssh: { readonly sshTarget: string; readonly sshPort: number; readonly sshUser: string; readonly sshIdentityFile?: string; readonly sshProxyJump?: string }
  readonly launchTokenPresent: boolean
  readonly registeredAt: number
}

/** The status document's fixed fields (§5.5): the port range, the ignore list, and the clock. */
type StatusMeta = {
  readonly portBase: number
  readonly portSpan: number
  readonly ignoreNodeIds: readonly string[]
  readonly now: number
}

/**
 * The center server: owns the registry and the listening socket, and routes
 * requests to the handlers below. One per process.
 */
export type CentralServerOptions = {
  /** Override for the OS port-occupancy check; defaults to a real loopback bind probe. */
  readonly portFree?: (port: number) => Promise<boolean>
  /** Override for the tunnel HTTP probe; defaults to a real GET to the loopback port. */
  readonly tunnelProbe?: (port: number) => Promise<boolean>
}

export class CentralServer {
  readonly #config: CentralConfig
  readonly #registry: NodeRegistry
  readonly #grants: SwitchGrants
  readonly #marker: MarkerSigner
  readonly #portFree: (port: number) => Promise<boolean>
  readonly #tunnelProbe: (port: number) => Promise<boolean>
  readonly #gateway: PortGateway
  readonly #webMode: 'path' | 'port'
  readonly #gatewayPortOffset: number
  readonly #assetCache: AssetCache
  readonly #cacheAuth: CacheAuthChecker
  readonly #warm: WarmManager
  #http: Server | undefined
  #gatewayHttp: Server | undefined
  #gatewayListeningPortValue: number | undefined
  /** Upgraded sockets, so shutdown can end them instead of waiting for a browser to leave (§5.7). */
  readonly #upgrades = new Set<Duplex>()
  readonly #gatewayUpgrades = new Set<Duplex>()

  constructor(config: CentralConfig, options: CentralServerOptions = {}) {
    this.#config = config
    this.#portFree = options.portFree ?? probePortFree
    this.#tunnelProbe = options.tunnelProbe ?? probeLoopbackPort
    this.#registry = new NodeRegistry(config, this.readPortState())
    this.#grants = new SwitchGrants(config.switchGrantTtlSec)
    this.#marker = new MarkerSigner(config.markerTtlSec)
    this.#webMode = config.webMode ?? 'path'
    this.#gatewayPortOffset = config.gatewayPortOffset ?? DEFAULT_GATEWAY_PORT_OFFSET
    this.#assetCache = new AssetCache({
      dir: config.assetCacheDir,
      maxBytes: config.assetCacheMaxBytes,
      maxObjectBytes: config.assetCacheMaxObjectBytes,
      ttlMs: config.assetCacheTtlSec * 1000,
      now: () => this.now(),
      log: message => this.log(message),
      enabled: config.assetCacheEnabled,
    })
    this.#cacheAuth = new CacheAuthChecker({
      publicHost: config.publicHost,
      now: () => this.now(),
      positiveTtlMs: config.cacheAuthCheckTtlSec * 1000,
      negativeTtlMs: config.cacheAuthCheckNegativeSec * 1000,
    })
    this.#warm = new WarmManager({
      publicHost: config.publicHost,
      gatewayPortOffset: this.#gatewayPortOffset,
      registry: this.#registry,
      cache: this.#assetCache,
      now: () => this.now(),
      log: message => this.log(message),
      rateBytesPerSec: config.warmRateBytesPerSec,
      timeoutMs: config.warmTimeoutMs,
      maxObjectBytes: config.assetCacheMaxObjectBytes,
    })
    this.#gateway = new PortGateway({
      publicHost: config.publicHost,
      embedFrameAncestors: config.embedFrameAncestors,
      gatewayPortOffset: this.#gatewayPortOffset,
      registry: this.#registry,
      grants: this.#grants,
      now: () => this.now(),
      log: message => this.log(message),
      assetCache: this.#assetCache,
      cacheAuth: this.#cacheAuth,
    })
    if (Object.values(config.nodeTokens).some(tokens => tokens.includes(config.sharedToken))) {
      this.log('warning: sharedToken also appears in nodeTokens (rotation window); remove it once nodes use their own tokens')
    }
  }

  /** The registry, so tests and the status-page renderer can read what a handler wrote. */
  get registry(): NodeRegistry {
    return this.#registry
  }

  /** P1 static asset cache (tests and status reporting). */
  get assetCache(): AssetCache {
    return this.#assetCache
  }

  /** P1 warm manager (tests and status reporting). */
  get warm(): WarmManager {
    return this.#warm
  }

  get warmManager(): WarmManager {
    return this.#warm
  }

  /** The port the server is listening on, once `listen` has resolved. Exposed for the startup line and the tests. */
  #listeningPort: number | undefined

  /** The loopback port the socket bound, as a plain number once `listen` resolves. */
  get listeningPort(): number | undefined {
    return this.#listeningPort
  }

  /** The gateway listener's port in `webMode: port`, once `listen` resolves. */
  get gatewayListeningPort(): number | undefined {
    return this.#gatewayListeningPortValue
  }

  /** Active web mode (defaults to path when omitted by a hand-built config). */
  get webMode(): 'path' | 'port' {
    return this.#webMode
  }

  /**
   * Start listening. Resolves once the socket(s) are bound so systemd can wait
   * for the port rather than for the process to have finished anything in particular.
   */
  async listen(): Promise<void> {
    const server = createServer((req, res) => {
      void this.handle(req, res)
    })
    // WebSocket upgrades bypass `createServer`'s request handler; §5.7 forwards
    // them to the node's real `/api/remote.mux` path, so they get their own route.
    // Tracked so `close` can end them: `server.close()` alone waits for an open
    // upgrade forever, and a stop that hangs on a browser tab is not a stop.
    server.on('upgrade', (req, socket, head) => {
      this.#upgrades.add(socket)
      socket.once('close', () => this.#upgrades.delete(socket))
      void this.handleUpgrade(req, socket, head)
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(this.#config.listenPort, this.#config.listenHost, () => {
        const address = server.address()
        if (typeof address === 'object' && address !== null) this.#listeningPort = address.port
        this.#http = server
        resolve()
      })
    })

    if (this.#webMode !== 'port') return

    const address = gatewayBindAddress(this.#config)
    const gateway = createServer((req, res) => {
      void this.handleGateway(req, res)
    })
    gateway.on('upgrade', (req, socket, head) => {
      this.#gatewayUpgrades.add(socket)
      socket.once('close', () => this.#gatewayUpgrades.delete(socket))
      void this.handleGatewayUpgrade(req, socket, head)
    })
    try {
      await new Promise<void>((resolve, reject) => {
        gateway.once('error', reject)
        gateway.listen(address.port, address.host, () => {
          const bound = gateway.address()
          if (typeof bound === 'object' && bound !== null) this.#gatewayListeningPortValue = bound.port
          this.#gatewayHttp = gateway
          resolve()
        })
      })
    } catch (error) {
      await this.close()
      throw error
    }
  }

  /** Stop listening. In-flight HTTP requests are allowed to finish; upgrades are ended. */
  close(): Promise<void> {
    this.#warm.close()
    this.#assetCache.flush()
    const servers = [this.#http, this.#gatewayHttp].filter((server): server is Server => server !== undefined)
    for (const socket of this.#upgrades) socket.destroy()
    this.#upgrades.clear()
    for (const socket of this.#gatewayUpgrades) socket.destroy()
    this.#gatewayUpgrades.clear()
    this.#gatewayHttp = undefined
    this.#http = undefined
    if (servers.length === 0) return Promise.resolve()
    return Promise.all(servers.map(server => new Promise<void>((resolve, reject) => {
      server.close(error => (error === undefined ? resolve() : reject(error)))
    }))).then(() => undefined)
  }

  /** Drive one port-gateway HTTP request (also used by tests without opening sockets). */
  async handleGateway(req: IncomingMessage, res: ServerResponse): Promise<void> {
    await this.#gateway.handle(req, res)
  }

  /** Drive one port-gateway upgrade (also used by tests). */
  async handleGatewayUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    await this.#gateway.handleUpgrade(req, socket, head)
  }

  /**
   * Route one request and write its response. Exposed for the tests, which drive
   * it directly instead of going through a socket.
   */
  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const path = url.pathname
    const method = req.method ?? 'GET'

    if (path === FORWARD_PREFIX || path.startsWith(`${FORWARD_PREFIX}/`)) {
      // §5.7: forwarding is the one path family whose own parser must see the raw
      // request target, because `new URL` would silently collapse `..` segments.
      await this.handleForward(req, res)
      return
    }

    const expected = EXPECTED_METHOD[path]
    if (expected !== undefined && expected !== method) {
      // A routed path with the wrong method is a client bug, not a routing gap.
      sendError(res, 405, 'method-not-allowed')
      return
    }

    switch (path) {
      case '/central/v1/health':
        this.handleHealth(res)
        return
      case '/central/v1/register':
        await this.handleRegister(req, res)
        return
      case '/central/v1/heartbeat':
        await this.handleHeartbeat(req, res)
        return
      case '/central/v1/nodes':
        await this.handleNodes(req, res)
        return
      case '/central/v1/switch':
        await this.handleSwitch(req, res)
        return
      case '/central/v1/status':
        await this.handleStatus(req, res)
        return
      case '/central/v1/warm':
        await this.handleWarm(req, res)
        return
      case '/central/v1/warm/status':
        await this.handleWarmStatus(req, res)
        return
      case '/central/v1/warm/cancel':
        await this.handleWarmCancel(req, res)
        return
      case '/central/':
        await this.handleStatusPage(req, res)
        return
      default:
        sendError(res, 404, 'not-found')
    }
  }

  /** `GET /central/v1/health`: no token, no node information (§5.5). */
  handleHealth(res: ServerResponse): void {
    sendJson(res, 200, { ok: true })
  }

  /**
   * `POST /central/v1/register`: record a node, allocating or keeping its port (§5.2).
   */
  async handleRegister(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.authorizeKnown(req, res)) return
    const body = await this.readJsonBody(req, res)
    if (body === undefined) return

    const fields = parseRegisterBody(body)
    if (fields === undefined) {
      sendError(res, 400, 'bad-request')
      return
    }
    if (!this.authorizeNode(req, fields.nodeId)) {
      sendError(res, 401, 'unauthorized')
      return
    }

    let forcedPort: number | undefined
    if (this.#registry.get(fields.nodeId) === undefined) {
      const preferred = this.#registry.preferredPort(fields.nodeId)
      if (preferred !== undefined) {
        // A persisted/assigned port is normally held by the node's own live
        // `ssh -R` listener after a center restart; reuse it without a bind probe.
        forcedPort = preferred
      } else {
        const candidates = this.#registry.candidatePorts(fields.nodeId)
        for (let index = 0; index < candidates.length; index += 1) {
          const candidate = candidates[index]!
          if (await this.#portFree(candidate)) {
            forcedPort = candidate
            break
          }
          if (index === 0 && await this.#tunnelProbe(candidate)) {
            // The first deterministic candidate answers HTTP: most likely this
            // node's own still-alive tunnel. Adopt and persist it; only fall
            // through to alternate ports when nothing answers HTTP (orphan sshd).
            forcedPort = candidate
            break
          }
        }
        if (forcedPort === undefined) {
          sendError(res, 409, 'port-exhausted')
          return
        }
      }
    }
    const outcome = this.#registry.register(fields.nodeId, fields.registration, this.now(), forcedPort)
    if (outcome.kind === 'ignored') {
      this.persistPortState()
      sendError(res, 403, 'ignored')
      return
    }
    if (outcome.kind === 'port-exhausted') {
      sendError(res, 409, 'port-exhausted')
      return
    }
    this.persistPortState()

    sendJson(res, 200, {
      nodeId: outcome.record.nodeId,
      listenPort: outcome.record.listenPort,
      heartbeatIntervalSec: HEARTBEAT_INTERVAL_SEC,
      offlineAfterSec: OFFLINE_AFTER_SEC,
      ignored: false,
    })
  }

  /**
   * `POST /central/v1/heartbeat`: record the beat, then probe the tunnel (§5.3).
   */
  async handleHeartbeat(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.authorizeKnown(req, res)) return
    const body = await this.readJsonBody(req, res)
    if (body === undefined) return

    const fields = parseHeartbeatBody(body)
    if (fields === undefined) {
      sendError(res, 400, 'bad-request')
      return
    }
    if (!this.authorizeNode(req, fields.nodeId)) {
      sendError(res, 401, 'unauthorized')
      return
    }

    const now = this.now()
    const record = this.#registry.heartbeat(fields.nodeId, fields.launchToken, now)
    if (record === undefined) {
      sendError(res, 404, 'unknown-node')
      return
    }

    // Probe after the beat is written, so a probe timeout can never hold the
    // registry's view of "online" hostage.
    const tunnelUp = await this.#tunnelProbe(record.listenPort)
    this.#registry.recordProbe(fields.nodeId, tunnelUp)

    sendJson(res, 200, {
      nodeId: record.nodeId,
      listenPort: record.listenPort,
      tunnelUp,
      offlineAfterSec: OFFLINE_AFTER_SEC,
    })
  }

  /**
   * `GET /central/v1/nodes`: every registered node's public facts (§5.4).
   */
  async handleNodes(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.authorizeKnown(req, res)) return
    const now = this.now()
    const webMode = this.#webMode
    const nodes: NodeListItem[] = this.publicNodes().map(record => ({
      nodeId: record.nodeId,
      title: record.title,
      online: this.#registry.isOnline(record, now),
      tunnelUp: record.tunnelUp ?? null,
      lastHeartbeatAt: record.lastHeartbeatAt ?? null,
      ...(record.machineId === undefined ? {} : { machineId: record.machineId }),
      ...(webMode === 'port' ? { webPort: publicPortOf(record.listenPort, this.#gatewayPortOffset) } : {}),
    }))
    sendJson(res, 200, { nodes, webMode })
  }

  /**
   * `POST /central/v1/switch`: mint a one-time grant for one target node (§5.8 rule 1).
   *
   * The node that asks has already put the browser through its own admission; the
   * center cannot see that, so it only checks the shared token, the two ids, and
   * that the target is a node this process knows. The grant is bound to the target
   * and valid for the configured minute, nothing more.
   */
  async handleSwitch(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.authorizeKnown(req, res)) return
    const body = await this.readJsonBody(req, res)
    if (body === undefined) return

    const fields = parseSwitchBody(body)
    if (fields === undefined) {
      sendError(res, 400, 'bad-request')
      return
    }
    if (!this.authorizeSwitch(req, fields.fromNodeId)) {
      sendError(res, 401, 'unauthorized')
      return
    }
    const record = this.#registry.get(fields.toNodeId)
    if (record === undefined) {
      sendError(res, 404, 'unknown-node')
      return
    }

    const issued = this.#grants.issue(fields.toNodeId, this.now())
    if (this.#webMode === 'port') {
      const webPort = publicPortOf(record.listenPort, this.#gatewayPortOffset)
      sendJson(res, 200, {
        toNodeId: issued.toNodeId,
        grant: issued.grant,
        expiresAt: issued.expiresAt,
        webMode: 'port',
        toWebPort: webPort,
        webPort,
        url: `https://${this.#config.publicHost}:${webPort}/?switch=${encodeURIComponent(issued.grant)}`,
      })
      return
    }
    sendJson(res, 200, {
      toNodeId: issued.toNodeId,
      grant: issued.grant,
      expiresAt: issued.expiresAt,
      webMode: 'path',
    })
  }

  /**
   * `GET|POST ... /h/<id>/...`: forward one request to a node (§5.7).
   *
   * The order of the checks is the order §5.7 and §5.8 require: routing (400/404),
   * reachability (502), then either a fresh switch grant or the marker cookie. A
   * request with neither is answered by the center; it never touches the node.
   */
  async handleForward(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const route = parseForwardRequest(req.url ?? '/')
    if (!route.ok) {
      sendText(res, route.status, route.message)
      return
    }

    const record = this.#registry.get(route.nodeId)
    if (record === undefined) {
      sendText(res, 404, '没有这台主机')
      return
    }
    if (!this.#registry.isReachable(record, this.now())) {
      sendText(res, 502, '这台主机没连上')
      return
    }

    const grant = new URLSearchParams(searchOf(route.search)).get(SWITCH_QUERY)
    if (grant !== null) {
      await this.completeSwitch(req, res, route, record, grant)
      return
    }

    const browserCookie = headerString(req.headers.cookie)
    if (!this.#marker.verify(markerOf(browserCookie), route.nodeId, this.now())) {
      sendText(res, 401, NO_MARKER_MESSAGE)
      return
    }

    const embed = this.embedRequested(route.search)
    await forwardHttp(req, res, {
      port: record.listenPort,
      nodeId: record.nodeId,
      upstreamPath: route.upstreamPath,
      search: route.search,
      publicHost: this.#config.publicHost,
      embed,
      embedFrameAncestors: this.#config.embedFrameAncestors,
      cookieIsolation: this.#config.cookieIsolation,
      cookie: this.#config.cookieIsolation ? upstreamCookie(browserCookie, record.nodeId) : browserCookie,
      refresh: () => this.refreshCookie(record, browserCookie, embed),
      log: message => this.log(message),
    })
  }

  /**
   * `/h/<id>/` with `Upgrade`: the same checks, then a byte-for-byte tunnel to the
   * node's upgrade path (§5.7, §3.1 step 6).
   */
  async handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const route = parseForwardRequest(req.url ?? '/')
    if (!route.ok) {
      sendRawText(socket, route.status, route.message)
      return
    }

    const record = this.#registry.get(route.nodeId)
    if (record === undefined) {
      sendRawText(socket, 404, '没有这台主机')
      return
    }
    if (!this.#registry.isReachable(record, this.now())) {
      sendRawText(socket, 502, '这台主机没连上')
      return
    }

    const browserCookie = headerString(req.headers.cookie)
    if (!this.#marker.verify(markerOf(browserCookie), route.nodeId, this.now())) {
      sendRawText(socket, 401, NO_MARKER_MESSAGE)
      return
    }

    const embed = this.embedRequested(route.search)
    await forwardUpgrade(req, socket, head, {
      port: record.listenPort,
      nodeId: record.nodeId,
      upstreamPath: route.upstreamPath,
      search: route.search,
      publicHost: this.#config.publicHost,
      embed,
      embedFrameAncestors: this.#config.embedFrameAncestors,
      cookieIsolation: this.#config.cookieIsolation,
      cookie: this.#config.cookieIsolation ? upstreamCookie(browserCookie, record.nodeId) : browserCookie,
      refresh: () => this.refreshCookie(record, browserCookie, embed),
      log: message => this.log(message),
    })
  }

  /**
   * Redeem a switch grant and turn it into a browser cookie (§5.8 rules 2–4).
   *
   * The grant is burned by `consume` whatever the outcome. On success the node's
   * `Set-Cookie` and a fresh path-limited marker go to the browser in one `303`,
   * and the address is rewritten without the grant so it never appears in history.
   */
  async completeSwitch(
    req: IncomingMessage,
    res: ServerResponse,
    route: { readonly nodeId: string; readonly upstreamPath: string; readonly search: string },
    record: NodeRecord,
    grant: string,
  ): Promise<void> {
    if (!this.#grants.consume(grant, route.nodeId, this.now())) {
      sendText(res, 401, BAD_GRANT_MESSAGE)
      return
    }
    const embed = this.embedRequested(route.search)
    const refreshed = await this.refreshCookie(record, headerString(req.headers.cookie), embed)
    if (!refreshed.ok) {
      sendText(res, 502, '这台主机没连上')
      return
    }
    res.writeHead(303, {
      location: locationWithoutSwitch(route),
      'set-cookie': [...refreshed.setCookie],
      'cache-control': 'no-store',
    })
    res.end()
  }

  /**
   * Ask the node for a fresh browser cookie using the launch token in memory and
   * mint a new marker (§5.8 rule 6). Never called unless a marker was valid.
   */
  async refreshCookie(record: NodeRecord, browserCookie: string | undefined, embed = false): Promise<RefreshOutcome> {
    const result = await exchangeCookie(record.listenPort, record.launchToken, this.#config.publicHost)
    if (!result.ok) return { ok: false }
    const fresh = cookieHeaderFromSetCookie(result.setCookie)
    const marker = this.#marker.sign(record.nodeId, this.now())
    const cookieOptions = {
      embed,
      embedFrameAncestors: this.#config.embedFrameAncestors,
      cookieIsolation: this.#config.cookieIsolation,
    }
    return {
      ok: true,
      cookie: mergeCookieHeader(this.#config.cookieIsolation ? upstreamCookie(browserCookie, record.nodeId) : browserCookie, fresh),
      setCookie: [
        ...result.setCookie.map(line => nodeSetCookie(line, record.nodeId, cookieOptions)),
        this.#marker.cookie(record.nodeId, marker, embed),
      ],
    }
  }

  /** One line per notable forwarding event. Never includes a token, grant, or cookie (§9.2). */
  log(message: string): void {
    process.stderr.write(`threadharbor-central: ${message}\n`)
  }

  /**
   * `GET /central/v1/status`: the JSON document behind the status page (§5.5).
   */
  async handleStatus(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.authorizeShared(req, res)) return
    const now = this.now()
    const nodes: NodeStatusItem[] = this.publicNodes().map(record => ({
      nodeId: record.nodeId,
      title: record.title,
      online: this.#registry.isOnline(record, now),
      tunnelUp: record.tunnelUp ?? null,
      lastHeartbeatAt: record.lastHeartbeatAt ?? null,
      listenPort: record.listenPort,
      dshPort: record.dshPort,
      ssh: publicSshFacts(record),
      launchTokenPresent: record.launchToken.length > 0,
      registeredAt: record.registeredAt,
      ...(this.#webMode === 'port' ? { webPort: publicPortOf(record.listenPort, this.#gatewayPortOffset) } : {}),
    }))
    sendJson(res, 200, { nodes, assetCache: this.#assetCache.stats(), ...this.statusMeta(now) })
  }

  /** `POST /central/v1/warm`: start (or reuse) a warm job for one reachable node. */
  async handleWarm(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.authorizeKnown(req, res)) return
    const body = await this.readRequiredJsonBody(req, res)
    if (body === undefined) return
    const fields = parseWarmBody(body)
    if (fields === undefined) {
      sendError(res, 400, 'bad-request')
      return
    }
    if (this.#webMode !== 'port' || this.#config.assetCacheEnabled === false) {
      sendError(res, 409, 'warm-unavailable')
      return
    }
    const record = this.#registry.get(fields.nodeId)
    if (record === undefined) {
      sendError(res, 404, 'unknown-node')
      return
    }
    if (!this.#registry.isReachable(record, this.now())) {
      sendError(res, 502, 'node-unreachable')
      return
    }
    sendJson(res, 200, this.#warm.start(fields.nodeId, fields.force))
  }

  /** `GET /central/v1/warm/status?nodeId=...`: latest warm status (or idle). */
  async handleWarmStatus(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.authorizeKnown(req, res)) return
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const nodeId = url.searchParams.get('nodeId')
    if (!isWarmNodeId(nodeId)) {
      sendError(res, 400, 'bad-request')
      return
    }
    if (this.#registry.get(nodeId) === undefined) {
      sendError(res, 404, 'unknown-node')
      return
    }
    sendJson(res, 200, this.#warm.status(nodeId))
  }

  /** `POST /central/v1/warm/cancel`: cancel the running warm job; cached assets stay. */
  async handleWarmCancel(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.authorizeKnown(req, res)) return
    const body = await this.readRequiredJsonBody(req, res)
    if (body === undefined) return
    const fields = parseNodeIdBody(body)
    if (fields === undefined) {
      sendError(res, 400, 'bad-request')
      return
    }
    if (this.#webMode !== 'port' || this.#config.assetCacheEnabled === false) {
      sendError(res, 409, 'warm-unavailable')
      return
    }
    if (this.#registry.get(fields.nodeId) === undefined) {
      sendError(res, 404, 'unknown-node')
      return
    }
    sendJson(res, 200, this.#warm.cancel(fields.nodeId))
  }

  /** Read a required JSON body: 413/400 sent here; returns undefined on failure or empty body. */
  async readRequiredJsonBody(req: IncomingMessage, res: ServerResponse): Promise<unknown> {
    let text: string
    try {
      text = await readBody(req)
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        sendError(res, 413, 'too-large')
        return undefined
      }
      throw error
    }
    if (text.trim() === '') {
      sendError(res, 400, 'bad-request')
      return undefined
    }
    try {
      return parseJsonBody(text)
    } catch {
      sendError(res, 400, 'bad-request')
      return undefined
    }
  }

  /**
   * `GET /central/`: the read-only HTML status page (§5.5). The loopback address
   * is exempt so an operator with SSH access can open it without a token header.
   */
  async handleStatusPage(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // The loopback address is exempt so an operator with SSH access can open the page
    // without a token header. Check that first — `authorize` writes its own 401, so
    // testing it after the fact would leave a half-sent response on the wire.
    if (!isLoopback(req) && !this.authorizeShared(req, res)) {
      return
    }
    const now = this.now()
    const rows = this.publicNodes().map(record => statusRow(record.nodeId, record, this.#registry.isOnline(record, now)))
    const data: StatusPageData = { rows, ...this.statusMeta(now) }
    const payload = renderStatusPage(data)
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    res.end(payload)
  }

  /** The config fields every status document carries. */
  statusMeta(now: number): StatusMeta {
    return {
      portBase: this.#config.portBase,
      portSpan: this.#config.portSpan,
      ignoreNodeIds: [...this.#config.ignoreNodeIds],
      now,
    }
  }

  /** Every registered record, sorted by nodeId so every node reads the same list (§5.4). */
  publicNodes(): NodeRecord[] {
    return this.#registry.sorted()
  }

  /** The current time. One method so tests can swap the clock without touching Date. */
  now(): number {
    return Date.now()
  }

  /** Read and parse a JSON body, answering 400 or 413 and returning undefined on failure. */
  async readJsonBody(req: IncomingMessage, res: ServerResponse): Promise<unknown> {
    let text: string
    try {
      text = await readBody(req)
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        sendError(res, 413, 'too-large')
        return undefined
      }
      throw error
    }
    try {
      return parseJsonBody(text)
    } catch {
      sendError(res, 400, 'bad-request')
      return undefined
    }
  }

  /** Read the persisted nodeId → listenPort map; missing/corrupt file means an empty map. */
  readPortState(): Record<string, number> {
    const file = this.#config.portStateFile
    if (file === undefined) return {}
    let raw: unknown
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'))
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT') this.log(`port state unreadable (${file}): ${error instanceof Error ? error.message : String(error)}`)
      return {}
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
    const saved: Record<string, number> = {}
    for (const [nodeId, port] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof port === 'number' && Number.isInteger(port)) saved[nodeId] = port
    }
    return saved
  }

  /** Best-effort atomic write of the port map; a failure never breaks registration. */
  persistPortState(): void {
    const file = this.#config.portStateFile
    if (file === undefined) return
    try {
      mkdirSync(dirname(file), { recursive: true })
      const temp = `${file}.tmp-${process.pid}`
      writeFileSync(temp, `${JSON.stringify(this.#registry.portAssignments(), null, 2)}\n`, { mode: 0o600 })
      renameSync(temp, file)
    } catch (error) {
      this.log(`port state not saved (${file}): ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** True when the request carries the observer token or any configured node token. */
  authorizeKnown(req: IncomingMessage, res: ServerResponse): boolean {
    const token = bearerToken(req)
    if (token !== undefined && this.#matchesKnownToken(token)) return true
    sendError(res, 401, 'unauthorized')
    return false
  }

  /** The observer/client token only (status and HTML page; never a node token). */
  authorizeShared(req: IncomingMessage, res: ServerResponse): boolean {
    const token = bearerToken(req)
    if (token !== undefined && constantTimeEquals(token, this.#config.sharedToken)) return true
    sendError(res, 401, 'unauthorized')
    return false
  }

  /** True when the bearer token is bound to this exact nodeId in nodeTokens. */
  authorizeNode(req: IncomingMessage, nodeId: string): boolean {
    const token = bearerToken(req)
    if (token === undefined) return false
    let allowed = false
    for (const [id, tokens] of Object.entries(this.#config.nodeTokens)) {
      for (const candidate of tokens) {
        const match = constantTimeEquals(token, candidate)
        if (id === nodeId) allowed = match || allowed
      }
    }
    return allowed
  }

  /** switch: observer sharedToken is allowed; a node token must own fromNodeId. */
  authorizeSwitch(req: IncomingMessage, fromNodeId: string): boolean {
    const token = bearerToken(req)
    if (token === undefined) return false
    let allowed = constantTimeEquals(token, this.#config.sharedToken)
    for (const [id, tokens] of Object.entries(this.#config.nodeTokens)) {
      for (const candidate of tokens) {
        const match = constantTimeEquals(token, candidate)
        if (id === fromNodeId) allowed = match || allowed
      }
    }
    return allowed
  }

  #matchesKnownToken(token: string): boolean {
    let matched = constantTimeEquals(token, this.#config.sharedToken)
    for (const tokens of Object.values(this.#config.nodeTokens)) {
      for (const candidate of tokens) {
        matched = constantTimeEquals(token, candidate) || matched
      }
    }
    return matched
  }

  /** Embed headers/cookies apply only to requests carrying embed=1 with a non-empty whitelist. */
  embedRequested(search: string): boolean {
    if (this.#config.embedFrameAncestors.length === 0) return false
    return new URLSearchParams(searchOf(search)).get('embed') === '1'
  }
}

/** The fields a register request may carry; the ones it must carry are checked first. */
type RegisterFields = {
  nodeId: string
  registration: {
    title: string
    dshPort: number
    launchToken: string
    machineId?: string
    sshTarget: string
    sshPort?: number
    sshUser: string
    sshIdentityFile?: string
    sshProxyJump?: string
  }
}

/** Validate a register body (§5.2). Returns undefined, with the response already sent, when it is wrong. */
function parseRegisterBody(body: unknown): RegisterFields | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined
  const record = body as Record<string, unknown>
  const nodeId = record.nodeId
  if (typeof nodeId !== 'string' || !isValidNodeId(nodeId)) return undefined

  const title = record.title
  if (typeof title !== 'string' || title.length === 0 || title.length > 64 || /[\u0000-\u001f\u007f]/.test(title)) return undefined

  const dshPort = record.dshPort
  if (!isPort(dshPort)) return undefined

  const launchToken = record.launchToken
  if (typeof launchToken !== 'string' || launchToken.length === 0) return undefined

  const machineId = record.machineId
  if (machineId !== undefined && (typeof machineId !== 'string' || !MACHINE_ID_PATTERN.test(machineId))) return undefined

  const ssh = record.ssh
  if (typeof ssh !== 'object' || ssh === null || Array.isArray(ssh)) return undefined
  const sshFacts = ssh as Record<string, unknown>

  const sshTarget = sshFacts.target
  if (typeof sshTarget !== 'string' || sshTarget.length === 0) return undefined

  const sshUser = sshFacts.user
  if (typeof sshUser !== 'string' || sshUser.length === 0) return undefined

  const sshPort = sshFacts.port
  if (sshPort !== undefined && !isPort(sshPort)) return undefined

  const sshIdentityFile = sshFacts.identityFile
  if (sshIdentityFile !== undefined && (typeof sshIdentityFile !== 'string' || sshIdentityFile.length === 0)) return undefined

  const sshProxyJump = sshFacts.proxyJump
  if (sshProxyJump !== undefined && (typeof sshProxyJump !== 'string' || sshProxyJump.length === 0)) return undefined

  return {
    nodeId,
    registration: {
      title,
      dshPort,
      launchToken,
      ...(machineId === undefined ? {} : { machineId }),
      sshTarget: sshTarget as string,
      ...(sshPort === undefined ? {} : { sshPort }),
      sshUser: sshUser as string,
      ...(sshIdentityFile === undefined ? {} : { sshIdentityFile }),
      ...(sshProxyJump === undefined ? {} : { sshProxyJump }),
    },
  }
}

/** Validate a heartbeat body (§5.3). Only `nodeId` is required. */
function parseHeartbeatBody(body: unknown): { nodeId: string; launchToken: string | undefined } | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined
  const record = body as Record<string, unknown>
  const nodeId = record.nodeId
  if (typeof nodeId !== 'string' || !isValidNodeId(nodeId)) return undefined
  const launchToken = record.launchToken
  if (launchToken !== undefined && (typeof launchToken !== 'string' || launchToken.length === 0)) return undefined
  return { nodeId, launchToken }
}

/** Validate a switch body (§5.8 rule 1): both ids must be names this process could hold. */
type WarmBody = { readonly nodeId: string; readonly force: boolean }
type NodeIdBody = { readonly nodeId: string }

function parseWarmBody(body: unknown): WarmBody | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined
  const record = body as Record<string, unknown>
  if (!isWarmNodeId(record['nodeId'])) return undefined
  const force = record['force']
  if (force !== undefined && typeof force !== 'boolean') return undefined
  return { nodeId: record['nodeId'], force: force === true }
}

function parseNodeIdBody(body: unknown): NodeIdBody | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined
  const record = body as Record<string, unknown>
  if (!isWarmNodeId(record['nodeId'])) return undefined
  return { nodeId: record['nodeId'] }
}

function parseSwitchBody(body: unknown): { fromNodeId: string; toNodeId: string } | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined
  const record = body as Record<string, unknown>
  if (!isValidNodeId(record.fromNodeId) || !isValidNodeId(record.toNodeId)) return undefined
  return { fromNodeId: record.fromNodeId, toNodeId: record.toNodeId }
}

/** Host and port of the second gateway listener, parsed from `gatewayListen`. */
function gatewayBindAddress(config: CentralConfig): { host: string; port: number } {
  const text = config.gatewayListen ?? '127.0.0.1:7091'
  const at = text.lastIndexOf(':')
  if (at <= 0) return { host: '127.0.0.1', port: 7091 }
  const host = text.slice(0, at)
  const port = Number(text.slice(at + 1))
  return { host, port: Number.isInteger(port) ? port : 7091 }
}

/** The query part of a raw request target, without its leading `?`. */
function searchOf(search: string): string {
  return search.startsWith('?') ? search.slice(1) : search
}

/** One header value, taking the first when Node reports an array. */
function headerString(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

/** The browser's `th_slot` value, if any. */
function markerOf(cookie: string | undefined): string | undefined {
  return parseCookieHeader(cookie).get(MARKER_COOKIE_NAME)
}

/** The same page URL with the one-time `switch` grant removed (§5.8 rule 2, last paragraph). */
function locationWithoutSwitch(route: { readonly nodeId: string; readonly upstreamPath: string; readonly search: string }): string {
  const query = new URLSearchParams(searchOf(route.search))
  query.delete(SWITCH_QUERY)
  const rest = query.toString()
  return `${FORWARD_PREFIX}/${route.nodeId}${route.upstreamPath}${rest === '' ? '' : `?${rest}`}`
}

/** A plain-text response for the forwarding routes. */
function sendText(res: ServerResponse, status: number, message: string): void {
  if (res.headersSent) {
    res.destroy()
    return
  }
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
  res.end(message)
}

/** A minimal plain-text response written straight to a socket, for upgrade refusals. */
function sendRawText(socket: Duplex, status: number, message: string): void {
  if (socket.destroyed) return
  const length = Buffer.byteLength(message)
  socket.end(
    `HTTP/1.1 ${status} ${statusReason(status)}\r\n`
    + 'content-type: text/plain; charset=utf-8\r\n'
    + 'cache-control: no-store\r\n'
    + `content-length: ${length}\r\n`
    + 'connection: close\r\n\r\n'
    + message,
  )
}

function statusReason(status: number): string {
  if (status === 400) return 'Bad Request'
  if (status === 401) return 'Unauthorized'
  if (status === 404) return 'Not Found'
  if (status === 502) return 'Bad Gateway'
  return 'Error'
}

/** A TCP port number. */
function isPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535
}

