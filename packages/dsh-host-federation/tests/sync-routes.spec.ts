import { mkdtemp, readFile, rm } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import { createCentralNode, type Config, type CentralNodeRuntime } from '../src/central-node.ts'
import { computeMachineId } from '../src/machine-id.ts'
import { SyncStore } from '../src/sync-store.ts'
import { emptySyncManifest } from '../src/sync-types.ts'
import { buildZip } from './sync-fixtures.ts'

const roots: string[] = []
const runtimes: CentralNodeRuntime[] = []
afterEach(async () => {
  for (const runtime of runtimes.splice(0)) runtime.stop()
  await Promise.all(roots.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

type Reply = { status: number; body: string; headers: Record<string, unknown> }

type Handler = (req: IncomingMessage, res: ServerResponse, peer?: unknown) => Promise<void>

async function invoke(
  handler: Handler,
  method: string,
  url: string,
  options: { body?: unknown; headers?: Record<string, string>; peer?: unknown; rawBody?: string } = {},
): Promise<Reply> {
  const payload = options.rawBody ?? (options.body === undefined ? '' : JSON.stringify(options.body))
  const req = Object.assign(Readable.from([Buffer.from(payload)]), {
    method,
    url,
    headers: { host: '127.0.0.1:3080', ...options.headers },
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
  await handler(req, res, options.peer)
  reply.body = Buffer.concat(chunks).toString('utf8')
  return reply
}

const json = (reply: Reply): unknown => JSON.parse(reply.body)

const fetchStub = (options: { warm?: 'ok' | 'unsupported' } = {}): typeof fetch => {
  return (async (input: string | URL) => {
    const url = new URL(String(input))
    if (url.pathname === '/central/v1/nodes') {
      return new Response(JSON.stringify({ webMode: 'path', nodes: [{ nodeId: 'n1', title: 'N1', online: true, tunnelUp: true }] }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }
    if (url.pathname === '/central/v1/warm/status' || url.pathname === '/central/v1/warm') {
      if (options.warm === 'ok') {
        return new Response(JSON.stringify({ nodeId: 'n1', state: 'ready', phase: 'done', done: 2, total: 2, bytes: 10, totalBytes: 10, percent: 100, rev: 'r1' }), {
          status: 200, headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ error: 'not-found' }), { status: 404, headers: { 'content-type': 'application/json' } })
    }
    return new Response(JSON.stringify({ error: 'not-found' }), { status: 404, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
}

async function makeRuntime(options: { fetch?: typeof fetch; connectionReject?: 401; syncEnabled?: boolean } = {}): Promise<{
  runtime: CentralNodeRuntime
  root: string
  store: SyncStore
  machineId: string
}> {
  const root = await mkdtemp(join(tmpdir(), 'th-sync-routes-'))
  roots.push(root)
  const config: Config = { centralBaseUrl: 'http://center.test', sharedToken: 'shared', nodeId: 'desktop', dshPort: 3080, ...(options.syncEnabled === undefined ? {} : { syncEnabled: options.syncEnabled }) }
  const runtime = createCentralNode({
    config,
    settings: () => undefined,
    connection: {
      admit: () => (options.connectionReject === undefined ? { peer: {} } : { rejection: options.connectionReject }),
      authenticatedUrl: base => `${base}?token=t`,
    },
    fetch: (options.fetch ?? fetchStub()) as unknown as (input: string, init?: RequestInit) => Promise<Response>,
    snapshotRoot: root,
    log: () => {},
  })
  runtimes.push(runtime)
  const machineId = computeMachineId()
  return { runtime, root, store: new SyncStore({ root, machineId: () => machineId }), machineId }
}

describe('central-node：sync 路由守卫与参数校验', () => {
  it('仅回环 Host 可达：非回环 Host 或带 x-forwarded-for/host 返回 403；DSH 准入失败 401；方法/参数/坏 body 校验', async () => {
    const { runtime } = await makeRuntime()
    const overview = await invoke(runtime.handleSyncOverview, 'GET', '/api/threadharbor.sync.overview')
    expect(overview.status).toBe(200)
    expect(json(overview)).toMatchObject({
      enabled: true, nodes: {},
      quota: { usedBytes: 0, maxBytes: 2 * 1024 * 1024 * 1024, mirrorsBytes: 0, mirrorsMaxBytes: 1024 * 1024 * 1024 },
    })
    const badHost = await invoke(runtime.handleSyncOverview, 'GET', '/api/threadharbor.sync.overview', { headers: { host: 'evil.example:443' } })
    expect(badHost.status).toBe(403)
    expect(json(badHost)).toEqual({ error: 'local-only' })
    const proxied = await invoke(runtime.handleSyncOverview, 'GET', '/api/threadharbor.sync.overview', { headers: { 'x-forwarded-for': '1.2.3.4' } })
    expect(proxied.status).toBe(403)
    const proxiedHost = await invoke(runtime.handleSyncOverview, 'GET', '/api/threadharbor.sync.overview', { headers: { 'x-forwarded-host': 'dsh.agentlab.fun' } })
    expect(proxiedHost.status).toBe(403)
    const rejected = await makeRuntime({ connectionReject: 401 })
    const denied = await invoke(rejected.runtime.handleSyncOverview, 'GET', '/api/threadharbor.sync.overview')
    expect(denied.status).toBe(401)
    const wrongMethod = await invoke(runtime.handleSyncOverview, 'POST', '/api/threadharbor.sync.overview', { body: {} })
    expect(wrongMethod.status).toBe(405)
    const badStart = await invoke(runtime.handleSyncStart, 'POST', '/api/threadharbor.sync.start', { body: { nodeId: '../x', scopes: ['sessionsMeta'] } })
    expect(badStart.status).toBe(400)
    const badScopes = await invoke(runtime.handleSyncStart, 'POST', '/api/threadharbor.sync.start', { body: { nodeId: 'n1', scopes: ['nope'] } })
    expect(badScopes.status).toBe(400)
    const badJson = await invoke(runtime.handleSyncStart, 'POST', '/api/threadharbor.sync.start', { rawBody: '{bad' })
    expect(badJson.status).toBe(400)
    const badId = await invoke(runtime.handleSyncCancel, 'POST', '/api/threadharbor.sync.cancel', { body: { nodeId: 'a/b' } })
    expect(badId.status).toBe(400)
    const badSession = await invoke(runtime.handleSyncSession, 'GET', '/api/threadharbor.sync.session?nodeId=n1&sessionId=..%2Fevil')
    expect(badSession.status).toBe(400)
    const badWorkspace = await invoke(runtime.handleSyncFiles, 'GET', '/api/threadharbor.sync.files?nodeId=n1&workspaceId=..')
    expect(badWorkspace.status).toBe(400)
    const badDelete = await invoke(runtime.handleSyncDelete, 'POST', '/api/threadharbor.sync.delete', { body: { nodeId: 'n1', what: 'everything' } })
    expect(badDelete.status).toBe(400)
    const badMirror = await invoke(runtime.handleSyncMirror, 'POST', '/api/threadharbor.sync.mirror', { body: { nodeId: 'n1', workspaceId: '../w' } })
    expect(badMirror.status).toBe(400)
  })

  it('浏览器来源校验：同源 Origin 放行；异源 Origin、Origin=null、Sec-Fetch-Site cross-site 拒 403；无 Origin 本机调用放行', async () => {
    const { runtime } = await makeRuntime()
    const del = (headers: Record<string, string>) => invoke(runtime.handleSyncDelete, 'POST', '/api/threadharbor.sync.delete', {
      body: { nodeId: 'n1', what: 'all' }, headers,
    })
    expect((await del({})).status).toBe(200)
    expect((await del({ origin: 'http://127.0.0.1:3080' })).status).toBe(200)
    expect((await del({ origin: 'http://127.0.0.1:3080', 'sec-fetch-site': 'same-origin' })).status).toBe(200)
    const otherPort = await del({ origin: 'http://127.0.0.1:9999' })
    expect(otherPort.status).toBe(403)
    expect(json(otherPort)).toEqual({ error: 'cross-origin' })
    expect((await del({ origin: 'https://evil.example' })).status).toBe(403)
    expect((await del({ origin: 'null' })).status).toBe(403)
    expect((await del({ origin: 'http://localhost:3080' })).status).toBe(403)
    expect((await del({ 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    expect((await del({ origin: 'http://127.0.0.1:3080', 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    const crossOriginGet = await invoke(runtime.handleSyncOverview, 'GET', '/api/threadharbor.sync.overview', {
      headers: { origin: 'http://127.0.0.1:4000' },
    })
    expect(crossOriginGet.status).toBe(403)
    expect(json(crossOriginGet)).toEqual({ error: 'cross-origin' })
  })

  it('syncEnabled=false：overview enabled=false，start 返回 403 sync-disabled', async () => {
    const { runtime } = await makeRuntime({ syncEnabled: false })
    const overview = await invoke(runtime.handleSyncOverview, 'GET', '/api/threadharbor.sync.overview')
    expect(json(overview)).toMatchObject({ enabled: false })
    const start = await invoke(runtime.handleSyncStart, 'POST', '/api/threadharbor.sync.start', { body: { nodeId: 'n1', scopes: ['sessionsMeta'] } })
    expect(start.status).toBe(403)
    expect(json(start)).toEqual({ error: 'sync-disabled' })
  })

  it('start 成功返回 jobId/state；前端预热 404 时 overview 标 unsupported；cancel/retry/delete 正常返回', async () => {
    const { runtime } = await makeRuntime()
    const start = await invoke(runtime.handleSyncStart, 'POST', '/api/threadharbor.sync.start', { body: { nodeId: 'n1', scopes: ['frontend'] } })
    expect(start.status).toBe(200)
    const startBody = json(start) as { jobId: string; state: string }
    expect(startBody.jobId).not.toBe('')
    expect(['queued', 'running']).toContain(startBody.state)
    for (let i = 0; i < 100; i += 1) {
      const overview = await invoke(runtime.handleSyncOverview, 'GET', '/api/threadharbor.sync.overview')
      const node = (json(overview) as { nodes: Record<string, { activeJob?: unknown }> }).nodes['n1']
      if (node?.activeJob === undefined) break
      await new Promise(resolve => { setTimeout(resolve, 5) })
    }
    const overview = await invoke(runtime.handleSyncOverview, 'GET', '/api/threadharbor.sync.overview')
    const nodes = (json(overview) as { nodes: Record<string, { frontend: { state: string } }> }).nodes
    expect(nodes['n1']?.frontend.state).toBe('unsupported')
    const retry = await invoke(runtime.handleSyncRetry, 'POST', '/api/threadharbor.sync.retry', { body: { nodeId: 'n1' } })
    expect(retry.status).toBe(200)
    expect((json(retry) as { jobId: string }).jobId).not.toBe('')
    for (let i = 0; i < 100; i += 1) {
      const ov = await invoke(runtime.handleSyncOverview, 'GET', '/api/threadharbor.sync.overview')
      const node = (json(ov) as { nodes: Record<string, { activeJob?: unknown }> }).nodes['n1']
      if (node?.activeJob === undefined) break
      await new Promise(resolve => { setTimeout(resolve, 5) })
    }
    const cancel = await invoke(runtime.handleSyncCancel, 'POST', '/api/threadharbor.sync.cancel', { body: { nodeId: 'n1' } })
    expect(cancel.status).toBe(200)
    expect(json(cancel)).toEqual({ state: 'idle' })
    const noJobRetry = await invoke(runtime.handleSyncRetry, 'POST', '/api/threadharbor.sync.retry', { body: { nodeId: 'n1' } })
    expect(noJobRetry.status).toBe(200)
    const del = await invoke(runtime.handleSyncDelete, 'POST', '/api/threadharbor.sync.delete', { body: { nodeId: 'n1', what: 'all' } })
    expect(del.status).toBe(200)
    expect(json(del)).toEqual({ ok: true })
  })
})

describe('central-node：快照只读路由', () => {
  it('workspaces/files/sessions/session 返回快照数据与分页；未知会话 404', async () => {
    const { runtime, store, machineId } = await makeRuntime()
    const nodeId = 'n1'
    const manifest = {
      ...emptySyncManifest(machineId, nodeId),
      updatedAt: 100,
      sessionsContent: {
        state: 'ready' as const,
        lastRunAt: 100,
        scope: { mode: 'workspace' as const },
        sessions: {
          s1: { updatedAt: 10, sha256: 'abc', bytes: 10, syncedAt: 100, state: 'ready' as const, error: null, title: '会话一' },
        },
      },
      workspaces: {
        state: 'ready' as const,
        updatedAt: 100,
        count: 1,
        files: {
          w1: { path: '/p', state: 'listed' as const, entries: 2, bytes: 5, truncated: false, mirroredAt: 0, error: null },
        },
      },
    }
    await store.writeManifest(nodeId, manifest)
    await store.writeWorkspacesIndex(nodeId, { nodeId, fetchedAt: 1, workspaces: [{ workspaceId: 'w1', path: '/p', title: 'P', sessionIds: ['s1'] }] })
    await store.writeWorkspaceFiles(nodeId, 'w1', {
      workspaceId: 'w1', path: '/p', fetchedAt: 1, truncated: false,
      entries: [{ relPath: 'a.txt', kind: 'file', size: 5 }, { relPath: 'b.txt', kind: 'file', size: 1 }, { relPath: 'c.txt', kind: 'file', size: 2 }],
    })
    await store.writeSessionsIndex(nodeId, { nodeId, fetchedAt: 1, count: 1, sessions: [{ sessionId: 's1', title: '会话一', updatedAt: 10, running: false, blank: false }] })
    const zip = buildZip([{
      name: 'session.v2.jsonl',
      data: `${JSON.stringify({ version: 2, id: 's1', title: '会话一' })}\n${JSON.stringify({ seq: 1, type: 'message', data: { role: 'user', content: 'hi' } })}\n${JSON.stringify({ seq: 2, type: 'message', data: { role: 'assistant', content: 'yo' } })}\n`,
    }])
    await store.writeSessionExport(nodeId, 's1', zip)
    await store.writeSessionMeta(nodeId, 's1', { sessionId: 's1', title: '会话一', updatedAt: 10, state: 'ready', sha256: 'abc', bytes: 10, syncedAt: 100, error: null })

    const workspaces = await invoke(runtime.handleSyncWorkspaces, 'GET', `/api/threadharbor.sync.workspaces?nodeId=${nodeId}`)
    expect(workspaces.status).toBe(200)
    expect(json(workspaces)).toMatchObject({
      quota: { maxBytes: 2 * 1024 * 1024 * 1024, mirrorsBytes: 0, mirrorsMaxBytes: 1024 * 1024 * 1024 },
    })
    expect((json(workspaces) as { quota: { usedBytes: number } }).quota.usedBytes).toBeGreaterThan(0)
    expect((json(workspaces) as { workspaces: unknown[] }).workspaces[0]).toMatchObject({
      workspaceId: 'w1', path: '/p', sessionCount: 1, files: { state: 'listed', entries: 2 },
    })

    const files = await invoke(runtime.handleSyncFiles, 'GET', `/api/threadharbor.sync.files?nodeId=${nodeId}&workspaceId=w1&offset=1&limit=1`)
    expect(files.status).toBe(200)
    expect(json(files)).toMatchObject({ workspaceId: 'w1', total: 3, truncated: false, files: [{ relPath: 'b.txt' }] })

    const sessions = await invoke(runtime.handleSyncSessions, 'GET', `/api/threadharbor.sync.sessions?nodeId=${nodeId}`)
    expect(json(sessions)).toMatchObject({ total: 1, sessions: [{ sessionId: 's1', snapshot: { state: 'ready' } }] })

    const session = await invoke(runtime.handleSyncSession, 'GET', `/api/threadharbor.sync.session?nodeId=${nodeId}&sessionId=s1&offset=0&limit=1`)
    expect(session.status).toBe(200)
    expect(json(session)).toMatchObject({
      meta: { sessionId: 's1', title: '会话一', state: 'ready' },
      total: 2,
      nextOffset: 1,
      events: [{ type: 'message', text: 'hi' }],
    })
    const page2 = await invoke(runtime.handleSyncSession, 'GET', `/api/threadharbor.sync.session?nodeId=${nodeId}&sessionId=s1&offset=1&limit=5`)
    expect(json(page2)).toMatchObject({ nextOffset: null, events: [{ text: 'yo' }] })
    const missing = await invoke(runtime.handleSyncSession, 'GET', `/api/threadharbor.sync.session?nodeId=${nodeId}&sessionId=missing`)
    expect(missing.status).toBe(404)
    expect(json(missing)).toEqual({ error: 'session-not-found' })

    const del = await invoke(runtime.handleSyncDelete, 'POST', '/api/threadharbor.sync.delete', { body: { nodeId, what: 'snapshot' } })
    expect(del.status).toBe(200)
    await expect(readFile(store.manifestPath(nodeId), 'utf8')).rejects.toThrow()
  })

  it('mirror.remove 删除镜像目录并清理 manifest 状态', async () => {
    const { runtime, store, machineId } = await makeRuntime()
    const nodeId = 'n1'
    await store.writeMirrorFile(nodeId, 'w1', 'p', 'a.txt', Buffer.from('x'))
    await store.writeMirrorManifest(nodeId, 'w1', { workspaceId: 'w1', slug: 'p', path: '/p', updatedAt: 1, files: {}, sourceMissing: [], skipped: [] })
    await store.writeManifest(nodeId, {
      ...emptySyncManifest(machineId, nodeId),
      workspaces: {
        state: 'ready', updatedAt: 1, count: 1,
        files: { w1: { path: '/p', state: 'mirrored', entries: 1, bytes: 1, truncated: false, mirroredAt: 5, error: null } },
      },
    })
    const removed = await invoke(runtime.handleSyncMirrorRemove, 'POST', '/api/threadharbor.sync.mirror.remove', { body: { nodeId, workspaceId: 'w1' } })
    expect(removed.status).toBe(200)
    expect(json(removed)).toEqual({ ok: true })
    const manifest = await store.readManifest(nodeId)
    expect(manifest.workspaces.files['w1']).toMatchObject({ state: 'listed', mirroredAt: 0 })
  })
})
