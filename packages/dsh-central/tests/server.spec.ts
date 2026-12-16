/**
 * The HTTP surface: health, register, heartbeat, nodes, status, and the HTML
 * status page. Every response is checked for shape and for the invariants §5.1
 * and §5.5 fix — `Cache-Control: no-store`, the bearer token, and no launch token
 * or loopback port leaking into a JSON body or the page.
 *
 * The tests drive `server.handle(req, res)` directly with a fake request and a
 * captured response; the tunnel probe is the only external dependency and is
 * replaced by a stub on the prototype.
 */

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CentralServer } from '../src/server.ts'
import { OFFLINE_AFTER_SEC } from '../src/constants.ts'
import { asJson, bearer, clockAt, dispatch, nodeToken, registerBody, testConfig } from './helpers.ts'

// The tunnel probe is the only external dependency; replace the whole module so
// heartbeat tests never open a real socket.
const probeMock = vi.fn<(port: number) => Promise<boolean>>()
const portFreeMock = vi.fn<(port: number) => Promise<boolean>>()
vi.mock('../src/tunnel.ts', () => ({
  probeLoopbackPort: (port: number) => probeMock(port),
  probePortFree: (port: number) => portFreeMock(port),
}))

/** The shared token the fake requests carry. */
const TOKEN = 'test-shared-token'

/** A server whose `now()` follows the fake clock; the probe is stubbed per-test. */
function serverWithProbe(overrides: Parameters<typeof testConfig>[0] = {}): { server: CentralServer; clock: ReturnType<typeof clockAt> } {
  const clock = clockAt()
  const server = new CentralServer(testConfig(overrides))
  server.now = () => clock.now()
  return { server, clock }
}

/** Stub the tunnel probe so no real socket is opened during heartbeat tests. */
function stubProbe(up: boolean): void {
  probeMock.mockResolvedValue(up)
}

