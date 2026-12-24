/**
 * 节点宿主插件：登记 body、心跳、五条同源代理与连接页拼装。
 *
 * 全部走真实 HTTP 语义：假的中心是本地 http 服务，假 connection 只提供
 * 准入、带令牌入口与可信主机；设置服务是一份内存文档。没有真中心、没有
 * 真令牌、没有真 SSH。
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply, createCentralNode, Config } from '../src/central-node.ts'
import {
  CENTRAL_CONNECT_PATH,
  CENTRAL_LEGACY_CLEANUP_PATH,
  CENTRAL_MACHINE_ID_KEY,
  CENTRAL_NODES_PATH,
  CENTRAL_SWITCH_PATH,
  CENTRAL_TUNNEL_PATH,
  CENTRAL_SSH_KEY,
  CENTRAL_TITLE_KEY,
  CENTRAL_TITLE_PATH,
} from '../src/central-keys.ts'
import { computeMachineId } from '../src/machine-id.ts'
import { FULL_UI_PAIR_PATH, HOST_ACCESS_ORIGIN_KEY } from '../src/federation-keys.ts'
import { launchdPlist, systemdUnit, tunnelCommand, LAUNCHD_PLIST_PATH, SYSTEMD_UNIT_PATH } from '../src/central-command.ts'

// Use an ordinary test file for the path/readability check; no test launches SSH.
const managedTunnelSsh = { target: 'trusted.example.com', user: 'tunnel', port: 2222, identityFile: fileURLToPath(import.meta.url) }

type Seen = {
  readonly method: string
  readonly path: string
  readonly headers: Record<string, string | string[] | undefined>
  readonly body: unknown
}

type Central = {
  readonly origin: string
  readonly seen: Seen[]
  /** Simulate a center restart losing its in-memory registry. */
  forget(): void
  close(): Promise<void>
}

const servers: Server[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
    server.close(() => { resolve() })
  })))
})

/** A central stand-in that records every request and answers the §5 shapes. */
async function createCentral(options: {
  nodes?: unknown
  switchReply?: unknown
  listenPort?: number
  tunnelUp?: boolean
  sharedToken?: string
} = {}): Promise<Central> {
  const seen: Seen[] = []
  const token = options.sharedToken ?? 'shared-secret'
  let registered = false
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const raw = Buffer.concat(chunks).toString('utf8')
    let body: unknown
    try {
      body = raw === '' ? undefined : JSON.parse(raw)
    } catch {
      body = raw
    }
    seen.push({ method: req.method ?? '', path: req.url ?? '', headers: req.headers, body })
    const reply = (status: number, value: unknown): void => {
      const text = JSON.stringify(value)
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(text)
    }
    if (req.headers.authorization !== `Bearer ${token}`) return reply(401, { error: 'unauthorized' })
    if (req.method === 'POST' && req.url === '/central/v1/register') {
      const record = typeof body === 'object' && body !== null ? body as Record<string, unknown> : {}
      const ssh = typeof record['ssh'] === 'object' && record['ssh'] !== null ? record['ssh'] as Record<string, unknown> : {}
      if (typeof record['nodeId'] !== 'string' || typeof ssh['target'] !== 'string' || ssh['target'] === ''
        || typeof ssh['user'] !== 'string' || ssh['user'] === '') {
        return reply(400, { error: 'bad-request' })
      }
      registered = true
      return reply(200, {
        nodeId: record['nodeId'],
        listenPort: options.listenPort ?? 19_000,
        heartbeatIntervalSec: 30,
        offlineAfterSec: 90,
        ignored: false,
      })
    }
    if (req.method === 'POST' && req.url === '/central/v1/heartbeat') {
      if (!registered) return reply(404, { error: 'unknown-node' })
      return reply(200, {
        nodeId: (body as Record<string, unknown>)['nodeId'],
        listenPort: options.listenPort ?? 19_000,
        tunnelUp: options.tunnelUp ?? true,
        offlineAfterSec: 90,
      })
    }
    if (req.method === 'GET' && req.url === '/central/v1/nodes') {
      return reply(200, options.nodes ?? {
        nodes: [{
          nodeId: 'macbook',
          title: '工作室主机',
          online: true,
          tunnelUp: true,
          lastHeartbeatAt: 1_700_000_000_000,
          // 中心多给的字段：代理要说「不认识就删」。
          listenPort: 19_000,
          ssh: { target: 'harbor.example.com', user: 'tunnel' },
          launchTokenPresent: true,
        }],
        extra: 'drop-me',
      })
    }
    if (req.method === 'POST' && req.url === '/central/v1/switch') {
      return reply(200, options.switchReply ?? { grant: 'one-shot', toNodeId: 'remote', expiresAt: 0, ignored: 'drop-me' })
    }
    return reply(404, { error: 'not-found' })
  })
  servers.push(server)
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
  const address = server.address() as AddressInfo
  return {
    origin: `http://127.0.0.1:${String(address.port)}`,
    seen,
    forget: () => { registered = false },
    close: () => new Promise<void>(resolve => { server.close(() => { resolve() }) }),
  }
}

type SettingsHarness = {
  data: Map<string, string>
  mutateCalls: Array<{ ops: readonly unknown[]; revision: number | undefined }>
  face: {
    describe(): Promise<unknown>
    mutate(ns: string, ops: readonly unknown[], revision?: number): Promise<unknown>
  }
}

function createSettings(initial: Record<string, string>): SettingsHarness {
  const data = new Map(Object.entries(initial))
  const mutateCalls: Array<{ ops: readonly unknown[]; revision: number | undefined }> = []
  let revision = 1
  return {
    data,
    mutateCalls,
    face: {
      describe: async () => [{
        ns: 'threadharbor-host-store',
        value: { data: Object.fromEntries(data) },
        revision,
      }],
      mutate: async (_ns: string, ops: readonly unknown[], expectedRevision?: number) => {
        mutateCalls.push({ ops, revision: expectedRevision })
        for (const raw of ops) {
          const op = raw as { op?: string; path?: unknown; value?: unknown }
          if (!Array.isArray(op.path) || op.path[0] !== 'data' || typeof op.path[1] !== 'string') continue
          if (op.op === 'set' && typeof op.value === 'string') data.set(op.path[1], op.value)
          if (op.op === 'unset') data.delete(op.path[1])
        }
        revision += 1
        return {}
      },
    },
  }
}

type ConnectionHarness = {
  admit(req: IncomingMessage): { peer: unknown } | { rejection: 401 | 403 }
  authenticatedUrl(baseUrl: string): string
  trustedHosts?: readonly string[]
}

function createConnection(options: { trustedHosts?: readonly string[]; token?: string; reject?: 401 } = {}): ConnectionHarness {
  return {
    admit: () => (options.reject === undefined ? { peer: {} } : { rejection: options.reject }),
    authenticatedUrl: (baseUrl: string) => `${baseUrl}?token=${options.token ?? 'launch-token-1'}`,
    ...(options.trustedHosts === undefined ? {} : { trustedHosts: options.trustedHosts }),
  }
}

