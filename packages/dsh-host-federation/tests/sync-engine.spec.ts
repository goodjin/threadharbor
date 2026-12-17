import { mkdtemp, readFile, stat, writeFile, mkdir, rm } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RateLimiter, SyncEngine, SyncEngineError } from '../src/sync-engine.ts'
import type { SyncLimits } from '../src/sync-types.ts'
import { attachMuxServer, buildZip, jsonReply, startTestServer, type TestServer } from './sync-fixtures.ts'

type FakeWorkspace = {
  workspaceId: string
  path: string
  title: string
  sessionIds: string[]
}

type FakeFiles = {
  entries: { name: string; type: 'file' | 'directory' | 'other'; size?: number; mtime?: number }[]
  files: Record<string, Buffer>
  truncated?: boolean
}

type FakeState = {
  nodes: { nodeId: string; title: string; online: boolean; tunnelUp: boolean }[]
  sessions: { sessionId: string; title?: string; updatedAt: number }[]
  workspaces: FakeWorkspace[] | null
  exports: Map<string, Buffer>
  exportDelayMs: number
  workspaceChildren: Record<string, FakeFiles>
  warm: { state: string; done: number; total: number; pollsUntilDone: number; rev: string } | 'unsupported'
  warmCancelled: number
  warmStatusCalls: number
  exportRequests: Record<string, number>
  readRequests: string[]
  activeExports: number
  maxActiveExports: number
  switchCount: number
  muxOpens: number
}

function makeState(overrides: Partial<FakeState> = {}): FakeState {
  return {
    nodes: [
      { nodeId: 'bridge1', title: 'bridge1', online: true, tunnelUp: true },
      { nodeId: 'macmini', title: 'macmini', online: true, tunnelUp: true },
    ],
    sessions: [
      { sessionId: 's1', title: '会话一', updatedAt: 10 },
      { sessionId: 's2', title: '会话二', updatedAt: 20 },
    ],
    workspaces: [
      { workspaceId: 'w1', path: '/Users/good/proj', title: 'proj', sessionIds: ['s1'] },
    ],
    exports: new Map([
      ['s1', buildZip([{ name: 'session.v2.jsonl', data: `${JSON.stringify({ version: 2, id: 's1', title: '会话一' })}\n${JSON.stringify({ seq: 1, type: 'message', data: { role: 'user', content: 'hello' } })}\n` }])],
      ['s2', buildZip([{ name: 'session.v2.jsonl', data: `${JSON.stringify({ version: 2, id: 's2', title: '会话二' })}\n${JSON.stringify({ seq: 1, type: 'message', data: { role: 'assistant', content: 'world' } })}\n` }])],
    ]),
    exportDelayMs: 0,
    workspaceChildren: {
      '': {
        entries: [
          { name: 'src', type: 'directory' },
          { name: 'a.txt', type: 'file', size: 5 },
          { name: '.env', type: 'file', size: 3 },
          { name: 'big.bin', type: 'file', size: 999 },
        ],
        files: {},
      },
      src: {
        entries: [{ name: 'main.ts', type: 'file', size: 4 }],
        files: {},
      },
    },
    warm: { state: 'running', done: 0, total: 2, pollsUntilDone: 1, rev: 'rev-1' },
    warmCancelled: 0,
    warmStatusCalls: 0,
    exportRequests: {},
    readRequests: [],
    activeExports: 0,
    maxActiveExports: 0,
    switchCount: 0,
    muxOpens: 0,
    ...overrides,
  }
}