beforeEach(() => {
  probeMock.mockReset()
  portFreeMock.mockReset()
  portFreeMock.mockResolvedValue(true)
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('health', () => {
  it('无需令牌即返回 ok:true', async () => {
    const { server } = serverWithProbe()
    stubProbe(false)
    const res = await dispatch(server, 'GET', '/central/v1/health')
    expect(res.status).toBe(200)
    expect(asJson(res)).toEqual({ ok: true })
    expect(res.headers['cache-control']).toBe('no-store')
  })
})

describe('register', () => {
  it('成功登记并返回端口与固定心跳间隔', async () => {
    const { server, clock } = serverWithProbe()
    stubProbe(false)
    const res = await dispatch(server, 'POST', '/central/v1/register', registerBody('n1'), bearer(nodeToken('n1')))
    expect(res.status).toBe(200)
    const body = asJson(res)
    expect(body.nodeId).toBe('n1')
    expect(body.listenPort).toBeGreaterThanOrEqual(19000)
    expect(body.listenPort).toBeLessThan(20000)
    expect(body.heartbeatIntervalSec).toBe(30)
    expect(body.offlineAfterSec).toBe(OFFLINE_AFTER_SEC)
    expect(body.ignored).toBe(false)
    expect(body).not.toHaveProperty('launchToken')
    expect(res.headers['cache-control']).toBe('no-store')
    expect(clock.now()).toBe(clock.now())
  })

  it('错误令牌返回 401', async () => {
    const { server } = serverWithProbe()
    stubProbe(false)
    const res = await dispatch(server, 'POST', '/central/v1/register', registerBody('n1'), bearer('wrong'))
    expect(res.status).toBe(401)
    expect(asJson(res)).toEqual({ error: 'unauthorized' })
  })

  it('缺令牌返回 401', async () => {
    const { server } = serverWithProbe()
    stubProbe(false)
    const res = await dispatch(server, 'POST', '/central/v1/register', registerBody('n1'))
    expect(res.status).toBe(401)
  })

  it('非法 body 返回 400', async () => {
    const { server } = serverWithProbe()
    stubProbe(false)
    const res = await dispatch(server, 'POST', '/central/v1/register', { nodeId: 'BAD_ID' }, bearer(nodeToken('n1')))
    expect(res.status).toBe(400)
  })

  it('GET 方法返回 405', async () => {
    const { server } = serverWithProbe()
    stubProbe(false)
    const res = await dispatch(server, 'GET', '/central/v1/register')
    expect(res.status).toBe(405)
  })
})

describe('heartbeat', () => {
  it('已登记节点返回隧道状态与固定离线窗口', async () => {
    const { server, clock } = serverWithProbe()
    stubProbe(true)
    await dispatch(server, 'POST', '/central/v1/register', registerBody('n1'), bearer(nodeToken('n1')))
    clock.advance(5000)
    const res = await dispatch(server, 'POST', '/central/v1/heartbeat', { nodeId: 'n1' }, bearer(nodeToken('n1')))
    expect(res.status).toBe(200)
    const body = asJson(res)
    expect(body.nodeId).toBe('n1')
    expect(body.offlineAfterSec).toBe(OFFLINE_AFTER_SEC)
    expect(body).toHaveProperty('tunnelUp')
  })

  it('未知节点返回 404', async () => {
    const { server } = serverWithProbe()
    stubProbe(false)
    const res = await dispatch(server, 'POST', '/central/v1/heartbeat', { nodeId: 'ghost' }, bearer(nodeToken('ghost')))
    expect(res.status).toBe(404)
  })
})

describe('nodes 与 status', () => {
  it('nodes 不含端口与令牌，按 nodeId 排序', async () => {
    const { server } = serverWithProbe()
    stubProbe(false)
    for (const nodeId of ['charlie', 'alpha']) {
      await dispatch(server, 'POST', '/central/v1/register', registerBody(nodeId), bearer(nodeToken(nodeId)))
    }
    const res = await dispatch(server, 'GET', '/central/v1/nodes', undefined, bearer(TOKEN))
    expect(res.status).toBe(200)
    const body = asJson(res)
    expect(body.nodes.map((n: any) => n.nodeId)).toEqual(['alpha', 'charlie'])
    const json = JSON.stringify(body)
    expect(json).not.toContain('listenPort')
    expect(json).not.toContain('launchToken')
    expect(json).not.toContain('sshTarget')
  })

  it('status 含端口与 SSH 事实，但不含令牌', async () => {
    const { server } = serverWithProbe()
    stubProbe(false)
    await dispatch(server, 'POST', '/central/v1/register', registerBody('n1'), bearer(nodeToken('n1')))
    const res = await dispatch(server, 'GET', '/central/v1/status', undefined, bearer(TOKEN))
    expect(res.status).toBe(200)
    const body = asJson(res)
    const node = body.nodes[0]
    expect(node.listenPort).toBeGreaterThanOrEqual(19000)
    expect(node.dshPort).toBe(52193)
    expect(node.ssh.sshTarget).toBe('n1.example.com')
    expect(node.ssh.sshPort).toBe(22)
    expect(node.launchTokenPresent).toBe(true)
    expect(JSON.stringify(body)).not.toContain('token-n1')
  })
})

describe('状态页 HTML', () => {
  it('环回地址免令牌，含端口与节点 id，不含令牌', async () => {
    const { server } = serverWithProbe()
    stubProbe(false)
    await dispatch(server, 'POST', '/central/v1/register', registerBody('n1'), bearer(nodeToken('n1')))
    const res = await dispatch(server, 'GET', '/central/')
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toContain('text/html')
    expect(res.body).toContain('n1')
    expect(res.body).toContain('19000')
    expect(res.body).not.toContain('token-n1')
  })

  it('非环回地址缺令牌返回 401', async () => {
    const { server } = serverWithProbe()
    stubProbe(false)
    const res = await dispatch(server, 'GET', '/central/', undefined, {}, '10.0.0.5')
    expect(res.status).toBe(401)
  })
})

describe('令牌不泄露', () => {
  it('任何响应体都不含共享令牌', async () => {
    const { server } = serverWithProbe()
    stubProbe(false)
    await dispatch(server, 'POST', '/central/v1/register', registerBody('n1'), bearer(nodeToken('n1')))
    for (const path of ['/central/v1/nodes', '/central/v1/status', '/central/']) {
      const res = await dispatch(server, 'GET', path, undefined, bearer(TOKEN))
      expect(res.body).not.toContain(TOKEN)
    }
  })
})

describe('端口分配：避让 OS 占用与持久化', () => {
  it('跳过 OS 已占用的候选端口，选下一个可用端口', async () => {
    const { server } = serverWithProbe({ portBase: 19000, portSpan: 2 })
    stubProbe(false)
    const candidates = server.registry.candidatePorts('n1')
    expect(candidates).toHaveLength(2)
    portFreeMock.mockImplementation(async port => port !== candidates[0])
    const res = await dispatch(server, 'POST', '/central/v1/register', registerBody('n1'), bearer(nodeToken('n1')))
    expect(res.status).toBe(200)
    expect(asJson(res).listenPort).toBe(candidates[1])
    expect(portFreeMock.mock.calls.map(call => call[0])).toEqual([candidates[0], candidates[1]])
  })

  it('全部候选被 OS 占用时回 409 port-exhausted', async () => {
    const { server } = serverWithProbe({ portBase: 19000, portSpan: 2 })
    portFreeMock.mockResolvedValue(false)
    const res = await dispatch(server, 'POST', '/central/v1/register', registerBody('n1'), bearer(nodeToken('n1')))
    expect(res.status).toBe(409)
    expect(asJson(res)).toEqual({ error: 'port-exhausted' })
  })

  it('已存在节点重新登记不再探测 OS 端口，保留原端口', async () => {
    const { server } = serverWithProbe({ portBase: 19000, portSpan: 3 })
    stubProbe(false)
    const first = await dispatch(server, 'POST', '/central/v1/register', registerBody('n1'), bearer(nodeToken('n1')))
    const port = asJson(first).listenPort
    portFreeMock.mockClear()
    const again = await dispatch(server, 'POST', '/central/v1/register', registerBody('n1'), bearer(nodeToken('n1')))
    expect(again.status).toBe(200)
    expect(asJson(again).listenPort).toBe(port)
    expect(portFreeMock).not.toHaveBeenCalled()
  })

  it('portStateFile 持久化 nodeId→port，中心重启后同 nodeId 复用原端口', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'central-ports-'))
    const file = join(dir, 'central-ports.json')
    writeFileSync(file, JSON.stringify({ n1: 19002 }))
    stubProbe(false)
    const first = serverWithProbe({ portStateFile: file, portBase: 19000, portSpan: 5 })
    const res1 = await dispatch(first.server, 'POST', '/central/v1/register', registerBody('n1'), bearer(nodeToken('n1')))
    expect(res1.status).toBe(200)
    expect(asJson(res1).listenPort).toBe(19002)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ n1: 19002 })

    const second = serverWithProbe({ portStateFile: file, portBase: 19000, portSpan: 5 })
    const res2 = await dispatch(second.server, 'POST', '/central/v1/register', registerBody('n1'), bearer(nodeToken('n1')))
    expect(res2.status).toBe(200)
    expect(asJson(res2).listenPort).toBe(19002)
  })

  it('preferred 端口被监听（自己的活隧道）时直接复用、不做 bind 探测，状态不变', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'central-ports-'))
    const file = join(dir, 'central-ports.json')
    writeFileSync(file, JSON.stringify({ n1: 19002 }))
    stubProbe(false)
    portFreeMock.mockResolvedValue(false)
    const { server } = serverWithProbe({ portStateFile: file, portBase: 19000, portSpan: 5 })
    const res = await dispatch(server, 'POST', '/central/v1/register', registerBody('n1'), bearer(nodeToken('n1')))
    expect(res.status).toBe(200)
    expect(asJson(res).listenPort).toBe(19002)
    expect(portFreeMock).not.toHaveBeenCalled()
    expect(probeMock).not.toHaveBeenCalled()
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ n1: 19002 })
  })

  it('首次无状态且首候选 bind 失败但回 HTTP（活隧道）时采用首候选并持久化', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'central-ports-'))
    const file = join(dir, 'central-ports.json')
    const { server } = serverWithProbe({ portStateFile: file, portBase: 19000, portSpan: 5 })
    const candidates = server.registry.candidatePorts('n1')
    portFreeMock.mockImplementation(async port => port !== candidates[0])
    probeMock.mockResolvedValue(true)
    const res = await dispatch(server, 'POST', '/central/v1/register', registerBody('n1'), bearer(nodeToken('n1')))
    expect(res.status).toBe(200)
    expect(asJson(res).listenPort).toBe(candidates[0])
    expect(portFreeMock.mock.calls.map(call => call[0])).toEqual([candidates[0]])
    expect(probeMock.mock.calls.map(call => call[0])).toEqual([candidates[0]])
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ n1: candidates[0] })
  })

  it('首次无状态且首候选被无 HTTP 的 TCP 占用（孤儿 sshd）时跳过到备选空闲端口', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'central-ports-'))
    const file = join(dir, 'central-ports.json')
    const { server } = serverWithProbe({ portStateFile: file, portBase: 19000, portSpan: 5 })
    const candidates = server.registry.candidatePorts('n1')
    portFreeMock.mockImplementation(async port => port !== candidates[0])
    probeMock.mockResolvedValue(false)
    const res = await dispatch(server, 'POST', '/central/v1/register', registerBody('n1'), bearer(nodeToken('n1')))
    expect(res.status).toBe(200)
    expect(asJson(res).listenPort).toBe(candidates[1])
    expect(portFreeMock.mock.calls.map(call => call[0])).toEqual([candidates[0], candidates[1]])
    expect(probeMock.mock.calls.map(call => call[0])).toEqual([candidates[0]])
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ n1: candidates[1] })
  })

  it('状态文件缺失或损坏时兼容启动并在登记后重写', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'central-ports-'))
    const file = join(dir, 'missing', 'state.json')
    stubProbe(false)
    const missing = serverWithProbe({ portStateFile: file })
    const ok = await dispatch(missing.server, 'POST', '/central/v1/register', registerBody('n1'), bearer(nodeToken('n1')))
    expect(ok.status).toBe(200)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ n1: asJson(ok).listenPort })

    writeFileSync(file, '{not-json')
    const corrupt = serverWithProbe({ portStateFile: file })
    const again = await dispatch(corrupt.server, 'POST', '/central/v1/register', registerBody('n1'), bearer(nodeToken('n1')))
    expect(again.status).toBe(200)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ n1: asJson(again).listenPort })
  })
})

