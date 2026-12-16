/**
 * The registry: everything the center knows about nodes, kept in memory only.
 *
 * One record per nodeId, holding the display name, the SSH facts the connect page
 * templates into a command, the node's own DSH port, the port the center handed
 * out, the launch token, the last heartbeat time, and the last tunnel probe.
 * Nothing here is ever written to disk — the token in particular has to die with
 * the process (§9.2), so a restart is also a token rotation.
 *
 * Two things other than storage live in this file:
 *
 * - the id rules (§5.1) and the port assignment algorithm (§5.6), including the
 *   "a duplicate registration keeps its port" and "ignored ids give theirs back"
 *   cases;
 * - the fixed-time bearer comparison (§5.1), which belongs next to the only
 *   secret this process holds.
 */

import type { CentralConfig } from './config.ts'
import { OFFLINE_AFTER_MS } from './constants.ts'

/** Node ids: lowercase alphanumerics and hyphens, 1–63 characters. The id ends up in URLs, so no uppercase and no separators. */
const NODE_ID_PATTERN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/

/** True when the id is shaped the way §5.1 requires. */
export function isValidNodeId(id: unknown): id is string {
  return typeof id === 'string' && NODE_ID_PATTERN.test(id)
}

/** What a node told the center about itself at registration time. */
export type NodeRegistration = {
  /** Display name, 1–64 Unicode code points, no control characters. */
  readonly title: string
  /** The node's own DSH port, 1–65535. */
  readonly dshPort: number
  /** The node's current launch token. Held in memory only, never echoed back. */
  readonly launchToken: string
  /** Hashed machine fingerprint for same-machine dedupe; optional for older nodes. */
  readonly machineId?: string
  /** Host or IP to ssh to, for the connect page's command template. */
  readonly sshTarget: string
  readonly sshPort?: number
  readonly sshUser: string
  readonly sshIdentityFile?: string
  readonly sshProxyJump?: string
}

/** One registry record: what the node said, plus what the center decided. */
export type NodeRecord = NodeRegistration & {
  readonly nodeId: string
  /** The port the center assigned this node on its loopback; reused by every re-registration. */
  readonly listenPort: number
  /** When the center first saw this node, in the process's clock. */
  readonly registeredAt: number
  /** Last heartbeat time, in the process's clock; undefined until one arrives. */
  lastHeartbeatAt?: number
  /** Result of the probe that followed the last heartbeat; false until one succeeds. */
  tunnelUp: boolean
}

/** The SSH facts, as the connect page needs them. */
export type SshFacts = {
  readonly sshTarget: string
  readonly sshPort: number
  readonly sshUser: string
  readonly sshIdentityFile?: string
  readonly sshProxyJump?: string
}

/** What the registry does when a registration cannot be accepted. */
export type RegistrationOutcome =
  | { readonly kind: 'registered'; readonly record: NodeRecord }
  | { readonly kind: 'ignored' }
  | { readonly kind: 'port-exhausted' }

/**
 * The SSH facts as the connect page needs them. `identityFile` and `proxyJump`
 * are omitted when the node did not supply them; the port defaults to 22.
 */
export function publicSshFacts(record: NodeRecord): SshFacts {
  const facts: SshFacts = {
    sshTarget: record.sshTarget,
    sshPort: record.sshPort ?? 22,
    sshUser: record.sshUser,
  }
  if (record.sshIdentityFile !== undefined) return { ...facts, sshIdentityFile: record.sshIdentityFile }
  if (record.sshProxyJump !== undefined) return { ...facts, sshProxyJump: record.sshProxyJump }
  return facts
}

/**
 * Compare two strings without leaking where they first differ.
 *
 * `===` bails out at the first mismatch, which is a timing oracle for a guessed
 * token; this walks the whole of the shorter input and folds the length
 * difference into the result.
 */