async function startFakeCentral(initial: FakeState): Promise<{ state: FakeState; server: TestServer; origin: string }> {
  const state = initial
  const server = await startTestServer(async (req: IncomingMessage, res: ServerResponse, body: Buffer) => {
    const url = req.url ?? '/'
    if (req.method === 'GET' && url === '/central/v1/nodes') {
      return jsonReply(res, { webMode: 'path', nodes: state.nodes })
    }
    if (req.method === 'POST' && url === '/central/v1/switch') {
      state.switchCount += 1
      const parsed = JSON.parse(body.toString()) as { toNodeId: string }
      if (!state.nodes.some(node => node.nodeId === parsed.toNodeId)) return jsonReply(res, { error: 'unknown-node' }, 404)
      return jsonReply(res, { grant: `grant-${String(state.switchCount)}`, toNodeId: parsed.toNodeId, expiresAt: 0 })
    }
    if (req.method === 'POST' && url === '/central/v1/warm') {
      if (state.warm === 'unsupported') return jsonReply(res, { error: 'not-found' }, 404)
      return jsonReply(res, { jobId: 'warm-1', nodeId: JSON.parse(body.toString()).nodeId, state: 'running', startedAt: 1 })
    }
    if (req.method === 'GET' && url.startsWith('/central/v1/warm/status')) {
      state.warmStatusCalls += 1
      if (state.warm === 'unsupported') return jsonReply(res, { error: 'not-found' }, 404)
      const warm = state.warm
      if (warm.state === 'running' && warm.pollsUntilDone <= 0) warm.state = 'ready'
      else if (warm.state === 'running') warm.pollsUntilDone -= 1
      return jsonReply(res, {
        nodeId: 'bridge1', state: warm.state, phase: warm.state === 'ready' ? 'done' : 'fetch-assets',
        done: warm.state === 'ready' ? warm.total : warm.done, total: warm.total,
        bytes: 100, totalBytes: 200, percent: warm.state === 'ready' ? 100 : 50,
        rev: warm.rev, cachedAt: warm.state === 'ready' ? 555 : undefined,
      })
    }
    if (req.method === 'POST' && url === '/central/v1/warm/cancel') {
      state.warmCancelled += 1
      return jsonReply(res, { nodeId: 'bridge1', state: 'idle' })
    }
    const exchange = /^\/h\/([^/]+)\/\?switch=/.exec(url)
    if (exchange !== null) {
      const nodeId = decodeURIComponent(exchange[1] ?? '')
      res.writeHead(303, { 'set-cookie': `dsh-auth-x--${nodeId}=cookie; Path=/h/${nodeId}` })
      res.end()
      return
    }
    const nodeApi = /^\/h\/([^/]+)(\/api\/.*)$/.exec(url)
    if (nodeApi === null) return jsonReply(res, { error: 'not-found' }, 404)
    const nodeId = decodeURIComponent(nodeApi[1] ?? '')
    const apiPath = nodeApi[2] ?? ''
    if (req.headers.cookie !== `dsh-auth-x--${nodeId}=cookie`) return jsonReply(res, { error: 'unauthorized' }, 401)
    if (apiPath === '/api/session/list') {
      return jsonReply(res, { rpcId: 'r', result: { ok: true, value: { items: state.sessions.map(s => ({ sessionId: s.sessionId, updatedAt: s.updatedAt, projections: { title: s.title } })) } } })
    }
    if (apiPath.startsWith('/api/session.export')) {
      const sessionId = new URL(url, 'http://x').searchParams.get('sessionId') ?? ''
      state.exportRequests[sessionId] = (state.exportRequests[sessionId] ?? 0) + 1
      state.activeExports += 1
      state.maxActiveExports = Math.max(state.maxActiveExports, state.activeExports)
      if (state.exportDelayMs > 0) await new Promise(resolve => { setTimeout(resolve, state.exportDelayMs) })
      const data = state.exports.get(sessionId)
      state.activeExports -= 1
      if (data === undefined) return jsonReply(res, { error: 'not-found' }, 404)
      res.writeHead(200, { 'content-type': 'application/zip', 'content-length': data.length })
      res.end(data)
      return
    }
    if (apiPath === '/api/workspace/list') {
      if (state.workspaces === null) return jsonReply(res, { error: 'not-found' }, 404)
      return jsonReply(res, { value: { items: state.workspaces } })
    }
    if (apiPath === '/api/workspaceFiles/list') {
      const payload = JSON.parse(body.toString()) as { payload: { args: { path: string } } }
      const key = payload.payload.args.path === '.' ? '' : payload.payload.args.path
      const listing = state.workspaceChildren[key]
      if (listing === undefined) return jsonReply(res, { rpcId: 'r', result: { ok: true, value: { path: payload.payload.args.path, entries: [], truncated: false } } })
      return jsonReply(res, { rpcId: 'r', result: { ok: true, value: { path: payload.payload.args.path, entries: listing.entries, truncated: listing.truncated === true } } })
    }
    if (apiPath === '/api/workspaceFiles/readBytes') {
      const payload = JSON.parse(body.toString()) as { payload: { args: { path: string } } }
      const rel = payload.payload.args.path
      state.readRequests.push(rel)
      const file = state.workspaceChildren['']?.files[rel] ?? state.workspaceChildren.src?.files[rel]
      if (file === undefined) return jsonReply(res, { rpcId: 'r', result: { ok: false, error: { code: 'workspace-file/not-found' } } })
      return jsonReply(res, { rpcId: 'r', result: { ok: true, value: { data: file.toString('base64'), bytes: file.length } } })
    }
    return jsonReply(res, { error: 'not-found' }, 404)
  })
  attachMuxServer(server.server, {
    reject: (req, url) => {
      const match = /^\/h\/([^/]+)\/api\/remote\.mux$/.exec(url.pathname) ?? /^\/api\/remote\.mux$/.exec(url.pathname)
      if (match === null) return 404
      const nodeId = match[1] === undefined ? (state.nodes[0]?.nodeId ?? 'bridge1') : decodeURIComponent(match[1])
      if (req.headers.cookie !== `dsh-auth-x--${nodeId}=cookie`) return 401
      return undefined
    },
    onConnect: (_req, _url, peer) => {
      let opened = false
      peer.onMessage(message => {
        if (message['type'] !== 'open') return
        // A second open on the same mux socket is a protocol violation.
        if (opened) { peer.close(1002); return }
        opened = true
        const streamId = message['streamId']
        const endpoint = message['endpoint']
        if (typeof streamId !== 'string' || endpoint !== 'workspace/follow') {
          peer.send({ type: 'error', streamId: streamId ?? 'unknown', error: { code: 'gateway/lookup-not-found', message: 'not found', details: {} } })
          return
        }
        if (state.workspaces === null) {
          // Simulates an older node without the workspace/follow stream endpoint.
          peer.send({ type: 'error', streamId, error: { code: 'gateway/lookup-not-found', message: 'not found', details: {} } })
          return
        }
        state.muxOpens += 1
        peer.send({
          type: 'item',
          streamId,
          value: {
            type: 'baseline',
            value: { items: state.workspaces, archivedSessionIds: [], pinnedSessionIds: [] },
          },
        })
      })
    },
  })
  return { state, server, origin: server.origin }
}

