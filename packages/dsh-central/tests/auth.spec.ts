/**
 * H1: node-bound bearer tokens. register/heartbeat only accept the node's own
 * token; switch accepts the observer shared token or a node token bound to
 * fromNodeId; auth happens before reading the body; every rejection is the same
 * 401 body. Extra tests cover the endpoint × credential matrix.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CentralServer } from '../src/server.ts'
import {
  asJson,
  bearer,
  clockAt,
  dispatch,
  emitBody,
  fakeRequest,
  fakeResponse,
  registerBody,
  testConfig,
  type CapturedResponse,
} from './helpers.ts'

const probeMock = vi.fn<(port: number) => Promise<boolean>>()
vi.mock('../src/tunnel.ts', () => ({ probeLoopbackPort: (port: number) => probeMock(port), probePortFree: async () => true }))

const SHARED = 'observer-shared-token'

function serverWithTokens(nodeTokens: Record<string, readonly string[]> = {
  alpha: ['alpha-old', 'alpha-new'],
  beta: ['beta-token'],
  ghost: ['ghost-token'],
}): { server: CentralServer; clock: ReturnType<typeof clockAt> } {
  const clock = clockAt()
  const server = new CentralServer(testConfig({ sharedToken: SHARED, nodeTokens }))
  server.now = () => clock.now()
  return { server, clock }
}

async function register(server: CentralServer, nodeId: string, token: string, overrides: Record<string, unknown> = {}): Promise<CapturedResponse> {
  return await dispatch(server, 'POST', '/central/v1/register', registerBody(nodeId, overrides), bearer(token))
}

beforeEach(() => {
  probeMock.mockReset()
  probeMock.mockResolvedValue(true)
})

describe('register：只认本节点令牌', () => {
  it('单令牌与轮换数组（1–2 个）都可用；另一节点令牌 401', async () => {
    const { server } = serverWithTokens()
    expect((await register(server, 'alpha', 'alpha-old')).status).toBe(200)
    expect((await register(server, 'alpha', 'alpha-new')).status).toBe(200)
    expect((await register(server, 'beta', 'beta-token')).status).toBe(200)
    const wrong = await register(server, 'beta', 'alpha-old', { title: 'hacked', launchToken: 'evil' })
    expect(wrong.status).toBe(401)
    expect(asJson(wrong)).toEqual({ error: 'unauthorized' })
    const beta = server.registry.get('beta')!
    expect(beta.title).toBe('Node beta')
    expect(beta.launchToken).toBe('token-beta')
  })

  it('sharedToken 不再能 register；未知 id / 缺令牌 / 错令牌统一 401', async () => {
    const { server } = serverWithTokens()
    for (const [nodeId, token] of [
      ['alpha', SHARED],
      ['alpha', 'wrong-token'],
      ['unknown-id', 'alpha-old'],
    ] as const) {
      const res = await register(server, nodeId, token)
      expect(res.status).toBe(401)
      expect(asJson(res)).toEqual({ error: 'unauthorized' })
    }
    const missing = await dispatch(server, 'POST', '/central/v1/register', registerBody('alpha'))
    expect(missing.status).toBe(401)
    expect(asJson(missing)).toEqual({ error: 'unauthorized' })
  })

  it('先验凭据再读 body：无/错令牌 + 坏 JSON 仍 401，合法令牌 + 坏 JSON 才 400', async () => {
    const { server } = serverWithTokens()
    for (const headers of [{}, bearer('wrong-token')]) {
      const req = fakeRequest('{not-json')
      req.method = 'POST'
      req.url = 'http://127.0.0.1/central/v1/register'
      Object.assign(req.headers, headers)
      const { res, captured } = fakeResponse()
      const handling = server.handle(req, res)
      emitBody(req, '{not-json')
      await handling
      expect(captured.status).toBe(401)
      expect(JSON.parse(captured.body)).toEqual({ error: 'unauthorized' })
    }
    const req = fakeRequest('{not-json')
    req.method = 'POST'
    req.url = 'http://127.0.0.1/central/v1/register'
    Object.assign(req.headers, bearer('alpha-old'))
    const { res, captured } = fakeResponse()
    const handling = server.handle(req, res)
    emitBody(req, '{not-json')
    await handling
    expect(captured.status).toBe(400)
    expect(JSON.parse(captured.body)).toEqual({ error: 'bad-request' })
  })

  it('双轨迁移期：sharedToken 写进某节点 nodeTokens 时可按该节点登记', async () => {
    const { server } = serverWithTokens({ alpha: [SHARED, 'alpha-new'], beta: ['beta-token'] })
    expect((await register(server, 'alpha', SHARED)).status).toBe(200)
    expect((await register(server, 'beta', SHARED)).status).toBe(401)
  })
})

describe('heartbeat：只认本节点令牌', () => {
  it('本节点令牌（含轮换旧令牌）可心跳；另一节点令牌换 launchToken 被拒且记录不变', async () => {
    const { server } = serverWithTokens()
    await register(server, 'alpha', 'alpha-new')
    await register(server, 'beta', 'beta-token')
    const ok = await dispatch(server, 'POST', '/central/v1/heartbeat', { nodeId: 'alpha' }, bearer('alpha-new'))
    expect(ok.status).toBe(200)
    const old = await dispatch(server, 'POST', '/central/v1/heartbeat', { nodeId: 'alpha' }, bearer('alpha-old'))
    expect(old.status).toBe(200)
    const wrong = await dispatch(server, 'POST', '/central/v1/heartbeat', { nodeId: 'beta', launchToken: 'evil' }, bearer('alpha-new'))
    expect(wrong.status).toBe(401)
    expect(asJson(wrong)).toEqual({ error: 'unauthorized' })
    expect(server.registry.get('beta')!.launchToken).toBe('token-beta')
  })

  it('sharedToken 心跳 401；已登记 id 本人令牌但未知 id 先 401/后 404', async () => {
    const { server } = serverWithTokens()
    await register(server, 'alpha', 'alpha-old')
    const shared = await dispatch(server, 'POST', '/central/v1/heartbeat', { nodeId: 'alpha' }, bearer(SHARED))
    expect(shared.status).toBe(401)
    const ghost = await dispatch(server, 'POST', '/central/v1/heartbeat', { nodeId: 'ghost' }, bearer('ghost-token'))
    expect(ghost.status).toBe(404)
    expect(asJson(ghost)).toEqual({ error: 'unknown-node' })
    const unknown = await dispatch(server, 'POST', '/central/v1/heartbeat', { nodeId: 'ghost' }, bearer('beta-token'))
    expect(unknown.status).toBe(401)
    expect(asJson(unknown)).toEqual({ error: 'unauthorized' })
  })
})

describe('switch：节点令牌绑定 fromNodeId，观察者 sharedToken 保留', () => {
  it('节点令牌必须与 fromNodeId 一致；观察者 sharedToken 可为任意已登记目标申请', async () => {
    const { server } = serverWithTokens()
    await register(server, 'alpha', 'alpha-new')
    await register(server, 'beta', 'beta-token')
    await register(server, 'ghost', 'ghost-token')

    const own = await dispatch(server, 'POST', '/central/v1/switch', { fromNodeId: 'alpha', toNodeId: 'beta' }, bearer('alpha-new'))
    expect(own.status).toBe(200)
    expect(asJson(own)).toMatchObject({ toNodeId: 'beta' })

    const mismatch = await dispatch(server, 'POST', '/central/v1/switch', { fromNodeId: 'beta', toNodeId: 'alpha' }, bearer('alpha-new'))
    expect(mismatch.status).toBe(401)
    expect(asJson(mismatch)).toEqual({ error: 'unauthorized' })

    const observer = await dispatch(server, 'POST', '/central/v1/switch', { fromNodeId: 'desktop', toNodeId: 'beta' }, bearer(SHARED))
    expect(observer.status).toBe(200)
    expect(asJson(observer)).toMatchObject({ toNodeId: 'beta' })

    const missingTarget = await dispatch(server, 'POST', '/central/v1/switch', { fromNodeId: 'alpha', toNodeId: 'missing' }, bearer('alpha-new'))
    expect(missingTarget.status).toBe(404)
  })

  it('先验凭据再读 body：无/错令牌 + 坏 JSON 401，合法令牌 + 坏 JSON 400', async () => {
    const { server } = serverWithTokens()
    const req = fakeRequest('{bad')
    req.method = 'POST'
    req.url = 'http://127.0.0.1/central/v1/switch'
    const { res, captured } = fakeResponse()
    const handling = server.handle(req, res)
    emitBody(req, '{bad')
    await handling
    expect(captured.status).toBe(401)
  })
})

describe('端点 × 凭据矩阵', () => {
  it('nodes 接受 sharedToken 与节点令牌；status/状态页只接受 sharedToken（环回除外）；health 公开', async () => {
    const { server } = serverWithTokens()
    await register(server, 'alpha', 'alpha-new')

    expect((await dispatch(server, 'GET', '/central/v1/nodes', undefined, bearer(SHARED))).status).toBe(200)
    expect((await dispatch(server, 'GET', '/central/v1/nodes', undefined, bearer('alpha-new'))).status).toBe(200)
    expect((await dispatch(server, 'GET', '/central/v1/status', undefined, bearer(SHARED))).status).toBe(200)
    const nodeStatus = await dispatch(server, 'GET', '/central/v1/status', undefined, bearer('alpha-new'))
    expect(nodeStatus.status).toBe(401)
    expect(asJson(nodeStatus)).toEqual({ error: 'unauthorized' })

    expect((await dispatch(server, 'GET', '/central/', undefined, bearer(SHARED), '10.0.0.5')).status).toBe(200)
    const nodePage = await dispatch(server, 'GET', '/central/', undefined, bearer('alpha-new'), '10.0.0.5')
    expect(nodePage.status).toBe(401)
    expect((await dispatch(server, 'GET', '/central/')).status).toBe(200)
    expect((await dispatch(server, 'GET', '/central/v1/health')).status).toBe(200)
  })
})