function configFor(origin: string): Config {
  return {
    centralBaseUrl: origin,
    sharedToken: 'shared-secret',
    nodeId: 'macbook',
    dshPort: 3080,
  }
}

const fullSettings = (): Record<string, string> => ({
  [CENTRAL_TITLE_KEY]: '工作室主机',
  [CENTRAL_SSH_KEY]: JSON.stringify({
    target: 'harbor.example.com',
    port: 2222,
    user: 'tunnel',
    identityFile: '~/.ssh/id_ed25519',
    proxyJump: 'bastion',
  }),
})

type Reply = { status: number; body: string; headers: Record<string, unknown> }

/** Invoke one runtime handler the way webServer would. */
async function invoke(
  handler: RouteHandler,
  method: string,
  body?: unknown,
  headers: Record<string, string> = {},
  peer?: unknown,
): Promise<Reply> {
  const payload = body === undefined ? '' : JSON.stringify(body)
  const req = Object.assign(Readable.from([Buffer.from(payload)]), {
    method,
    headers: { host: '127.0.0.1:3080', ...headers },
    socket: { encrypted: false },
  }) as unknown as IncomingMessage
  const chunks: Buffer[] = []
  const reply: Reply = { status: 0, body: '', headers: {} }
  const res = {
    writeHead(status: number, outgoing: Record<string, unknown> = {}) {
      reply.status = status
      reply.headers = outgoing
      return res
    },
    end(data?: string) {
      if (data !== undefined) chunks.push(Buffer.from(data))
    },
  } as unknown as ServerResponse
  await handler(req, res, peer)
  reply.body = Buffer.concat(chunks).toString('utf8')
  return reply
}

const jsonBody = (reply: Reply): unknown => JSON.parse(reply.body)

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

type RouteHandler = (req: IncomingMessage, res: ServerResponse, peer?: unknown) => void | Promise<void>

function applyNode(options: {
  config: Config
  settings: SettingsHarness
  webPort?: number
  connection: Record<string, unknown>
  emit?: (subject: unknown, event: string, baseUrl: string, entries: unknown[]) => void
}): {
  invokeRoute(path: string, method: string, req?: { headers?: Record<string, string>; peer?: unknown }): Promise<Reply>
  dispose(): void
} {
  const handlers = new Map<string, RouteHandler>()
  const disposers: Array<() => void> = []
  const webServer = {
    port: options.webPort,
    register(route: { kind: string; path: string; handler: RouteHandler }) {
      handlers.set(route.path, route.handler)
      return () => { handlers.delete(route.path) }
    },
  }
  const ctx: Record<string, unknown> = {
    effect(run: () => unknown) {
      const dispose = run()
      if (typeof dispose === 'function') disposers.push(dispose as () => void)
    },
    webServer,
    connection: options.connection,
    inject(names: readonly string[], run: (child: unknown) => void) {
      if (names.includes('settings')) run({ settings: options.settings.face })
    },
  }
  if (options.emit !== undefined) {
    ctx['emit'] = (subject: unknown, event: string, baseUrl: string, entries: unknown[]) =>
      options.emit!(subject, event, baseUrl, entries)
  }
  apply(ctx, options.config)
  return {
    async invokeRoute(path, method, req = {}) {
      const handler = handlers.get(path)
      if (handler === undefined) throw new Error(`route not registered: ${path}`)
      return invoke(handler, method, undefined, req.headers ?? {}, req.peer)
    },
    dispose() {
      for (const dispose of disposers.reverse()) dispose()
    },
  }
}