const roots: string[] = []
const servers: TestServer[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => server.close()))
  await Promise.all(roots.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function makeEngine(origin: string, limits: Partial<SyncLimits> = {}, extra: { snapshotRoot?: string } = {}) {
  const root = extra.snapshotRoot ?? await mkdtemp(join(tmpdir(), 'th-sync-engine-'))
  if (extra.snapshotRoot === undefined) roots.push(root)
  const engine = new SyncEngine({
    config: { centralBaseUrl: origin, sharedToken: 'shared-token', nodeId: 'desktop', dshPort: 3080 },
    snapshotRoot: root,
    machineId: () => 'machine-1',
    retryDelaysMs: [0, 0],
    warmStatusCacheMs: 0,
    limits: { warmPollMs: 1, ...limits },
    log: () => {},
  })
  await engine.ready
  return { engine, root }
}

describe('sync-engine：P2 元数据与概览', () => {
  it('sessionsMeta：落 sessions/workspaces index 与 manifest，overview 计数正确', async () => {
    const fake = await startFakeCentral(makeState())
    servers.push(fake.server)
    const { engine, root } = await makeEngine(fake.origin)
    const started = await engine.start({ nodeId: 'bridge1', scopes: ['sessionsMeta'] })
    expect(started.state).toBe('queued')
    await engine.waitForIdle()
    const overview = await engine.overview()
    const node = overview.nodes['bridge1']!
    expect(node.sessionsMeta).toMatchObject({ state: 'ready', done: 2, total: 2, percent: 100 })
    expect(node.activeJob).toBeUndefined()
    expect(overview).toMatchObject({ machineId: 'machine-1', enabled: true, snapshotRoot: join(root, 'snapshots', 'machine-1') })
    expect(overview.quota).toMatchObject({ maxBytes: 2 * 1024 * 1024 * 1024, mirrorsMaxBytes: 1024 * 1024 * 1024 })
    expect(overview.quota?.usedBytes).toBeGreaterThan(0)
    expect(node.quota).toMatchObject({ maxBytes: 2 * 1024 * 1024 * 1024, mirrorsMaxBytes: 1024 * 1024 * 1024 })
    expect(node.quota?.usedBytes).toBeGreaterThan(0)
    const sessionsIndex = JSON.parse(await readFile(join(root, 'snapshots/machine-1/bridge1/sessions/index.json'), 'utf8'))
    expect(sessionsIndex.sessions.map((s: { sessionId: string }) => s.sessionId)).toEqual(['s1', 's2'])
    const workspacesIndex = JSON.parse(await readFile(join(root, 'snapshots/machine-1/bridge1/workspaces/index.json'), 'utf8'))
    expect(workspacesIndex.workspaces[0]).toMatchObject({ workspaceId: 'w1', path: '/Users/good/proj' })
    const manifest = JSON.parse(await readFile(join(root, 'snapshots/machine-1/bridge1/manifest.json'), 'utf8'))
    expect(manifest.sessionsMeta).toMatchObject({ state: 'ready', count: 2 })
    const listed = await engine.sessions('bridge1', 0, 10)
    expect(listed.total).toBe(2)
    expect(listed.sessions[0]).toMatchObject({ sessionId: 's1', title: '会话一' })
    const ws = await engine.workspaces('bridge1')
    expect(ws.workspaces[0]).toMatchObject({ workspaceId: 'w1', sessionCount: 1 })
    const dirMode = (await stat(join(root, 'snapshots/machine-1/bridge1'))).mode & 0o777
    const fileMode = (await stat(join(root, 'snapshots/machine-1/bridge1/manifest.json'))).mode & 0o777
    expect(dirMode).toBe(0o700)
    expect(fileMode).toBe(0o600)
  })

  it('0.2.2：workspace baseline 缺失时 workspaces 标 unsupported，会话元数据仍 ready；content 默认模式 unsupported、all 模式仍可同步', async () => {
    const fake = await startFakeCentral(makeState({ workspaces: null }))
    servers.push(fake.server)
    const { engine } = await makeEngine(fake.origin)
    await engine.start({ nodeId: 'bridge1', scopes: ['sessionsMeta', 'workspaces'] })
    await engine.waitForIdle()
    let overview = await engine.overview()
    expect(overview.nodes['bridge1']?.sessionsMeta.state).toBe('ready')
    expect(overview.nodes['bridge1']?.workspaces.state).toBe('unsupported')
    await engine.start({ nodeId: 'bridge1', scopes: ['sessionsContent'] })
    await engine.waitForIdle()
    overview = await engine.overview()
    expect(overview.nodes['bridge1']?.sessionsContent.state).toBe('unsupported')
    await engine.start({ nodeId: 'bridge1', scopes: ['sessionsContent'], content: { mode: 'all' } })
    await engine.waitForIdle()
    overview = await engine.overview()
    expect(overview.nodes['bridge1']?.sessionsContent.state).toBe('ready')
    expect(fake.state.exportRequests['s1']).toBe(1)
    expect(fake.state.exportRequests['s2']).toBe(1)
  })
})

describe('sync-engine：P3 会话内容只读快照', () => {
  it('默认只同步工作区归属会话；updatedAt 不变跳过、变化重拉；查看器分页与 meta/viewer 落盘', async () => {
    const fake = await startFakeCentral(makeState())
    servers.push(fake.server)
    const { engine, root } = await makeEngine(fake.origin)
    await engine.start({ nodeId: 'bridge1', scopes: ['sessionsContent'] })
    await engine.waitForIdle()
    expect(fake.state.exportRequests).toEqual({ s1: 1 })
    let overview = await engine.overview()
    expect(overview.nodes['bridge1']?.sessionsContent).toMatchObject({ state: 'ready', done: 1, total: 1, percent: 100 })
    const zipPath = join(root, 'snapshots/machine-1/bridge1/sessions/s1/export.zip')
    expect((await stat(zipPath)).isFile()).toBe(true)
    expect(await stat(join(root, 'snapshots/machine-1/bridge1/sessions/s1/viewer.json')).then(s => s.isFile())).toBe(true)
    expect(await stat(join(root, 'snapshots/machine-1/bridge1/sessions/s1/meta.json')).then(s => s.isFile())).toBe(true)
    // Incremental: no changes → no new export request.
    await engine.start({ nodeId: 'bridge1', scopes: ['sessionsContent'] })
    await engine.waitForIdle()
    expect(fake.state.exportRequests).toEqual({ s1: 1 })
    // Changed updatedAt + changed content → re-download and replace.
    fake.state.sessions[0]!.updatedAt = 30
    fake.state.exports.set('s1', buildZip([{ name: 'session.v2.jsonl', data: `${JSON.stringify({ version: 2, id: 's1', title: '新标题' })}\n${JSON.stringify({ seq: 1, type: 'message', data: { role: 'user', content: 'changed' } })}\n` }]))
    await engine.start({ nodeId: 'bridge1', scopes: ['sessionsContent'] })
    await engine.waitForIdle()
    expect(fake.state.exportRequests['s1']).toBe(2)
    const manifest = JSON.parse(await readFile(join(root, 'snapshots/machine-1/bridge1/manifest.json'), 'utf8'))
    expect(manifest.sessionsContent.sessions.s1).toMatchObject({ updatedAt: 30, state: 'ready' })
    const page = await engine.session('bridge1', 's1', 0, 1)
    expect(page.total).toBe(1)
    expect(page.nextOffset).toBeNull()
    expect(page.meta).toMatchObject({ sessionId: 's1', title: '新标题', state: 'ready' })
    expect((page.events[0] as { text?: string }).text).toBe('changed')
    // selected mode can pick s2 explicitly.
    await engine.start({ nodeId: 'bridge1', scopes: ['sessionsContent'], content: { mode: 'selected', sessionIds: ['s2'] } })
    await engine.waitForIdle()
    expect(fake.state.exportRequests['s2']).toBe(1)
    // Source deletion keeps the snapshot and marks sourceMissing.
    fake.state.sessions = fake.state.sessions.filter(s => s.sessionId !== 's1')
    await engine.start({ nodeId: 'bridge1', scopes: ['sessionsContent'], content: { mode: 'all' } })
    await engine.waitForIdle()
    const after = JSON.parse(await readFile(join(root, 'snapshots/machine-1/bridge1/manifest.json'), 'utf8'))
    expect(after.sessionsContent.sessions.s1).toMatchObject({ sourceMissing: true, state: 'ready' })
    expect((await stat(zipPath)).isFile()).toBe(true)
  })

  it('单会话超过上限标 too-large；快照总配额阻止继续下载', async () => {
    const fake = await startFakeCentral(makeState())
    servers.push(fake.server)
    const smallZip = buildZip([{ name: 'session.v2.jsonl', data: '{"id":"s2"}\n' }])
    fake.state.exports.set('s2', smallZip)
    fake.state.exports.set('s1', buildZip([{ name: 'session.v2.jsonl', data: '{"id":"s1"}\n' }]))
    const s1Size = fake.state.exports.get('s1')!.length
    fake.state.exports.set('s2', Buffer.concat([buildZip([{ name: 'session.v2.jsonl', data: '{"id":"s2"}\n' }]), Buffer.alloc(400)]))
    const { engine, root } = await makeEngine(fake.origin, { maxSessionZipBytes: s1Size + 50 }, {})
    await engine.start({ nodeId: 'bridge1', scopes: ['sessionsContent'], content: { mode: 'all' } })
    await engine.waitForIdle()
    const manifest = JSON.parse(await readFile(join(root, 'snapshots/machine-1/bridge1/manifest.json'), 'utf8'))
    expect(manifest.sessionsContent.sessions.s2).toMatchObject({ state: 'too-large', error: 'too-large' })
    expect(manifest.sessionsContent.state).toBe('partial')
    expect(manifest.sessionsContent.sessions.s1.state).toBe('ready')
    // Quota: a tiny quota blocks any new download.
    const fake2 = await startFakeCentral(makeState())
    servers.push(fake2.server)
    const { engine: engine2, root: root2 } = await makeEngine(fake2.origin, { snapshotMaxBytes: 1 })
    await engine2.start({ nodeId: 'bridge1', scopes: ['sessionsContent'], content: { mode: 'all' } })
    await engine2.waitForIdle()
    expect(fake2.state.exportRequests).toEqual({})
    const manifest2 = JSON.parse(await readFile(join(root2, 'snapshots/machine-1/bridge1/manifest.json'), 'utf8'))
    expect(manifest2.sessionsContent.state).toBe('failed')
    expect(manifest2.lastError).toBe('quota-exceeded')
  })
})

describe('sync-engine：P4 工作区清单与单向镜像', () => {
  it('工作区清单：递归受限、截断标记、files/workspaces 查询', async () => {
    const fake = await startFakeCentral(makeState())
    servers.push(fake.server)
    fake.state.workspaceChildren['']!.truncated = true
    const { engine, root } = await makeEngine(fake.origin, { workspaceListMaxEntries: 3 })
    await engine.start({ nodeId: 'bridge1', scopes: ['workspaces'] })
    await engine.waitForIdle()
    const overview = await engine.overview()
    expect(overview.nodes['bridge1']?.workspaces.state).toBe('ready')
    expect(fake.state.muxOpens).toBeGreaterThan(0)
    const files = await engine.files('bridge1', 'w1', 0, 10)
    expect(files.truncated).toBe(true)
    expect(files.total).toBe(3)
    expect(files.files.map(entry => entry.relPath)).toEqual(['src', 'a.txt', '.env'])
    const stored = JSON.parse(await readFile(join(root, 'snapshots/machine-1/bridge1/workspaces/w1/files.json'), 'utf8'))
    expect(stored.truncated).toBe(true)
    const ws = await engine.workspaces('bridge1')
    expect(ws.workspaces[0]).toMatchObject({ files: { state: 'truncated', truncated: true } })
  })

  it('镜像：排除项/上限生效、增量跳过、同大小改 mtime 覆盖、源端删除不删本机、mirror.remove 清理', async () => {
    const fake = await startFakeCentral(makeState())
    servers.push(fake.server)
    fake.state.workspaceChildren['']!.entries = [
      { name: 'src', type: 'directory' },
      { name: 'a.txt', type: 'file', size: 5, mtime: 100 },
      { name: '.env', type: 'file', size: 6, mtime: 101 },
      { name: 'big.bin', type: 'file', size: 999, mtime: 102 },
    ]
    fake.state.workspaceChildren['']!.files = {
      'a.txt': Buffer.from('hello'),
      '.env': Buffer.from('secret'),
      'big.bin': Buffer.from('big'),
    }
    fake.state.workspaceChildren.src!.entries = [{ name: 'main.ts', type: 'file', size: 4, mtime: 200 }]
    fake.state.workspaceChildren.src!.files = { 'src/main.ts': Buffer.from('main') }
    const { engine, root } = await makeEngine(fake.origin, { mirrorMaxFileBytes: 100 })
    await engine.start({ nodeId: 'bridge1', scopes: ['workspaces'] })
    await engine.waitForIdle()
    const job = await engine.mirror('bridge1', 'w1')
    expect(job.state).toBe('queued')
    await engine.waitForIdle()
    const mirrorManifest = JSON.parse(await readFile(join(root, 'snapshots/machine-1/bridge1/mirrors/w1/manifest.json'), 'utf8'))
    expect(Object.keys(mirrorManifest.files).sort()).toEqual(['a.txt', 'src/main.ts'])
    expect(mirrorManifest.files['a.txt']).toMatchObject({ size: 5, mtime: 100 })
    expect(mirrorManifest.files['src/main.ts']).toMatchObject({ size: 4, mtime: 200 })
    expect(mirrorManifest.skipped).toEqual(expect.arrayContaining([
      { relPath: '.env', reason: 'sensitive:.env' },
      { relPath: 'big.bin', reason: 'too-large' },
    ]))
    const mirrorRoot = join(root, 'snapshots/machine-1/bridge1/mirrors/w1/proj')
    expect(await readFile(join(mirrorRoot, 'src/main.ts'), 'utf8')).toBe('main')
    await expect(stat(join(mirrorRoot, '.env'))).rejects.toThrow()
    expect(fake.state.readRequests.sort()).toEqual(['a.txt', 'src/main.ts'])
    // Second run: size AND mtime unchanged → skipped (no new reads).
    fake.state.readRequests = []
    await engine.mirror('bridge1', 'w1')
    await engine.waitForIdle()
    expect(fake.state.readRequests).toEqual([])
    // Same-size content change with a new mtime → re-download and overwrite.
    fake.state.workspaceChildren['']!.entries = fake.state.workspaceChildren['']!.entries.map(entry =>
      entry.name === 'a.txt' ? { ...entry, mtime: 150 } : entry)
    fake.state.workspaceChildren['']!.files['a.txt'] = Buffer.from('world')
    await engine.start({ nodeId: 'bridge1', scopes: ['workspaces'] })
    await engine.waitForIdle()
    await engine.mirror('bridge1', 'w1')
    await engine.waitForIdle()
    expect(fake.state.readRequests).toEqual(['a.txt'])
    expect(await readFile(join(mirrorRoot, 'a.txt'), 'utf8')).toBe('world')
    const changed = JSON.parse(await readFile(join(root, 'snapshots/machine-1/bridge1/mirrors/w1/manifest.json'), 'utf8'))
    expect(changed.files['a.txt']).toMatchObject({ size: 5, mtime: 150 })
    // Source deletes a.txt: local file kept, sourceMissing recorded.
    fake.state.readRequests = []
    fake.state.workspaceChildren['']!.entries = fake.state.workspaceChildren['']!.entries.filter(entry => entry.name !== 'a.txt')
    delete fake.state.workspaceChildren['']!.files['a.txt']
    await engine.start({ nodeId: 'bridge1', scopes: ['workspaces'] })
    await engine.waitForIdle()
    await engine.mirror('bridge1', 'w1')
    await engine.waitForIdle()
    expect(fake.state.readRequests).toEqual([])
    const updated = JSON.parse(await readFile(join(root, 'snapshots/machine-1/bridge1/mirrors/w1/manifest.json'), 'utf8'))
    expect(updated.sourceMissing).toContain('a.txt')
    expect(await readFile(join(mirrorRoot, 'a.txt'), 'utf8')).toBe('world')
    // Mirror state visible on workspaces route; mirror.remove deletes the mirror directory.
    const ws = await engine.workspaces('bridge1')
    expect(ws.workspaces[0]).toMatchObject({ mirror: { files: 2 } })
    expect(ws.quota.maxBytes).toBeGreaterThan(0)
    await engine.remove('bridge1', 'mirror', 'w1')
    await expect(stat(join(root, 'snapshots/machine-1/bridge1/mirrors/w1'))).rejects.toThrow()
  })

  it('镜像：mtime 缺失时保守重取（同大小也重新下载）', async () => {
    const fake = await startFakeCentral(makeState())
    servers.push(fake.server)
    fake.state.workspaceChildren['']!.entries = [
      { name: 'src', type: 'directory' },
      { name: 'a.txt', type: 'file', size: 5 },
    ]
    fake.state.workspaceChildren['']!.files = { 'a.txt': Buffer.from('hello') }
    fake.state.workspaceChildren['src'] = { entries: [], files: {} }
    const { engine, root } = await makeEngine(fake.origin, { mirrorMaxFileBytes: 100 })
    await engine.start({ nodeId: 'bridge1', scopes: ['workspaces'] })
    await engine.waitForIdle()
    await engine.mirror('bridge1', 'w1')
    await engine.waitForIdle()
    expect(fake.state.readRequests).toEqual(['a.txt'])
    fake.state.readRequests = []
    await engine.mirror('bridge1', 'w1')
    await engine.waitForIdle()
    expect(fake.state.readRequests).toEqual(['a.txt'])
    const manifest = JSON.parse(await readFile(join(root, 'snapshots/machine-1/bridge1/mirrors/w1/manifest.json'), 'utf8'))
    expect(manifest.files['a.txt']).not.toHaveProperty('mtime')
  })

  it('镜像按实际 data.length 校验单文件上限与累计配额，不依赖节点自报 size', async () => {
    // Node under-reports size=1 while the real file is 100 bytes.
    const fake = await startFakeCentral(makeState())
    servers.push(fake.server)
    fake.state.workspaceChildren['']!.entries = [
      { name: 'src', type: 'directory' },
      { name: 'lie.txt', type: 'file', size: 1, mtime: 10 },
    ]
    fake.state.workspaceChildren['']!.files = { 'lie.txt': Buffer.alloc(100, 65) }
    const { engine, root } = await makeEngine(fake.origin, { mirrorMaxFileBytes: 50 })
    await engine.start({ nodeId: 'bridge1', scopes: ['workspaces'] })
    await engine.waitForIdle()
    await engine.mirror('bridge1', 'w1')
    await engine.waitForIdle()
    const manifest = JSON.parse(await readFile(join(root, 'snapshots/machine-1/bridge1/mirrors/w1/manifest.json'), 'utf8'))
    expect(manifest.skipped).toEqual(expect.arrayContaining([{ relPath: 'lie.txt', reason: 'too-large' }]))
    expect(manifest.files).toEqual({})
    await expect(stat(join(root, 'snapshots/machine-1/bridge1/mirrors/w1/proj/lie.txt'))).rejects.toThrow()

    // Cumulative actual bytes exceed mirrorMaxTotalBytes: workspace marked failed.
    const fake2 = await startFakeCentral(makeState())
    servers.push(fake2.server)
    fake2.state.workspaceChildren['']!.entries = [
      { name: 'src', type: 'directory' },
      { name: 'f1.bin', type: 'file', size: 1, mtime: 10 },
      { name: 'f2.bin', type: 'file', size: 1, mtime: 11 },
    ]
    fake2.state.workspaceChildren['']!.files = { 'f1.bin': Buffer.alloc(100, 65), 'f2.bin': Buffer.alloc(100, 66) }
    const { engine: engine2 } = await makeEngine(fake2.origin, { mirrorMaxFileBytes: 1000, mirrorMaxTotalBytes: 150 })
    await engine2.start({ nodeId: 'bridge1', scopes: ['workspaces'] })
    await engine2.waitForIdle()
    await engine2.mirror('bridge1', 'w1')
    await engine2.waitForIdle()
    const ws2 = await engine2.workspaces('bridge1')
    expect(ws2.workspaces[0]).toMatchObject({ files: { state: 'failed', error: 'workspace-too-large' } })
    expect(fake2.state.readRequests).toHaveLength(2)
  })

  it('工作区超过镜像上限（文件数/总字节）时拒绝且不下载', async () => {
    const fake = await startFakeCentral(makeState())
    servers.push(fake.server)
    const { engine } = await makeEngine(fake.origin, { mirrorMaxFiles: 1 })
    await engine.start({ nodeId: 'bridge1', scopes: ['workspaces'] })
    await engine.waitForIdle()
    fake.state.workspaceChildren['']!.files = { 'a.txt': Buffer.from('hello'), 'src/main.ts': Buffer.from('main') }
    await engine.mirror('bridge1', 'w1')
    await engine.waitForIdle()
    expect(fake.state.readRequests).toEqual([])
    const overview = await engine.overview()
    expect(overview.nodes['bridge1']?.workspaces.state).toBe('partial')
    const ws = await engine.workspaces('bridge1')
    expect(ws.workspaces[0]).toMatchObject({ files: { state: 'failed', error: 'workspace-too-large' } })
  })
})

describe('sync-engine：P1 warm 代理、取消、重启与并发', () => {
  it('frontend：代理中心 warm 并轮询到 ready，更新 manifest 与 overview；overview 2 秒缓存', async () => {
    let now = 1_000
    const fake = await startFakeCentral(makeState({ warm: { state: 'running', done: 0, total: 2, pollsUntilDone: 1, rev: 'rev-9' } }))
    servers.push(fake.server)
    const root = await mkdtemp(join(tmpdir(), 'th-sync-engine-'))
    roots.push(root)
    const engine = new SyncEngine({
      config: { centralBaseUrl: fake.origin, sharedToken: 'shared-token', nodeId: 'desktop', dshPort: 3080 },
      snapshotRoot: root, machineId: () => 'm', retryDelaysMs: [0, 0], log: () => {}, now: () => now,
    })
    await engine.ready
    await engine.start({ nodeId: 'bridge1', scopes: ['frontend'] })
    await engine.waitForIdle()
    const realManifest = JSON.parse(await readFile(join(root, 'snapshots/m/bridge1/manifest.json'), 'utf8'))
    expect(realManifest.frontend).toMatchObject({ state: 'ready', rev: 'rev-9', assets: 2, bytes: 100, cachedAt: 555 })
    const overview1 = await engine.overview()
    expect(overview1.nodes['bridge1']?.frontend).toMatchObject({ state: 'ready', done: 2, total: 2, percent: 100 })
    const afterFirstOverview = fake.state.warmStatusCalls
    await engine.overview()
    expect(fake.state.warmStatusCalls).toBe(afterFirstOverview)
    now += 2_500
    await engine.overview()
    expect(fake.state.warmStatusCalls).toBeGreaterThan(afterFirstOverview)
  })

  it('frontend：中心无 warm 接口（404）→ unsupported；取消调用 warm/cancel 并标 cancelled', async () => {
    const fake = await startFakeCentral(makeState({ warm: 'unsupported' }))
    servers.push(fake.server)
    const { engine } = await makeEngine(fake.origin)
    await engine.start({ nodeId: 'bridge1', scopes: ['frontend'] })
    await engine.waitForIdle()
    const overview = await engine.overview()
    expect(overview.nodes['bridge1']?.frontend.state).toBe('unsupported')

    const slow = await startFakeCentral(makeState({ warm: { state: 'running', done: 0, total: 0, pollsUntilDone: 10_000, rev: 'r' } }))
    servers.push(slow.server)
    const root = await mkdtemp(join(tmpdir(), 'th-sync-engine-'))
    roots.push(root)
    const engine2 = new SyncEngine({
      config: { centralBaseUrl: slow.origin, sharedToken: 't', nodeId: 'desktop', dshPort: 3080 },
      snapshotRoot: root, machineId: () => 'm', retryDelaysMs: [0, 0], limits: { warmPollMs: 20 }, log: () => {},
    })
    await engine2.ready
    await engine2.start({ nodeId: 'bridge1', scopes: ['frontend'] })
    await new Promise(resolve => { setTimeout(resolve, 30) })
    const cancelled = await engine2.cancel('bridge1')
    expect(cancelled.state).toBe('cancelled')
    expect(slow.state.warmCancelled).toBeGreaterThan(0)
  })

  it('取消运行中的内容任务：job=cancelled、临时文件清理；重启后 running 标 interrupted，可重试', async () => {
    const fake = await startFakeCentral(makeState({ exportDelayMs: 120 }))
    servers.push(fake.server)
    const { engine, root } = await makeEngine(fake.origin)
    await engine.start({ nodeId: 'bridge1', scopes: ['sessionsContent'], content: { mode: 'all' } })
    await new Promise(resolve => { setTimeout(resolve, 20) })
    const result = await engine.cancel('bridge1')
    expect(result.state).toBe('cancelled')
    const overview = await engine.overview()
    expect(overview.nodes['bridge1']?.activeJob).toBeUndefined()
    const files = await stat(join(root, 'snapshots/machine-1/bridge1/sessions/s1')).then(() => true).catch(() => false)
    expect(files).toBe(false)

    // Restart recovery: persisted running job becomes failed/interrupted and retry works.
    await mkdir(join(root, 'state'), { recursive: true })
    await writeFile(join(root, 'state', 'jobs.json'), JSON.stringify({
      jobs: [{ jobId: 'old', nodeId: 'macmini', scopes: ['sessionsMeta'], state: 'running', phase: 'sessionsMeta', done: 0, total: 0, bytes: 0, totalBytes: 0, percent: 0, startedAt: 1, updatedAt: 1 }],
    }))
    const restarted = await makeEngine(fake.origin, {}, { snapshotRoot: root })
    const jobs = JSON.parse(await readFile(join(root, 'state', 'jobs.json'), 'utf8').catch(() => '{"jobs":[]}')) as { jobs: Array<{ jobId: string; state: string; error?: string }> }
    expect(jobs.jobs[0]).toMatchObject({ jobId: 'old', state: 'failed', error: 'interrupted' })
    await restarted.engine.retry('macmini')
    await restarted.engine.waitForIdle()
    const overview2 = await restarted.engine.overview()
    expect(overview2.nodes['macmini']?.sessionsMeta.state).toBe('ready')
  })

  it('同节点并发 start 返回 409；不同节点全局串行（同时最多一个 export 在跑）；rename/delete snapshot 清理', async () => {
    const fake = await startFakeCentral(makeState({ exportDelayMs: 40 }))
    servers.push(fake.server)
    const { engine, root } = await makeEngine(fake.origin)
    const first = await engine.start({ nodeId: 'bridge1', scopes: ['sessionsContent'], content: { mode: 'all' } })
    await expect(engine.start({ nodeId: 'bridge1', scopes: ['sessionsMeta'] })).rejects.toBeInstanceOf(SyncEngineError)
    await engine.start({ nodeId: 'macmini', scopes: ['sessionsContent'], content: { mode: 'all' } })
    await engine.waitForIdle()
    expect(fake.state.maxActiveExports).toBe(1)
    expect(first.jobId).toBeTruthy()
    // Delete snapshot removes sessions/workspaces/manifest but keeps the root clean.
    await engine.remove('bridge1', 'snapshot')
    await expect(stat(join(root, 'snapshots/machine-1/bridge1/manifest.json'))).rejects.toThrow()
    await engine.remove('macmini', 'all')
    await expect(stat(join(root, 'snapshots/machine-1/macmini'))).rejects.toThrow()
  })
})

describe('RateLimiter', () => {
  it('按令牌桶限速：未满容量时等待；abort 立即拒绝', async () => {
    let now = 0
    const slept: number[] = []
    const limiter = new RateLimiter(1024, () => now, async (ms) => {
      slept.push(ms)
      now += ms
    })
    await limiter.consume(64 * 1024)
    await limiter.consume(2048)
    expect(slept).toEqual([2000])
    const controller = new AbortController()
    controller.abort()
    await expect(limiter.consume(10, controller.signal)).rejects.toThrow(/aborted/)
  })
})