describe('machineId 透传', () => {
  it('注册接受可选 machineId，nodes 列表按行透传；未上报则省略字段', async () => {
    const { server } = serverWithProbe()
    stubProbe(false)
    const withId = await dispatch(server, 'POST', '/central/v1/register', registerBody('n1', { machineId: 'abc123._:-XYZ' }), bearer(nodeToken('n1')))
    expect(withId.status).toBe(200)
    await dispatch(server, 'POST', '/central/v1/register', registerBody('alpha'), bearer(nodeToken('alpha')))
    const listed = await dispatch(server, 'GET', '/central/v1/nodes', undefined, bearer(TOKEN))
    expect(listed.status).toBe(200)
    const nodes = asJson(listed).nodes as Array<Record<string, unknown>>
    expect(nodes.find(node => node['nodeId'] === 'n1')?.['machineId']).toBe('abc123._:-XYZ')
    expect(nodes.find(node => node['nodeId'] === 'alpha')).not.toHaveProperty('machineId')
  })

  it.each(['', ' ', 'a b', 'a/b', 'a'.repeat(129), 42])('非法 machineId %j 回 400', async value => {
    const { server } = serverWithProbe()
    stubProbe(false)
    const res = await dispatch(server, 'POST', '/central/v1/register', registerBody('n1', { machineId: value }), bearer(nodeToken('n1')))
    expect(res.status).toBe(400)
    expect(asJson(res)).toEqual({ error: 'bad-request' })
    expect(server.registry.get('n1')).toBeUndefined()
  })
})
describe('webMode / webPort 下发', () => {
  it('path 模式：nodes 带 webMode=path 且行无 webPort；switch 无 url', async () => {
    const { server } = serverWithProbe()
    stubProbe(false)
    await dispatch(server, 'POST', '/central/v1/register', registerBody('n1'), bearer(nodeToken('n1')))
    const listed = await dispatch(server, 'GET', '/central/v1/nodes', undefined, bearer(TOKEN))
    const body = asJson(listed)
    expect(body.webMode).toBe('path')
    expect(body.nodes[0]).not.toHaveProperty('webPort')
    const switched = await dispatch(server, 'POST', '/central/v1/switch', { fromNodeId: 'node-a', toNodeId: 'n1' }, bearer(TOKEN))
    expect(switched.status).toBe(200)
    const issued = asJson(switched)
    expect(issued.webMode).toBe('path')
    expect(issued).not.toHaveProperty('url')
    expect(issued).not.toHaveProperty('toWebPort')
    expect(issued).not.toHaveProperty('webPort')
  })

  it('port 模式：nodes 行带 webPort，switch 返回 url/webMode/webPort/toWebPort，status 带 webPort', async () => {
    const { server } = serverWithProbe({ webMode: 'port', gatewayPortOffset: 10_000 })
    stubProbe(false)
    const registered = await dispatch(server, 'POST', '/central/v1/register', registerBody('n1'), bearer(nodeToken('n1')))
    const listenPort = asJson(registered).listenPort as number
    const webPort = listenPort + 10_000
    const listed = await dispatch(server, 'GET', '/central/v1/nodes', undefined, bearer(TOKEN))
    const body = asJson(listed)
    expect(body.webMode).toBe('port')
    expect(body.nodes[0].webPort).toBe(webPort)

    const switched = await dispatch(server, 'POST', '/central/v1/switch', { fromNodeId: 'node-a', toNodeId: 'n1' }, bearer(TOKEN))
    expect(switched.status).toBe(200)
    const issued = asJson(switched)
    expect(issued.webMode).toBe('port')
    expect(issued.toWebPort).toBe(webPort)
    expect(issued.webPort).toBe(webPort)
    expect(issued.url).toBe(`https://center.example.com:${webPort}/?switch=${encodeURIComponent(issued.grant)}`)

    const status = await dispatch(server, 'GET', '/central/v1/status', undefined, bearer(TOKEN))
    expect(asJson(status).nodes[0].webPort).toBe(webPort)
  })
})
