/**
 * The HTTP server: every control endpoint, in one request handler (§5.1–§5.5).
 *
 * One listening port carries the register, heartbeat, nodes, health, and status
 * endpoints. Each handler is small and returns a `Response`; the routing table at
 * the bottom decides which one runs. Everything that leaves the process — JSON or
 * HTML — is built by the modules this file composes, so the rules about tokens,
 * ports, and no-store headers live in one place each.
 *
 * The `/h/` prefix (§5.7, per-node forwarding) is deliberately not here yet: this
 * step returns 501 for it. Wiring it in needs the switch-grant and marker-cookie
 * machinery of §5.8, which is the next step.
 */

import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http'
import type { CentralConfig } from './config.ts'
import { isValidNodeId, NodeRegistry, publicSshFacts, type NodeRecord } from './registry.ts'
import { probeLoopbackPort } from './tunnel.ts'
import { renderStatusPage, statusRow, type StatusPageData } from './status-page.ts'
import { HEARTBEAT_INTERVAL_SEC, OFFLINE_AFTER_SEC } from './constants.ts'
import {
  BodyTooLargeError,
  authorized,
  isLoopback,
  parseJsonBody,
  readBody,
  sendError,
  sendJson,
} from './http.ts'

/** The paths this step answers. Anything under `/h/` is 501 until §5.7 lands. */
const ROUTED_PATHS = new Set([
  '/central/v1/register',
  '/central/v1/heartbeat',
  '/central/v1/nodes',
  '/central/v1/health',
  '/central/v1/status',
  '/central/',
])

/** The verb each routed path answers. A routed path hit with another verb is a client bug (405). */
const EXPECTED_METHOD: Readonly<Record<string, string>> = {
  '/central/v1/register': 'POST',
  '/central/v1/heartbeat': 'POST',
  '/central/v1/nodes': 'GET',
  '/central/v1/health': 'GET',
  '/central/v1/status': 'GET',
  '/central/': 'GET',
}

/** One node's facts as returned by `/central/v1/nodes` (§5.4): no ports, no SSH, no token. */
type NodeListItem = {
  readonly nodeId: string
  readonly title: string
  readonly online: boolean
  readonly tunnelUp: boolean | null
  readonly lastHeartbeatAt: number | null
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
export class CentralServer {
  readonly #config: CentralConfig
  readonly #registry: NodeRegistry
  #http: Server | undefined

  constructor(config: CentralConfig) {
    this.#config = config
    this.#registry = new NodeRegistry(config)
  }

  /** The registry, so tests and the status-page renderer can read what a handler wrote. */
  get registry(): NodeRegistry {
    return this.#registry
  }

  /** The port the server is listening on, once `listen` has resolved. Exposed for the startup line and the tests. */
  #listeningPort: number | undefined

  /** The loopback port the socket bound, as a plain number once `listen` resolves. */
  get listeningPort(): number | undefined {
    return this.#listeningPort
  }

  /**
   * Start listening. Resolves once the socket is bound, so systemd can wait for
   * the port rather than for the process to have finished anything in particular.
   */
  listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = createServer((req, res) => {
        void this.handle(req, res)
      })
      server.once('error', reject)
      server.listen(this.#config.listenPort, this.#config.listenHost, () => {
        const address = server.address()
        if (typeof address === 'object' && address !== null) this.#listeningPort = address.port
        this.#http = server
        resolve()
      })
    })
  }

  /** Stop listening. In-flight requests are allowed to finish. */
  close(): Promise<void> {
    const server = this.#http
    if (server === undefined) return Promise.resolve()
    return new Promise((resolve, reject) => {
      server.close(error => (error === undefined ? resolve() : reject(error)))
    })
  }

  /**
   * Route one request and write its response. Exposed for the tests, which drive
   * it directly instead of going through a socket.
   */
  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const path = url.pathname
    const method = req.method ?? 'GET'

    if (path.startsWith('/h/')) {
      // §5.7 lands in the next step; for now the prefix exists but does nothing.
      sendError(res, 501, 'not-implemented')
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
      case '/central/v1/status':
        await this.handleStatus(req, res)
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
    const body = await this.readJsonBody(req, res)
    if (body === undefined) return

    if (!this.authorize(req, res)) return

    const fields = parseRegisterBody(body)
    if (fields === undefined) {
      sendError(res, 400, 'bad-request')
      return
    }

    const outcome = this.#registry.register(fields.nodeId, fields.registration, this.now())
    if (outcome.kind === 'ignored') {
      sendError(res, 403, 'ignored')
      return
    }
    if (outcome.kind === 'port-exhausted') {
      sendError(res, 409, 'port-exhausted')
      return
    }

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
    const body = await this.readJsonBody(req, res)
    if (body === undefined) return

    if (!this.authorize(req, res)) return

    const fields = parseHeartbeatBody(body)
    if (fields === undefined) {
      sendError(res, 400, 'bad-request')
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
    const tunnelUp = await probeLoopbackPort(record.listenPort)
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
    if (!this.authorize(req, res)) return
    const now = this.now()
    const nodes: NodeListItem[] = this.publicNodes().map(record => ({
      nodeId: record.nodeId,
      title: record.title,
      online: this.#registry.isOnline(record, now),
      tunnelUp: record.tunnelUp ?? null,
      lastHeartbeatAt: record.lastHeartbeatAt ?? null,
    }))
    sendJson(res, 200, { nodes })
  }

  /**
   * `GET /central/v1/status`: the JSON document behind the status page (§5.5).
   */
  async handleStatus(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.authorize(req, res)) return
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
    }))
    sendJson(res, 200, { nodes, ...this.statusMeta(now) })
  }

  /**
   * `GET /central/`: the read-only HTML status page (§5.5). The loopback address
   * is exempt so an operator with SSH access can open it without a token header.
   */
  async handleStatusPage(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // The loopback address is exempt so an operator with SSH access can open the page
    // without a token header. Check that first — `authorize` writes its own 401, so
    // testing it after the fact would leave a half-sent response on the wire.
    if (!isLoopback(req) && !this.authorize(req, res)) {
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

  /** Check the bearer token, answering 401 and returning false on mismatch. */
  authorize(req: IncomingMessage, res: ServerResponse): boolean {
    if (authorized(req, this.#config.sharedToken)) return true
    sendError(res, 401, 'unauthorized')
    return false
  }
}

/** The fields a register request may carry; the ones it must carry are checked first. */
type RegisterFields = {
  nodeId: string
  registration: {
    title: string
    dshPort: number
    launchToken: string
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

/** A TCP port number. */
function isPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535
}