export function constantTimeEquals(actual: string, expected: string): boolean {
  const actualBytes = Buffer.from(actual, 'utf8')
  const expectedBytes = Buffer.from(expected, 'utf8')
  let mismatch = actualBytes.length ^ expectedBytes.length
  for (let index = 0; index < actualBytes.length && index < expectedBytes.length; index += 1) {
    mismatch |= actualBytes[index]! ^ expectedBytes[index]!
  }
  return mismatch === 0
}

/** 32-bit FNV-1a over UTF-16 code units, as §5.6 specifies for the port allocation's starting point. */
export function fnv1a32(input: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index)
    // Math.imul keeps the multiply in 32 bits, which `*` on large values would not.
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** The port window §5.6 hands out: `[portBase, portBase + portSpan)`. */
export function portWindow(config: Pick<CentralConfig, 'portBase' | 'portSpan'>): { readonly base: number; readonly span: number } {
  return { base: config.portBase, span: config.portSpan }
}

/**
 * The registry itself. Construct one per process, at startup, from the config.
 */
export class NodeRegistry {
  /** nodeId → record. Insertion ordered; callers that need §5.4's order sort. */
  readonly #records = new Map<string, NodeRecord>()
  /** port → nodeId, so "is this port taken" is a lookup rather than a scan. */
  readonly #ports = new Map<number, string>()
  /** nodeId → persisted/assigned listen port, kept in the state file across restarts. */
  readonly #preferred = new Map<string, number>()
  readonly #config: CentralConfig