describe('登记与心跳', () => {
  it('登记 body 形状：id/标题/端口/启动令牌/ssh 事实，启动令牌取自带令牌入口', async () => {
    const central = await createCentral()
    const settings = createSettings(fullSettings())
    const readPort = vi.fn(() => 50422)
    const createTunnel = vi.fn(() => { throw new Error('manual mode must not initialize SSH') })
    const runtime = createCentralNode({
      config: { ...configFor(central.origin), register: true },
      settings: () => settings.face,
      connection: createConnection({ trustedHosts: ['harbor.example.com'] }),
      listenPort: readPort,
      createTunnel,
      intervalMs: 5,
      log: () => {},
    })
    try {
      await runtime.tick()
      const register = central.seen.find(entry => entry.path === '/central/v1/register')
      expect(register?.method).toBe('POST')
      expect(register?.headers.authorization).toBe('Bearer shared-secret')
      expect(register?.body).toEqual({
        nodeId: 'macbook',
        title: '工作室主机',
        dshPort: 3080,
        launchToken: 'launch-token-1',
        machineId: computeMachineId(),
        ssh: {
          target: 'harbor.example.com',
          port: 2222,
          user: 'tunnel',
          identityFile: '~/.ssh/id_ed25519',
          proxyJump: 'bastion',
        },
      })
      expect(runtime.state().listenPort).toBe(19_000)
      expect(runtime.state().registrationError).toBeUndefined()

      // 第二次：同一令牌，心跳不再重复送 launchToken（设计 §5.3）。
      await runtime.tick()
      const heartbeat = central.seen.find(entry => entry.path === '/central/v1/heartbeat')
      expect(heartbeat?.body).toEqual({ nodeId: 'macbook' })
      expect(runtime.state().tunnelUp).toBe(true)
      expect(readPort).not.toHaveBeenCalled()
      expect(createTunnel).not.toHaveBeenCalled()
    } finally {
      runtime.stop()
      await central.close()
    }
  })

  it('等到实际端口就绪再登记，端口变化后用新端口重登记', async () => {
    const central = await createCentral()
    const settings = createSettings(fullSettings())
    const authenticatedUrl = vi.fn(createConnection().authenticatedUrl)
    let localPort = 0
    const runtime = createCentralNode({
      config: { centralBaseUrl: central.origin, sharedToken: 'shared-secret', nodeId: 'desktop', register: true },
      settings: () => settings.face,
      connection: { ...createConnection({ trustedHosts: [new URL(central.origin).host] }), authenticatedUrl },
      listenPort: () => localPort,
      log: () => {},
    })
    try {
      await runtime.tick()
      expect(central.seen).toEqual([])
      expect(runtime.state().registrationError).toBe('dsh-port-unresolved')
      localPort = 50_422
      await runtime.tick()
      await runtime.tick()
      expect(central.seen.map(entry => entry.path)).toEqual(['/central/v1/register', '/central/v1/heartbeat'])
      expect(central.seen[0]?.body).toMatchObject({ dshPort: 50_422, launchToken: 'launch-token-1' })
      expect(authenticatedUrl).toHaveBeenCalledWith('http://127.0.0.1:50422/')
      expect(jsonBody(await invoke(runtime.handleConnect, 'GET'))).toMatchObject({
        ready: true, command: expect.stringContaining('127.0.0.1:19000:127.0.0.1:50422'),
      })
      localPort = 50_423
      await runtime.tick()
      expect(central.seen[2]?.body).toMatchObject({ dshPort: 50_423 })
    } finally {
      runtime.stop()
      await central.close()
    }
  })

  it('未登记的自管请求不会启动 SSH，连接页明确显示所缺配置', async () => {
    const central = await createCentral()
    const settings = createSettings(fullSettings())
    const listenPort = vi.fn(() => 50_422)
    const createTunnel = vi.fn(() => { throw new Error('observer must not initialize SSH') })
    const log = vi.fn()
    const runtime = createCentralNode({
      config: { centralBaseUrl: central.origin, sharedToken: 'shared-secret', nodeId: 'desktop', managedTunnel: true },
      settings: () => settings.face,
      connection: createConnection(),
      listenPort,
      createTunnel,
      log,
    })
    try {
      await runtime.tick()
      expect(runtime.state().registrationError).toBe('managed-tunnel-needs-register')
      expect(log).toHaveBeenCalledWith(expect.stringContaining('register: true'))
      expect(jsonBody(await invoke(runtime.handleConnect, 'GET'))).toMatchObject({
        managedTunnel: true, tunnel: { state: 'off' }, missing: expect.arrayContaining([expect.objectContaining({ key: 'register' })]),
      })
      expect(central.seen).toEqual([])
      expect(listenPort).not.toHaveBeenCalled()
      expect(createTunnel).not.toHaveBeenCalled()
    } finally {
      runtime.stop()
      await central.close()
    }
  })

  it('自管模式按登记端口、心跳端口与可信 SSH 事实协调隧道，卸载时停止', async () => {
    const options = { listenPort: 19_000 }
    const central = await createCentral(options)
    const settings = createSettings(fullSettings())
    const reconcile = vi.fn()
    const dispose = vi.fn()
    const createTunnel = vi.fn(() => ({ reconcile, dispose, status: () => ({ state: 'running' as const, attempts: 0 }) }))
    const runtime = createCentralNode({
      config: { centralBaseUrl: central.origin, sharedToken: 'shared-secret', nodeId: 'desktop', register: true, managedTunnel: true, managedTunnelSsh },
      settings: () => settings.face,
      connection: createConnection({ trustedHosts: [new URL(central.origin).host] }),
      listenPort: () => 50_422,
      createTunnel,
      log: () => {},
    })
    try {
      expect(createTunnel).not.toHaveBeenCalled()
      await runtime.tick()
      expect(central.seen[0]?.body).toMatchObject({ ssh: managedTunnelSsh })
      expect(createTunnel).toHaveBeenCalledTimes(1)
      expect(reconcile).toHaveBeenLastCalledWith({
        listenPort: 19_000, dshPort: 50_422, ssh: expect.objectContaining({ port: 2222, user: 'tunnel' }),
      })
      const data = jsonBody(await invoke(runtime.handleConnect, 'GET'))
      expect(data).toMatchObject({ ready: true, managedTunnel: true, tunnel: { state: 'running', attempts: 0 } })
      for (const key of ['command', 'systemd', 'launchd']) expect(data).not.toHaveProperty(key)
      options.listenPort = 19_001
      settings.data.set(CENTRAL_SSH_KEY, JSON.stringify({ target: 'harbor.example.com', user: 'replacement' }))
      await runtime.tick()
      expect(reconcile).toHaveBeenLastCalledWith({
        listenPort: 19_001, dshPort: 50_422, ssh: managedTunnelSsh,
      })
      const saved = await invoke(runtime.handleTitle, 'POST', { title: '新名字' })
      expect(jsonBody(saved)).toEqual({ title: '新名字', synced: true })
      expect(central.seen.at(-1)?.body).toMatchObject({ title: '新名字', ssh: managedTunnelSsh })
      settings.data.delete(CENTRAL_SSH_KEY)
      await runtime.tick()
      expect(reconcile).toHaveBeenLastCalledWith({ listenPort: 19_001, dshPort: 50_422, ssh: managedTunnelSsh })
    } finally {
      runtime.stop()
      await central.close()
    }
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('填了固定 dshPort 的旧节点开自管隧道时仍按配置端口登记，不读实际监听端口', async () => {
    const options = { listenPort: 19_000 }
    const central = await createCentral(options)
    const settings = createSettings(fullSettings())
    const readPort = vi.fn(() => 50_422)
    const reconcile = vi.fn()
    const dispose = vi.fn()
    const createTunnel = vi.fn(() => ({ reconcile, dispose, status: () => ({ state: 'running' as const, attempts: 0 }) }))
    const runtime = createCentralNode({
      config: { centralBaseUrl: central.origin, sharedToken: 'shared-secret', nodeId: 'macbook', dshPort: 3080, managedTunnel: true, managedTunnelSsh },
      settings: () => settings.face,
      connection: createConnection({ trustedHosts: [new URL(central.origin).host] }),
      listenPort: readPort,
      createTunnel,
      log: () => {},
    })
    try {
      await runtime.tick()
      expect(central.seen[0]?.body).toMatchObject({ dshPort: 3080 })
      expect(readPort).not.toHaveBeenCalled()
      expect(reconcile).toHaveBeenLastCalledWith({
        listenPort: 19_000, dshPort: 3080, ssh: expect.objectContaining({ port: 2222, user: 'tunnel' }),
      })
    } finally {
      runtime.stop()
      await central.close()
    }
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('插件卸载时即便登记请求还未返回，也不再启动隧道', async () => {
    const settings = createSettings(fullSettings())
    const config = Config({ centralBaseUrl: 'https://center.example', sharedToken: 'shared-secret', nodeId: 'desktop', register: true, managedTunnel: true, managedTunnelSsh })
    expect(config).not.toHaveProperty('dshPort')
    const reply = Promise.withResolvers<Response>()
    const fetch = vi.fn(() => reply.promise)
    const createTunnel = vi.fn(() => { throw new Error('unloaded plugin must not start SSH') })
    const runtime = createCentralNode({
      config: config as Config,
      settings: () => settings.face,
      connection: createConnection(),
      listenPort: () => 50_422,
      createTunnel,
      fetch,
      log: () => {},
    })
    const pending = runtime.tick()
    try {
      await waitFor(() => fetch.mock.calls.length === 1)
      runtime.stop()
      reply.resolve(Response.json({ listenPort: 19_000 }))
      await pending
      expect(createTunnel).not.toHaveBeenCalled()
    } finally {
      runtime.stop()
      reply.resolve(Response.json({ listenPort: 19_000 }))
      await pending
    }
  })

  it.each([
    [undefined, 'set managedTunnelSsh'],
    [{ ...managedTunnelSsh, target: '-oProxyCommand=unexpected' }, 'managedTunnelSsh.target'],
    [{ ...managedTunnelSsh, user: 'tunnel\n' }, 'managedTunnelSsh.user'],
    [{ ...managedTunnelSsh, proxyJump: 'tunnel@bastion.example:22' }, 'managedTunnelSsh.proxyJump is not supported; use a direct SSH connection'],
    [{ ...managedTunnelSsh, proxyJump: null }, 'managedTunnelSsh.proxyJump is not supported'],
    [{ ...managedTunnelSsh, identityFile: '/nonexistent/th-test-key-do-not-log' }, 'managedTunnelSsh.identityFile'],
  ])('拒绝不完整或不安全的自管 SSH，不回退到浏览器设置', async (configSsh, reason) => {
    const settings = createSettings(fullSettings())
    const fetch = vi.fn()
    const createTunnel = vi.fn()
    const log = vi.fn()
    const runtime = createCentralNode({
      config: { ...configFor('https://center.example'), managedTunnel: true, managedTunnelSsh: configSsh },
      settings: () => settings.face, connection: createConnection(), fetch, createTunnel, log,
    })
    try {
      await runtime.tick()
      expect(runtime.state().registrationError).toBe('managed-tunnel-ssh-invalid')
      expect(fetch).not.toHaveBeenCalled()
      expect(createTunnel).not.toHaveBeenCalled()
      expect(log).toHaveBeenCalledWith(expect.stringContaining(reason))
      expect(JSON.stringify(log.mock.calls)).not.toMatch(/do-not-log|ProxyCommand=unexpected/)
      expect(jsonBody(await invoke(runtime.handleConnect, 'GET'))).toMatchObject({
        managedTunnel: true, tunnel: { state: 'off' },
        missing: expect.arrayContaining([{ key: 'managedTunnelSsh', where: expect.stringContaining(reason) }]),
      })
    } finally {
      runtime.stop()
    }
  })

  it('共享令牌与启动令牌都不写进设置字典', async () => {
    const central = await createCentral()
    const initial = fullSettings()
    const settings = createSettings(initial)
    const runtime = createCentralNode({
      config: configFor(central.origin),
      settings: () => settings.face,
      connection: createConnection({ trustedHosts: ['harbor.example.com'] }),
      log: () => {},
    })
    try {
      await runtime.tick()
      await runtime.tick()
      expect(Object.fromEntries(settings.data)).toEqual(initial)
      const stored = JSON.stringify(Object.fromEntries(settings.data))
      expect(stored).not.toContain('shared-secret')
      expect(stored).not.toContain('launch-token-1')
      expect(settings.mutateCalls).toEqual([])
    } finally {
      runtime.stop()
      await central.close()
    }
  })

  it('登记被 400 拒掉时不崩，错误留给连接页', async () => {
    const central = await createCentral()
    const settings = createSettings({ [CENTRAL_TITLE_KEY]: '无 SSH 事实' })
    const runtime = createCentralNode({
      config: configFor(central.origin),
      settings: () => settings.face,
      connection: createConnection({ trustedHosts: ['harbor.example.com'] }),
      log: () => {},
    })
    try {
      await runtime.tick()
      expect(runtime.state().listenPort).toBeUndefined()
      expect(runtime.state().registrationError).toBe('bad-request')
    } finally {
      runtime.stop()
      await central.close()
    }
  })
})

describe('同源代理', () => {
  it('节点列表：只回认识的字段，并补 pageNodeId 与归一后的中心地址', async () => {
    const central = await createCentral()
    const settings = createSettings(fullSettings())
    const runtime = createCentralNode({
      config: configFor(`  ${central.origin}/ignored/?token=private#secret  `),
      settings: () => settings.face,
      connection: createConnection(),
      log: () => {},
    })
    try {
      const reply = await invoke(runtime.handleNodes, 'GET')
      expect(reply.status).toBe(200)
      expect(reply.headers['cache-control']).toBe('no-store')
      const listed = jsonBody(reply) as Record<string, unknown>
      expect(listed).toEqual({
        nodes: [{
          nodeId: 'macbook',
          title: '工作室主机',
          online: true,
          tunnelUp: true,
          lastHeartbeatAt: 1_700_000_000_000,
        }],
        pageNodeId: 'macbook',
        centralBaseUrl: central.origin,
        selfMachineId: computeMachineId(),
      })
      expect((listed['nodes'] as Array<Record<string, unknown>>)[0]).not.toHaveProperty('machineId')
    } finally {
      runtime.stop()
      await central.close()
    }
  })

  it('切换：浏览器仍发 { nodeId }，转中心发 { fromNodeId, toNodeId }，应答只回 { path }', async () => {
    const central = await createCentral()
    const settings = createSettings(fullSettings())
    const runtime = createCentralNode({
      config: configFor(central.origin),
      settings: () => settings.face,
      connection: createConnection(),
      log: () => {},
    })
    try {
      const reply = await invoke(runtime.handleSwitch, 'POST', { nodeId: 'remote' })
      expect(reply.status).toBe(200)
      expect(jsonBody(reply)).toEqual({ path: '/h/remote/?switch=one-shot' })
      const forwarded = central.seen.find(entry => entry.path === '/central/v1/switch')
      expect(forwarded?.body).toEqual({ fromNodeId: 'macbook', toNodeId: 'remote' })
    } finally {
      runtime.stop()
      await central.close()
    }
  })

  it('节点列表透传中心 webMode 与行内 webPort；旧中心缺字段时不补', async () => {
    const central = await createCentral({
      nodes: {
        webMode: 'port',
        nodes: [{
          nodeId: 'macbook',
          title: '工作室主机',
          online: true,
          tunnelUp: true,
          lastHeartbeatAt: 1,
          webPort: 29_915,
          listenPort: 19_915,
        }],
      },
    })
    const settings = createSettings(fullSettings())
    const runtime = createCentralNode({
      config: configFor(central.origin),
      settings: () => settings.face,
      connection: createConnection(),
      log: () => {},
    })
    const oldCentral = await createCentral({
      nodes: {
        nodes: [{
          nodeId: 'macbook',
          title: '工作室主机',
          online: true,
          tunnelUp: true,
          lastHeartbeatAt: 1,
          webPort: 'not-a-port',
        }],
      },
    })
    const oldRuntime = createCentralNode({
      config: configFor(oldCentral.origin),
      settings: () => settings.face,
      connection: createConnection(),
      log: () => {},
    })
    try {
      const listed = jsonBody(await invoke(runtime.handleNodes, 'GET')) as Record<string, unknown>
      expect(listed['webMode']).toBe('port')
      expect((listed['nodes'] as Array<Record<string, unknown>>)[0]?.['webPort']).toBe(29_915)
      expect((listed['nodes'] as Array<Record<string, unknown>>)[0]).not.toHaveProperty('listenPort')

      const oldListed = jsonBody(await invoke(oldRuntime.handleNodes, 'GET')) as Record<string, unknown>
      expect(oldListed).not.toHaveProperty('webMode')
      expect((oldListed['nodes'] as Array<Record<string, unknown>>)[0]).not.toHaveProperty('webPort')
    } finally {
      runtime.stop()
      oldRuntime.stop()
      await central.close()
      await oldCentral.close()
    }
  })

  it('切换 port 模式：用 centralBaseUrl 的协议与主机加 toWebPort 拼出 url，只回 { url }', async () => {
    const central = await createCentral({
      switchReply: { grant: 'one-shot', toNodeId: 'remote', expiresAt: 0, webMode: 'port', toWebPort: 29_915, ignored: 'drop-me' },
    })
    const settings = createSettings(fullSettings())
    const runtime = createCentralNode({
      config: configFor(central.origin),
      settings: () => settings.face,
      connection: createConnection(),
      log: () => {},
    })
    try {
      const reply = await invoke(runtime.handleSwitch, 'POST', { nodeId: 'remote' })
      expect(reply.status).toBe(200)
      const origin = new URL(central.origin)
      expect(jsonBody(reply)).toEqual({ url: `${origin.protocol}//${origin.hostname}:29915/?switch=one-shot` })
      const forwarded = central.seen.find(entry => entry.path === '/central/v1/switch')
      expect(forwarded?.body).toEqual({ fromNodeId: 'macbook', toNodeId: 'remote' })
    } finally {
      runtime.stop()
      await central.close()
    }
  })

  it('切换 port 模式缺 toWebPort 或 webMode 为 path 时：前者 502，后者仍回 path', async () => {
    const missingPort = await createCentral({
      switchReply: { grant: 'one-shot', toNodeId: 'remote', expiresAt: 0, webMode: 'port' },
    })
    const pathMode = await createCentral({
      switchReply: { grant: 'one-shot', toNodeId: 'remote', expiresAt: 0, webMode: 'path', toWebPort: 29_915 },
    })
    const settings = createSettings(fullSettings())
    const badRuntime = createCentralNode({
      config: configFor(missingPort.origin),
      settings: () => settings.face,
      connection: createConnection(),
      log: () => {},
    })
    const pathRuntime = createCentralNode({
      config: configFor(pathMode.origin),
      settings: () => settings.face,
      connection: createConnection(),
      log: () => {},
    })
    try {
      const refused = await invoke(badRuntime.handleSwitch, 'POST', { nodeId: 'remote' })
      expect(refused.status).toBe(502)
      expect(jsonBody(refused)).toEqual({ error: 'central-bad-response' })

      const legacy = await invoke(pathRuntime.handleSwitch, 'POST', { nodeId: 'remote' })
      expect(legacy.status).toBe(200)
      expect(jsonBody(legacy)).toEqual({ path: '/h/remote/?switch=one-shot' })
    } finally {
      badRuntime.stop()
      pathRuntime.stop()
      await missingPort.close()
      await pathMode.close()
    }
  })

  it('只看不做节点：地址与令牌齐了列表可用，缺配置回 503', async () => {
    const central = await createCentral()
    const settings = createSettings(fullSettings())
    const observer = createCentralNode({
      config: { centralBaseUrl: central.origin, sharedToken: 'shared-secret', nodeId: 'desktop' },
      settings: () => settings.face,
      connection: createConnection(),
      log: () => {},
    })
    const bare = createCentralNode({
      config: { centralBaseUrl: '', sharedToken: '', nodeId: '' },
      settings: () => settings.face,
      connection: createConnection(),
      log: () => {},
    })
    try {
      const listed = await invoke(observer.handleNodes, 'GET')
      expect(listed.status).toBe(200)
      const refused = await invoke(bare.handleNodes, 'GET')
      expect(refused.status).toBe(503)
      expect(jsonBody(refused)).toMatchObject({ error: 'central-not-configured' })
    } finally {
      observer.stop()
      bare.stop()
      await central.close()
    }
  })

  it('host-store dsh.central.machineId 覆盖机器指纹，并随登记与 selfMachineId 生效', async () => {
    const central = await createCentral()
    const settings = createSettings({ ...fullSettings(), [CENTRAL_MACHINE_ID_KEY]: 'custom-vm-id' })
    const runtime = createCentralNode({
      config: configFor(central.origin),
      settings: () => settings.face,
      connection: createConnection({ trustedHosts: [new URL(central.origin).host] }),
      log: () => {},
    })
    try {
      await runtime.tick()
      const register = central.seen.find(entry => entry.path === '/central/v1/register')
      expect((register?.body as Record<string, unknown>)['machineId']).toBe(computeMachineId('custom-vm-id'))
      const reply = await invoke(runtime.handleNodes, 'GET')
      expect(jsonBody(reply)).toMatchObject({ selfMachineId: computeMachineId('custom-vm-id') })
    } finally {
      runtime.stop()
      await central.close()
    }
  })

  it('列表行透传中心下发的 machineId；旧中心无字段时省略该属性', async () => {
    const withMachine = await createCentral({
      nodes: {
        nodes: [{
          nodeId: 'macbook', title: '工作室主机', online: true, tunnelUp: true,
          lastHeartbeatAt: 1, machineId: 'hashed-other-machine',
        }],
      },
    })
    const settings = createSettings(fullSettings())
    const runtime = createCentralNode({
      config: configFor(withMachine.origin),
      settings: () => settings.face,
      connection: createConnection({ trustedHosts: [new URL(withMachine.origin).host] }),
      log: () => {},
    })
    try {
      const reply = await invoke(runtime.handleNodes, 'GET')
      const body = jsonBody(reply) as { nodes: Array<Record<string, unknown>>; selfMachineId: string }
      expect(body.nodes[0]?.['machineId']).toBe('hashed-other-machine')
      expect(body.selfMachineId).toBe(computeMachineId())
    } finally {
      runtime.stop()
      await withMachine.close()
    }
  })

  it('隧道探测：回最近一次心跳的 tunnelUp；没心跳过就是 null', async () => {
    const central = await createCentral({ tunnelUp: false })
    const settings = createSettings(fullSettings())
    const runtime = createCentralNode({
      config: configFor(central.origin),
      settings: () => settings.face,
      connection: createConnection(),
      log: () => {},
    })
    try {
      expect(jsonBody(await invoke(runtime.handleTunnel, 'GET'))).toEqual({ tunnelUp: null })
      await runtime.tick()
      await runtime.tick()
      expect(jsonBody(await invoke(runtime.handleTunnel, 'GET'))).toEqual({ tunnelUp: false })
    } finally {
      runtime.stop()
      await central.close()
    }
  })

  it('浏览器未过准入时拒绝，不转发中心', async () => {
    const central = await createCentral()
    const settings = createSettings(fullSettings())
    const runtime = createCentralNode({
      config: configFor(central.origin),
      settings: () => settings.face,
      connection: createConnection({ reject: 401 }),
      log: () => {},
    })
    try {
      const reply = await invoke(runtime.handleNodes, 'GET')
      expect(reply.status).toBe(401)
      expect(central.seen).toEqual([])
    } finally {
      runtime.stop()
      await central.close()
    }
  })

  it('0.3.0 宿主传入第三参 peer 时直接使用 peer，不再调用 connection.admit', async () => {
    const central = await createCentral()
    const settings = createSettings(fullSettings())
    const runtime = createCentralNode({
      config: configFor(central.origin),
      settings: () => settings.face,
      connection: {
        admit: () => { throw new Error('cannot get property "connection.authentication" without inject') },
        authenticatedUrl: baseUrl => `${baseUrl}?token=launch-token-1`,
      },
      log: () => {},
    })
    try {
      const reply = await invoke(runtime.handleNodes, 'GET', undefined, {}, {})
      expect(reply.status).toBe(200)
    } finally {
      runtime.stop()
      await central.close()
    }
  })
})

describe('连接页', () => {
  it('缺项补齐后给命令：含 proxyJump、私钥、SSH 端口与两端端口', async () => {
    const central = await createCentral()
    const settings = createSettings(fullSettings())
    const runtime = createCentralNode({
      config: configFor(central.origin),
      settings: () => settings.face,
      // 可信主机按「主机:端口」匹配中心地址，模拟 --trusted-host 已带上。
      connection: createConnection({ trustedHosts: [new URL(central.origin).host] }),
      log: () => {},
    })
    try {
      await runtime.tick()
      await runtime.tick()
      const data = jsonBody(await invoke(runtime.handleConnect, 'GET')) as Record<string, unknown>
      expect(data['ready']).toBe(true)
      expect(data['missing']).toEqual([])
      expect(data['listenPort']).toBe(19_000)
      expect(data['tunnelUp']).toBe(true)
      const command = data['command'] as string
      expect(command).toContain('-J bastion')
      expect(command).toContain('-i ~/.ssh/id_ed25519')
      expect(command).toContain('-p 2222')
      expect(command).toContain('-R 127.0.0.1:19000:127.0.0.1:3080')
      expect(command).toContain('tunnel@harbor.example.com')
      if (process.platform === 'linux') {
        const unit = data['systemd'] as { path: string; content: string }
        expect(unit.path).toBe(SYSTEMD_UNIT_PATH)
        expect(unit.content).toContain('ExecStart=/usr/bin/ssh -N -T')
      } else if (process.platform === 'darwin') {
        const plist = data['launchd'] as { path: string; content: string }
        expect(plist.path).toBe(LAUNCHD_PLIST_PATH)
        expect(plist.content).toContain('<string>com.threadharbor.tunnel</string>')
        expect(plist.content).toContain('<string>127.0.0.1:19000:127.0.0.1:3080</string>')
      }
    } finally {
      runtime.stop()
      await central.close()
    }
  })

  it('缺显示名、SSH 事实、中心端口、可信主机时逐项列出，不给命令', async () => {
    const central = await createCentral()
    const settings = createSettings({})
    const runtime = createCentralNode({
      config: configFor(central.origin),
      settings: () => settings.face,
      connection: createConnection({ trustedHosts: ['other.example.com'] }),
      log: () => {},
    })
    try {
      await runtime.tick()
      const data = jsonBody(await invoke(runtime.handleConnect, 'GET')) as {
        ready: boolean
        missing: Array<{ key: string; where: string }>
        command?: string
      }
      expect(data.ready).toBe(false)
      expect(data.missing.map(entry => entry.key).sort()).toEqual([
        'listenPort',
        'sshTarget',
        'sshUser',
        'title',
        'trustedHost',
      ])
      expect(data.command).toBeUndefined()
      const listenPort = data.missing.find(entry => entry.key === 'listenPort')
      expect(listenPort?.where).toContain('bad-request')
    } finally {
      runtime.stop()
      await central.close()
    }
  })

  it('命令与系统服务文本：systemd 与 launchd 都按 §8.2–§8.4 拼装', () => {
    const facts = {
      listenPort: 19_000,
      dshPort: 3080,
      ssh: {
        target: 'harbor.example.com',
        port: 2222,
        user: 'tunnel',
        identityFile: '/home/good/.ssh/id_ed25519',
        proxyJump: 'bastion',
      },
    }
    const command = tunnelCommand(facts)
    expect(command).toContain('while true; do')
    expect(command).toContain('-o ExitOnForwardFailure=yes')
    expect(command).toContain('-J bastion')
    expect(command).toContain('-i /home/good/.ssh/id_ed25519')
    expect(command).toContain('-p 2222')
    expect(command).toContain('-R 127.0.0.1:19000:127.0.0.1:3080')
    expect(command).toContain('tunnel@harbor.example.com')

    const unit = systemdUnit(facts, 'good')
    expect(unit).toContain('User=good')
    expect(unit).toContain('ExecStart=/usr/bin/ssh -N -T')
    expect(unit).toContain('-R 127.0.0.1:19000:127.0.0.1:3080')

    const plist = launchdPlist(facts)
    expect(plist).toContain('<string>/usr/bin/ssh</string>')
    expect(plist).toContain('<string>-J</string>')
    expect(plist).toContain('<string>bastion</string>')
    expect(plist).toContain('<string>-i</string>')
    expect(plist).toContain('<string>/home/good/.ssh/id_ed25519</string>')
    expect(plist).toContain('<string>tunnel@harbor.example.com</string>')
  })

  it('没有私钥路径时命令里不写 -i', () => {
    const command = tunnelCommand({
      listenPort: 19_001,
      dshPort: 3080,
      ssh: { target: 'harbor.example.com', user: 'tunnel' },
    })
    expect(command).not.toContain('-i ')
    expect(command).toContain('-p 22')
  })
})

describe('旧键清理', () => {
  it('只删清单里的七个键，保留 accessOrigin 与新键', async () => {
    const central = await createCentral()
    const legacy: Record<string, string> = {
      'dsh.host.registry': '[]',
      'dsh.host.identity': '{}',
      'dsh.host.self': '{}',
      'dsh.tailscale.peers': '[]',
      'dsh.tailscale.refresh': '1',
      'dsh.tailscale.refreshed': '2',
      'dsh.tailscale.error': 'boom',
    }
    const settings = createSettings({
      ...legacy,
      ...fullSettings(),
      'dsh.host.accessOrigin': 'https://mac.example.ts.net',
    })
    const runtime = createCentralNode({
      config: configFor(central.origin),
      settings: () => settings.face,
      connection: createConnection(),
      log: () => {},
    })
    try {
      const reply = await invoke(runtime.handleLegacyCleanup, 'POST')
      expect(reply.status).toBe(200)
      expect(jsonBody(reply)).toEqual({ removed: Object.keys(legacy) })
      expect(Object.fromEntries(settings.data)).toEqual({
        ...fullSettings(),
        'dsh.host.accessOrigin': 'https://mac.example.ts.net',
      })
      const ops = settings.mutateCalls[0]?.ops as Array<{ op: string; path: string[] }>
      expect(ops.every(op => op.op === 'unset' && op.path[0] === 'data')).toBe(true)
      expect(ops.map(op => op.path[1])).toEqual(Object.keys(legacy))

      // 再点一次：没有可删的，不再写文档。
      const again = await invoke(runtime.handleLegacyCleanup, 'POST')
      expect(jsonBody(again)).toEqual({ removed: [] })
      expect(settings.mutateCalls).toHaveLength(1)
    } finally {
      runtime.stop()
      await central.close()
    }
  })
})

describe('手机配对网址', () => {
  it('按请求来源铸完整界面的带令牌网址，本机来源标出 loopback', async () => {
    const central = await createCentral()
    const settings = createSettings(fullSettings())
    const runtime = createCentralNode({
      config: configFor(central.origin),
      settings: () => settings.face,
      connection: createConnection(),
      log: () => {},
    })
    try {
      const reply = await invoke(runtime.handlePairUrl, 'GET', undefined, { host: '127.0.0.1:3080' })
      expect(reply.status).toBe(200)
      expect(jsonBody(reply)).toEqual({
        url: 'http://127.0.0.1:3080/?token=launch-token-1',
        origin: 'http://127.0.0.1:3080',
        loopback: true,
      })
      expect(reply.headers['cache-control']).toBe('no-store')
    } finally {
      runtime.stop()
      await central.close()
    }
  })

  it('配了对外访问地址时配对网址用那个源，loopback 为假', async () => {
    const central = await createCentral()
    const settings = createSettings({ ...fullSettings(), [HOST_ACCESS_ORIGIN_KEY]: 'https://mac1.example.ts.net' })
    const runtime = createCentralNode({
      config: configFor(central.origin),
      settings: () => settings.face,
      connection: createConnection(),
      log: () => {},
    })
    try {
      const reply = await invoke(runtime.handlePairUrl, 'GET', undefined, { host: 'localhost:3080' })
      expect(jsonBody(reply)).toEqual({
        url: 'https://mac1.example.ts.net/?token=launch-token-1',
        origin: 'https://mac1.example.ts.net',
        loopback: false,
      })
    } finally {
      runtime.stop()
      await central.close()
    }
  })

  it('0.3.0：connection 无 authenticatedUrl 时经 webserver/entry-url 取带令牌网址，并用于登记令牌', async () => {
    const central = await createCentral()
    const settings = createSettings(fullSettings())
    let emitCalls = 0
    const node = applyNode({
      config: { centralBaseUrl: central.origin, sharedToken: 'shared-secret', nodeId: 'macbook', register: true },
      webPort: 50_422,
      settings,
      connection: {
        admit: () => ({ peer: {} }),
        trustedHosts: [new URL(central.origin).host],
      },
      emit(subject, event, baseUrl, entries) {
        emitCalls += 1
        expect(event).toBe('webserver/entry-url')
        expect(subject).toBeDefined()
        entries.push(
          { label: 'other-origin', url: 'https://other.example/?token=wrong-origin' },
          { label: 'other-path', url: `${baseUrl}other?token=wrong-path` },
          { label: 'empty-token', url: `${baseUrl}?token=` },
          { label: 'two-tokens', url: `${baseUrl}?token=a&token=b` },
          { label: 'dsh web', url: `${baseUrl}?token=entry-token-1`, open: true },
        )
      },
    })
    try {
      const reply = await node.invokeRoute(FULL_UI_PAIR_PATH, 'GET', { headers: { host: '127.0.0.1:50422' } })
      expect(reply.status).toBe(200)
      expect(jsonBody(reply)).toEqual({
        url: 'http://127.0.0.1:50422/?token=entry-token-1',
        origin: 'http://127.0.0.1:50422',
        loopback: true,
      })
      expect(emitCalls).toBeGreaterThan(0)
      await waitFor(() => central.seen.some(entry => entry.path === '/central/v1/register'))
      const register = central.seen.find(entry => entry.path === '/central/v1/register')
      expect((register?.body as Record<string, unknown>)['launchToken']).toBe('entry-token-1')
    } finally {
      node.dispose()
      await central.close()
    }
  })

  it('0.2.2：connection.authenticatedUrl 旧路优先，不触发 webserver/entry-url', async () => {
    const central = await createCentral()
    const settings = createSettings(fullSettings())
    let emitCalls = 0
    const node = applyNode({
      config: configFor(central.origin),
      settings,
      connection: createConnection({ trustedHosts: [new URL(central.origin).host] }),
      emit() { emitCalls += 1 },
    })
    try {
      const reply = await node.invokeRoute(FULL_UI_PAIR_PATH, 'GET', { headers: { host: '127.0.0.1:3080' } })
      expect(reply.status).toBe(200)
      expect(jsonBody(reply)).toMatchObject({ url: 'http://127.0.0.1:3080/?token=launch-token-1' })
      await waitFor(() => central.seen.some(entry => entry.path === '/central/v1/register'))
      const register = central.seen.find(entry => entry.path === '/central/v1/register')
      expect((register?.body as Record<string, unknown>)['launchToken']).toBe('launch-token-1')
      expect(emitCalls).toBe(0)
    } finally {
      node.dispose()
      await central.close()
    }
  })

  it('既无 connection.authenticatedUrl 也无 entry-url 时返回 500 authenticated-url-unavailable', async () => {
    const central = await createCentral()
    const settings = createSettings(fullSettings())
    const node = applyNode({
      config: configFor(central.origin),
      settings,
      connection: { admit: () => ({ peer: {} }) },
    })
    try {
      const reply = await node.invokeRoute(FULL_UI_PAIR_PATH, 'GET', { headers: { host: '127.0.0.1:3080' } })
      expect(reply.status).toBe(500)
      expect(jsonBody(reply)).toEqual({ error: 'authenticated-url-unavailable' })
    } finally {
      node.dispose()
      await central.close()
    }
  })

  it('entry-url 只给不匹配条目时不返回无令牌网址，仍回 500 authenticated-url-unavailable', async () => {
    const central = await createCentral()
    const settings = createSettings(fullSettings())
    const node = applyNode({
      config: configFor(central.origin),
      settings,
      connection: { admit: () => ({ peer: {} }) },
      emit(_subject, _event, baseUrl, entries) {
        entries.push(
          { label: 'other-path', url: `${baseUrl}other?token=wrong-path` },
          { label: 'no-token', url: baseUrl },
          { label: 'empty-token', url: `${baseUrl}?token=` },
        )
      },
    })
    try {
      const reply = await node.invokeRoute(FULL_UI_PAIR_PATH, 'GET', { headers: { host: '127.0.0.1:3080' } })
      expect(reply.status).toBe(500)
      expect(jsonBody(reply)).toEqual({ error: 'authenticated-url-unavailable' })
    } finally {
      node.dispose()
      await central.close()
    }
  })
})

describe('节点改名', () => {
  it('POST 把名称写进 host-store 的 dsh.central.title，并立即重新登记让中心刷新', async () => {
    const central = await createCentral()
    const settings = createSettings(fullSettings())
    const runtime = createCentralNode({
      config: configFor(central.origin),
      settings: () => settings.face,
      connection: createConnection({ trustedHosts: [new URL(central.origin).host] }),
      log: () => {},
    })
    try {
      const initialRead = await invoke(runtime.handleTitle, 'GET')
      expect(initialRead.status).toBe(200)
      expect(jsonBody(initialRead)).toEqual({ title: '工作室主机', nodeId: 'macbook' })
      expect(initialRead.headers['cache-control']).toBe('no-store')

      await runtime.tick()
      const before = central.seen.filter(entry => entry.path === '/central/v1/register')
      expect(before).toHaveLength(1)
      expect((before[0]?.body as Record<string, unknown>)['title']).toBe('工作室主机')

      const reply = await invoke(runtime.handleTitle, 'POST', { title: '  新名字  ' })
      expect(reply.status).toBe(200)
      expect(jsonBody(reply)).toEqual({ title: '新名字', synced: true })
      expect(reply.headers['cache-control']).toBe('no-store')
      expect(settings.data.get(CENTRAL_TITLE_KEY)).toBe('新名字')

      const registers = central.seen.filter(entry => entry.path === '/central/v1/register')
      expect(registers).toHaveLength(2)
      expect((registers[1]?.body as Record<string, unknown>)['title']).toBe('新名字')

      const afterRead = await invoke(runtime.handleTitle, 'GET')
      expect(jsonBody(afterRead)).toEqual({ title: '新名字', nodeId: 'macbook' })
    } finally {
      runtime.stop()
      await central.close()
    }
  })

  it('观察者（未配置 dshPort 不登记中心）保存回 200 synced=false，本地仍写入', async () => {
    const central = await createCentral()
    const settings = createSettings(fullSettings())
    const runtime = createCentralNode({
      config: { centralBaseUrl: central.origin, sharedToken: 'shared-secret', nodeId: 'desktop' },
      settings: () => settings.face,
      connection: createConnection({ trustedHosts: [new URL(central.origin).host] }),
      log: () => {},
    })
    try {
      const reply = await invoke(runtime.handleTitle, 'POST', { title: '桌面-改名测试' })
      expect(reply.status).toBe(200)
      expect(jsonBody(reply)).toEqual({ title: '桌面-改名测试', synced: false })
      expect(settings.data.get(CENTRAL_TITLE_KEY)).toBe('桌面-改名测试')
      expect(central.seen).toEqual([])
    } finally {
      runtime.stop()
      await central.close()
    }
  })

  it('非法名称回 400 title-invalid，不写设置也不重新登记', async () => {
    const central = await createCentral()
    for (const title of ['', '   ', 'x'.repeat(65), 'bad\u0007name', 'line\nbreak', 42]) {
      const settings = createSettings(fullSettings())
      const runtime = createCentralNode({
        config: configFor(central.origin),
        settings: () => settings.face,
        connection: createConnection({ trustedHosts: [new URL(central.origin).host] }),
        log: () => {},
      })
      try {
        const reply = await invoke(runtime.handleTitle, 'POST', { title })
        expect(reply.status).toBe(400)
        expect(jsonBody(reply)).toEqual({ error: 'title-invalid' })
        expect(settings.mutateCalls).toEqual([])
        expect(settings.data.get(CENTRAL_TITLE_KEY)).toBe('工作室主机')
        expect(central.seen).toEqual([])
      } finally {
        runtime.stop()
      }
    }
    await central.close()
  })

  it('心跳遇 404 时在同一 tick 立即重新登记一次，不等下一轮', async () => {
    const central = await createCentral()
    const settings = createSettings(fullSettings())
    const runtime = createCentralNode({
      config: configFor(central.origin),
      settings: () => settings.face,
      connection: createConnection({ trustedHosts: [new URL(central.origin).host] }),
      log: () => {},
    })
    try {
      await runtime.tick()
      await runtime.tick()
      expect(central.seen.filter(entry => entry.path === '/central/v1/register')).toHaveLength(1)
      expect(central.seen.filter(entry => entry.path === '/central/v1/heartbeat')).toHaveLength(1)

      central.forget()
      const before = central.seen.length
      await runtime.tick()
      expect(central.seen.slice(before).map(entry => entry.path)).toEqual([
        '/central/v1/heartbeat',
        '/central/v1/register',
      ])
      expect(central.seen.filter(entry => entry.path === '/central/v1/register')).toHaveLength(2)
      expect(runtime.state().listenPort).toBe(19_000)
      expect(runtime.state().registrationError).toBeUndefined()
    } finally {
      runtime.stop()
      await central.close()
    }
  })

  it('设置里的名称在外部改掉后，下一轮 tick 也会重新登记新名字', async () => {
    const central = await createCentral()
    const settings = createSettings(fullSettings())
    const runtime = createCentralNode({
      config: configFor(central.origin),
      settings: () => settings.face,
      connection: createConnection({ trustedHosts: [new URL(central.origin).host] }),
      log: () => {},
    })
    try {
      await runtime.tick()
      settings.data.set(CENTRAL_TITLE_KEY, '外部改名')
      await runtime.tick()
      const registers = central.seen.filter(entry => entry.path === '/central/v1/register')
      expect(registers).toHaveLength(2)
      expect((registers[1]?.body as Record<string, unknown>)['title']).toBe('外部改名')
    } finally {
      runtime.stop()
      await central.close()
    }
  })
})

describe('组合行接线', () => {
  it('标题接口只接 GET/POST，其余方法回 405', async () => {
    const central = await createCentral()
    const settings = createSettings(fullSettings())
    const runtime = createCentralNode({
      config: configFor(central.origin),
      settings: () => settings.face,
      connection: createConnection({ trustedHosts: [new URL(central.origin).host] }),
      log: () => {},
    })
    try {
      const reply = await invoke(runtime.handleTitle, 'PUT')
      expect(reply.status).toBe(405)
      expect(reply.headers['allow']).toBe('GET, POST')
    } finally {
      runtime.stop()
      await central.close()
    }
  })
  it('apply 挂上七条精确同源路由，并在清理时停掉心跳', async () => {
    const central = await createCentral()
    const settings = createSettings(fullSettings())
    const routes = new Map<string, string>()
    const disposers: Array<() => void> = []
    const ctx = {
      effect(run: () => unknown) {
        const dispose = run()
        if (typeof dispose === 'function') disposers.push(dispose as () => void)
      },
      webServer: {
        register(route: { kind: string; path: string }) {
          routes.set(route.path, route.kind)
          return () => { routes.delete(route.path) }
        },
      },
      connection: createConnection({ trustedHosts: [new URL(central.origin).host] }),
      inject(names: readonly string[], run: (child: unknown) => void) {
        if (names.includes('settings')) run({ settings: settings.face })
      },
    }
    try {
      apply(ctx, configFor(central.origin))
      expect([...routes.keys()].sort()).toEqual([
        CENTRAL_NODES_PATH,
        CENTRAL_SWITCH_PATH,
        CENTRAL_TUNNEL_PATH,
        CENTRAL_CONNECT_PATH,
        CENTRAL_LEGACY_CLEANUP_PATH,
        CENTRAL_TITLE_PATH,
        FULL_UI_PAIR_PATH,
        '/api/threadharbor.sync.overview',
        '/api/threadharbor.sync.start',
        '/api/threadharbor.sync.cancel',
        '/api/threadharbor.sync.retry',
        '/api/threadharbor.sync.delete',
        '/api/threadharbor.sync.workspaces',
        '/api/threadharbor.sync.files',
        '/api/threadharbor.sync.mirror',
        '/api/threadharbor.sync.mirror.remove',
        '/api/threadharbor.sync.sessions',
        '/api/threadharbor.sync.session',
      ].sort())
      expect([...routes.values()].every(kind => kind === 'exact')).toBe(true)
    } finally {
      for (const dispose of disposers.reverse()) dispose()
      await central.close()
    }
  })
})