  constructor(config: CentralConfig, savedPorts: Readonly<Record<string, number>> = {}) {
    this.#config = config
    const used = new Set<number>()
    for (const [nodeId, port] of Object.entries(savedPorts)) {
      if (!isValidNodeId(nodeId)) continue
      if (!Number.isInteger(port) || !this.#inWindow(port)) continue
      if (used.has(port)) continue
      used.add(port)
      this.#preferred.set(nodeId, port)
    }
  }

  /** The saved/assigned port for a node, if any (reused without an OS bind probe). */
  preferredPort(nodeId: string): number | undefined {
    return this.#preferred.get(nodeId)
  }

  /** Current nodeId → listenPort mappings, persisted by the server to `portStateFile`. */
  portAssignments(): Record<string, number> {
    return Object.fromEntries([...this.#preferred.entries()].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)))
  }

  /** Every candidate port for a node, in preference order, before any OS occupancy check. */
  candidatePorts(nodeId: string): number[] {
    const { portBase, portSpan } = this.#config
    const reservedByOthers = new Set<number>()
    for (const [id, port] of this.#preferred) {
      if (id !== nodeId) reservedByOthers.add(port)
    }
    const available = (port: number): boolean =>
      this.#inWindow(port) && !this.#ports.has(port) && !reservedByOthers.has(port)
    const candidates: number[] = []
    const preferred = this.#preferred.get(nodeId)
    if (preferred !== undefined && available(preferred)) candidates.push(preferred)
    const start = fnv1a32(nodeId) % portSpan
    for (let offset = 0; offset < portSpan; offset += 1) {
      const port = portBase + ((start + offset) % portSpan)
      if (preferred !== undefined && port === preferred) continue
      if (available(port)) candidates.push(port)
    }
    return candidates
  }

  #inWindow(port: number): boolean {
    return Number.isInteger(port) && port >= this.#config.portBase && port < this.#config.portBase + this.#config.portSpan
  }

  /** Ids the operator asked this process to refuse. */
  isIgnored(nodeId: string): boolean {
    return this.#config.ignoreNodeIds.includes(nodeId)
  }

  /** Number of records currently held. */
  get size(): number {
    return this.#records.size
  }

  /** The nodeId → record mapping, in first-seen order. */
  get records(): ReadonlyMap<string, NodeRecord> {
    return this.#records
  }

  /** Look up one node by id. */
  get(nodeId: string): NodeRecord | undefined {
    return this.#records.get(nodeId)
  }

  /** Every record, sorted by nodeId in byte order so every node sees the same list (§5.4). */
  sorted(): NodeRecord[] {
    return [...this.#records.values()].sort((left, right) => (left.nodeId < right.nodeId ? -1 : left.nodeId > right.nodeId ? 1 : 0))
  }

  /**
   * Record a node, following the three cases §5.2 allows.
   *
   * A first sighting allocates a port; a re-registration keeps the one it already
   * has and only updates what the node volunteered; an id on the ignore list is
   * dropped — including any record and port it used to hold — so that port can go
   * to somebody else.
   */
  register(nodeId: string, registration: NodeRegistration, now: number, forcedPort?: number): RegistrationOutcome {
    if (this.isIgnored(nodeId)) {
      this.forget(nodeId)
      return { kind: 'ignored' }
    }

    const existing = this.#records.get(nodeId)
    if (existing !== undefined) {
      const record: NodeRecord = {
        ...registration,
        nodeId,
        listenPort: existing.listenPort,
        registeredAt: existing.registeredAt,
        tunnelUp: existing.tunnelUp,
        ...(existing.lastHeartbeatAt === undefined ? {} : { lastHeartbeatAt: existing.lastHeartbeatAt }),
      }
      this.#records.set(nodeId, record)
      return { kind: 'registered', record }
    }

    const listenPort = forcedPort !== undefined && this.#inWindow(forcedPort) && !this.#ports.has(forcedPort)
      ? forcedPort
      : this.#allocatePort(nodeId)
    if (listenPort === undefined) return { kind: 'port-exhausted' }

    const record: NodeRecord = { ...registration, nodeId, listenPort, registeredAt: now, tunnelUp: false }
    this.#records.set(nodeId, record)
    this.#ports.set(listenPort, nodeId)
    this.#preferred.set(nodeId, listenPort)
    return { kind: 'registered', record }
  }

  /**
   * Drop a node and release its port. Called for ignored ids (a config change can
   * put an already-registered id on the list) and by tests that need a clean slate.
   */
  forget(nodeId: string): void {
    const record = this.#records.get(nodeId)
    if (record === undefined) return
    this.#records.delete(nodeId)
    this.#ports.delete(record.listenPort)
    this.#preferred.delete(nodeId)
  }

  /**
   * Record a heartbeat. A node this process has never heard of is the node's
   * problem, not ours — the caller answers 404 and the node re-registers.
   *
   * A launch token that arrives with the beat replaces the one in memory and
   * nothing else happens: §5.8 rule 7 forbids going out to exchange a cookie
   * before a request actually comes back 401.
   */
  heartbeat(nodeId: string, launchToken: string | undefined, now: number): NodeRecord | undefined {
    const record = this.#records.get(nodeId)
    if (record === undefined) return undefined
    const updated: NodeRecord = launchToken !== undefined && launchToken !== ''
      ? { ...record, launchToken, lastHeartbeatAt: now }
      : { ...record, lastHeartbeatAt: now }
    this.#records.set(nodeId, updated)
    return updated
  }

  /** Store the probe that followed a heartbeat. A failed probe never changes online-ness (§5.3). */
  recordProbe(nodeId: string, tunnelUp: boolean): void {
    const record = this.#records.get(nodeId)
    if (record === undefined) return
    this.#records.set(nodeId, { ...record, tunnelUp })
  }

  /** A node is online while its last heartbeat is inside the fixed 90-second window (§5.4). */
  isOnline(record: NodeRecord, now: number): boolean {
    if (record.lastHeartbeatAt === undefined) return false
    return now - record.lastHeartbeatAt <= OFFLINE_AFTER_MS
  }

  /** True when the center may forward to this node right now (§5.7's 502 rule). */
  isReachable(record: NodeRecord, now: number): boolean {
    return this.isOnline(record, now) && record.tunnelUp
  }

  /**
   * Walk the port window from the node's FNV-1a start point until a free port turns
   * up, wrapping at the top. Every port in the window is tried once, so an exhausted
   * window costs one full walk and then 409.
   */
  #allocatePort(nodeId: string): number | undefined {
    return this.candidatePorts(nodeId)[0]
  }
}
