/**
 * 同步纯状态层（src/sidebar-fork/sync-state.ts）与同源客户端（sync-api.ts）：
 * 应答归一、按钮状态映射、P1 适用性/门禁判定、本机页面判定、字节格式化、
 * 查看器事件文本与链接拆分、接口缺席/坏形状降级。
 */
import { describe, expect, it, vi } from 'vitest'
import {
  activeProgress, eventKind, eventText, formatBytes, idleScope, isLocalPage, lastSyncTime,
  needsGate, p1Applicable, parseFilesPayload, parseSessionPayload, parseSessionsPayload,
  parseSyncOverview, parseWorkspacesPayload, splitLinks, syncButtonView,
  type NodeSyncState, type SyncOverview,
} from '../src/sidebar-fork/sync-state.ts'
import { createSyncApi, SYNC_API } from '../src/sidebar-fork/sync-api.ts'
import { zh } from '../src/locales.ts'

const t = (key: string, params?: Record<string, unknown>): string =>
  zh[key as keyof typeof zh]!.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))

function nodeState(overrides: Partial<NodeSyncState> = {}): NodeSyncState {
  return {
    frontend: idleScope(),
    sessionsMeta: idleScope(),
    sessionsContent: idleScope(),
    workspaces: idleScope(),
    files: idleScope(),
    ...overrides,
  }
}

function overview(nodes: Record<string, NodeSyncState>, enabled = true): SyncOverview {
  return { enabled, nodes, snapshotRoot: '/home/u/.dsh/threadharbor', machineId: 'm1' }
}

describe('parseSyncOverview', () => {
  it('归一 overview：各分项状态、activeJob、配额与缺省字段', () => {
    const parsed = parseSyncOverview({
      machineId: 'm1',
      enabled: true,
      snapshotRoot: '/snap',
      quota: { usedBytes: 100, maxBytes: 200 },
      nodes: {
        beta: {
          frontend: { state: 'running', percent: 42, done: 3, total: 9, bytes: 10, totalBytes: 20, startedAt: 5 },
          sessionsMeta: { state: 'ready', updatedAt: 7, error: null },
          sessionsContent: { state: 'partial', updatedAt: 8 },
          workspaces: { state: 'unsupported' },
          files: { state: 'idle' },
          activeJob: {
            jobId: 'j1', nodeId: 'beta', scopes: ['sessionsMeta', 'sessionsContent'],
            state: 'running', phase: 'fetch', done: 1, total: 4, bytes: 5, totalBytes: 10,
            percent: 25, current: 'session-a', startedAt: 3, updatedAt: 4,
          },
          updatedAt: 9,
        },
      },
    })
    expect(parsed).toBeDefined()
    expect(parsed?.enabled).toBe(true)
    expect(parsed?.snapshotRoot).toBe('/snap')
    expect(parsed?.quota).toEqual({ usedBytes: 100, maxBytes: 200 })
    const beta = parsed?.nodes['beta']
    expect(beta?.frontend.state).toBe('running')
    expect(beta?.frontend.percent).toBe(42)
    expect(beta?.frontend.startedAt).toBe(5)
    expect(beta?.sessionsMeta.state).toBe('ready')
    expect(beta?.sessionsMeta.error).toBeUndefined()
    expect(beta?.sessionsContent.state).toBe('partial')
    expect(beta?.workspaces.state).toBe('unsupported')
    expect(beta?.activeJob).toMatchObject({ jobId: 'j1', state: 'running', phase: 'fetch', percent: 25, current: 'session-a' })
    expect(beta?.activeJob?.scopes).toEqual(['sessionsMeta', 'sessionsContent'])
    expect(parsed?.nodes['beta']?.updatedAt).toBe(9)
  })

  it('坏形状/缺 nodes 返回 undefined；未知状态按 idle，百分比夹到 0–100', () => {
    expect(parseSyncOverview(null)).toBeUndefined()
    expect(parseSyncOverview({ enabled: true })).toBeUndefined()
    expect(parseSyncOverview({ enabled: true, nodes: [] })).toBeUndefined()
    const parsed = parseSyncOverview({
      nodes: {
        x: {
          frontend: { state: 'weird', percent: 180, done: -1 },
          activeJob: { scopes: ['bogus', 'frontend'], state: 'running' },
        },
        y: 'not-an-object',
      },
    })
    expect(parsed?.enabled).toBe(false)
    expect(parsed?.nodes['x']?.frontend.state).toBe('idle')
    expect(parsed?.nodes['x']?.frontend.percent).toBe(100)
    expect(parsed?.nodes['x']?.frontend.done).toBe(0)
    expect(parsed?.nodes['x']?.activeJob?.scopes).toEqual(['frontend'])
    expect(parsed?.nodes['y']?.frontend.state).toBe('idle')
  })
})

describe('按钮状态机与门禁判定', () => {
  it('不适用：非 port 模式、overview 未开、节点离线/隧道未通、frontend unsupported', () => {
    const state = nodeState()
    expect(p1Applicable('path', true, true, overview({ beta: state }), state)).toBe(false)
    expect(p1Applicable('port', true, true, undefined, state)).toBe(false)
    expect(p1Applicable('port', true, true, overview({ beta: state }, false), state)).toBe(false)
    expect(p1Applicable('port', false, true, overview({ beta: state }), state)).toBe(false)
    expect(p1Applicable('port', true, false, overview({ beta: state }), state)).toBe(false)
    const unsupported = nodeState({ frontend: { ...idleScope(), state: 'unsupported' } })
    expect(p1Applicable('port', true, true, overview({ beta: unsupported }), unsupported)).toBe(false)
    expect(p1Applicable('port', true, true, overview({ beta: state }), state)).toBe(true)
    expect(syncButtonView(false, state)).toMatchObject({ kind: 'unsupported', labelKey: 'sync.state.unsupported' })
  })

  it('未同步/预热中%/同步中%/已同步/部分/失败 映射', () => {
    expect(syncButtonView(true, undefined)).toMatchObject({ kind: 'idle', labelKey: 'sync.state.idle' })
    expect(syncButtonView(true, nodeState())).toMatchObject({ kind: 'idle', labelKey: 'sync.state.idle' })

    const warming = nodeState({ frontend: { ...idleScope(), state: 'running', percent: 42 } })
    expect(syncButtonView(true, warming)).toMatchObject({ kind: 'warming', labelKey: 'sync.state.warming', percent: 42 })

    const syncing = nodeState({ activeJob: { state: 'running', percent: 30 } })
    expect(syncButtonView(true, syncing)).toMatchObject({ kind: 'syncing', labelKey: 'sync.state.syncing', percent: 30 })

    // 后台分项 running 也反映在按钮上，frontend ready 时优先显示后台进度。
    const bgRunning = nodeState({
      frontend: { ...idleScope(), state: 'ready', finishedAt: 100 },
      sessionsContent: { ...idleScope(), state: 'running', percent: 15 },
    })
    expect(syncButtonView(true, bgRunning)).toMatchObject({ kind: 'syncing', percent: 15 })

    const synced = nodeState({
      frontend: { ...idleScope(), state: 'ready' },
      sessionsMeta: { ...idleScope(), state: 'ready', updatedAt: 123 },
    })
    expect(syncButtonView(true, synced)).toMatchObject({ kind: 'synced', labelKey: 'sync.state.synced', time: 123 })
    expect(lastSyncTime(synced)).toBe(123)

    const partial = nodeState({ frontend: { ...idleScope(), state: 'partial' } })
    expect(syncButtonView(true, partial)).toMatchObject({ kind: 'partial', labelKey: 'sync.state.partial' })

    const failed = nodeState({ frontend: { ...idleScope(), state: 'failed' } })
    expect(syncButtonView(true, failed)).toMatchObject({ kind: 'failed', labelKey: 'sync.state.failed' })
  })

  it('点行门禁：idle/running/failed/cancelled 要门禁，ready/partial/unsupported 直接打开', () => {
    expect(needsGate(false, idleScope())).toBe(false)
    expect(needsGate(true, undefined)).toBe(true)
    expect(needsGate(true, { ...idleScope(), state: 'idle' })).toBe(true)
    expect(needsGate(true, { ...idleScope(), state: 'queued' })).toBe(true)
    expect(needsGate(true, { ...idleScope(), state: 'running', percent: 10 })).toBe(true)
    expect(needsGate(true, { ...idleScope(), state: 'failed' })).toBe(true)
    expect(needsGate(true, { ...idleScope(), state: 'cancelled' })).toBe(true)
    expect(needsGate(true, { ...idleScope(), state: 'ready' })).toBe(false)
    expect(needsGate(true, { ...idleScope(), state: 'partial' })).toBe(false)
    expect(needsGate(true, { ...idleScope(), state: 'unsupported' })).toBe(false)
  })

  it('activeProgress 优先当前任务，其次运行中的分项', () => {
    const running = nodeState({
      frontend: { ...idleScope(), state: 'ready' },
      workspaces: { ...idleScope(), state: 'running', percent: 60, done: 6, total: 10 },
    })
    const progress = activeProgress(running)
    expect(progress?.percent).toBe(60)
    expect(progress?.done).toBe(6)

    const withJob = nodeState({
      activeJob: { state: 'running', percent: 20, phase: 'fetch', current: 'x' },
    })
    expect(activeProgress(withJob)?.percent).toBe(20)
    expect(activeProgress(withJob)?.message).toBe('fetch')
    expect(activeProgress(nodeState())).toBeUndefined()
  })
})

describe('快照列表/文件/会话应答归一', () => {
  it('workspaces：扁平与嵌套 files/mirror 字段都接受，缺 id 的行丢弃', () => {
    const parsed = parseWorkspacesPayload({
      workspaces: [
        {
          workspaceId: 'w1', title: '项目一', path: '/repo/a', sessionCount: 3,
          files: { state: 'truncated', entries: 2000, bytes: 1234, truncated: true, mirroredAt: 99 },
        },
        { id: 'w2', path: '/repo/b', sessionIds: ['s1', 's2'], state: 'mirrored', mirroredAt: 55, bytes: 10 },
        { title: 'no-id' },
      ],
    })
    expect(parsed).toHaveLength(2)
    expect(parsed?.[0]).toMatchObject({
      workspaceId: 'w1', title: '项目一', path: '/repo/a', sessionCount: 3,
      filesState: 'truncated', entries: 2000, bytes: 1234, truncated: true, mirroredAt: 99,
    })
    expect(parsed?.[1]).toMatchObject({
      workspaceId: 'w2', title: 'b', sessionCount: 2, filesState: 'mirrored', mirroredAt: 55, bytes: 10,
    })
    expect(parseWorkspacesPayload({})).toBeUndefined()
    expect(parseWorkspacesPayload(null)).toBeUndefined()
  })

  it('files/sessions/session：分页字段与缺省值', () => {
    const files = parseFilesPayload({
      files: [
        { relPath: 'src/a.ts', kind: 'file', size: 10, mtime: 1 },
        { path: 'src', kind: 'dir' },
        { kind: 'file' },
      ],
      truncated: true,
      total: 500,
    })
    expect(files?.files).toEqual([
      { relPath: 'src/a.ts', kind: 'file', size: 10, mtime: 1 },
      { relPath: 'src', kind: 'dir' },
    ])
    expect(files?.truncated).toBe(true)
    expect(files?.total).toBe(500)
    expect(parseFilesPayload({ files: 'nope' })).toBeUndefined()

    const sessions = parseSessionsPayload({
      sessions: [
        { sessionId: 's1', title: '标题', updatedAt: 10, state: 'ready', archived: true, workspaceId: 'w1' },
        { id: 's2' },
        { title: 'no-id' },
      ],
      total: 7,
    })
    expect(sessions?.sessions).toHaveLength(2)
    expect(sessions?.sessions[0]).toMatchObject({ sessionId: 's1', title: '标题', archived: true, workspaceId: 'w1' })
    expect(sessions?.sessions[1]).toMatchObject({ sessionId: 's2', title: 's2', archived: false })
    expect(sessions?.total).toBe(7)
    expect(parseSessionsPayload({})).toBeUndefined()

    const detail = parseSessionPayload({ meta: { title: 't' }, events: [{ type: 'user', text: 'hi' }], nextOffset: 50, total: 120 })
    expect(detail).toEqual({ meta: { title: 't' }, events: [{ type: 'user', text: 'hi' }], nextOffset: 50, total: 120 })
    expect(parseSessionPayload('bad')).toBeUndefined()
    expect(parseSessionPayload({})).toEqual({ meta: {}, events: [] })
  })
})

describe('本机页面判定与格式化', () => {
  it('回环地址且不在 /h/ 路径、不在 iframe 里才算本机页面', () => {
    expect(isLocalPage({ hostname: 'localhost', pathname: '/' }, false)).toBe(true)
    expect(isLocalPage({ hostname: '127.0.0.1', pathname: '/chat' }, false)).toBe(true)
    expect(isLocalPage({ hostname: '[::1]', pathname: '/' }, false)).toBe(true)
    expect(isLocalPage({ hostname: 'localhost', pathname: '/h/beta/' }, false)).toBe(false)
    expect(isLocalPage({ hostname: 'center.example', pathname: '/' }, false)).toBe(false)
    expect(isLocalPage({ hostname: 'localhost', pathname: '/' }, true)).toBe(false)
  })

  it('字节格式化走词典文案', () => {
    expect(formatBytes(0, t)).toBe('0 B')
    expect(formatBytes(512, t)).toBe('512 B')
    expect(formatBytes(2048, t)).toBe('2.0 KB')
    expect(formatBytes(3 * 1024 * 1024, t)).toBe('3.0 MB')
    expect(formatBytes(2 * 1024 * 1024 * 1024, t)).toBe('2.00 GB')
  })

  it('事件文本与链接拆分：只认 http(s)，其它协议原样当文本', () => {
    expect(eventKind({ type: 'user' })).toBe('user')
    expect(eventKind({ role: 'assistant' })).toBe('assistant')
    expect(eventKind({ kind: 'tool_call' })).toBe('tool')
    expect(eventKind({ type: 'tool_result' })).toBe('toolResult')
    expect(eventKind({ role: 'system' })).toBe('system')
    expect(eventKind(42)).toBe('other')
    expect(eventText('plain')).toBe('plain')
    expect(eventText({ type: 'assistant', data: { text: 'nested' } })).toBe('nested')
    expect(eventText({ type: 'user', content: [{ text: 'deep' }] })).toBe('deep')

    const parts = splitLinks('看 https://example.com/a?b=1 和 javascript:alert(1)')
    expect(parts).toEqual([
      { kind: 'text', value: '看 ' },
      { kind: 'link', value: 'https://example.com/a?b=1' },
      { kind: 'text', value: ' 和 javascript:alert(1)' },
    ])
  })
})

describe('sync-api 同源客户端', () => {
  function fakeFetch(handler: (url: string, init?: RequestInit) => Promise<unknown> | unknown): typeof fetch {
    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const value = await handler(String(input), init)
      if (value instanceof Error) throw value
      return value
    }) as unknown as typeof fetch
  }

  it('overview 请求同源接口并解析；404/坏 JSON 返回 undefined', async () => {
    const calls: string[] = []
    const api = createSyncApi(fakeFetch(url => {
      calls.push(url)
      return { ok: true, status: 200, json: async () => ({ enabled: true, nodes: {} }) }
    }))
    const result = await api.overview()
    expect(calls).toEqual([SYNC_API.overview])
    expect(result).toEqual({ enabled: true, nodes: {} })

    const missing = createSyncApi(fakeFetch(() => ({ ok: false, status: 404, json: async () => ({}) })))
    expect(await missing.overview()).toBeUndefined()
    const broken = createSyncApi(fakeFetch(() => ({ ok: true, status: 200, json: async () => { throw new Error('bad json') } })))
    expect(await broken.overview()).toBeUndefined()
  })

  it('start/cancel/retry/delete/mirror 发 POST JSON；非 2xx 带上 error 字段', async () => {
    const requests: Array<{ url: string; method?: string; body?: unknown }> = []
    const okFetch = fakeFetch((url, init) => {
      requests.push({ url, method: init?.method, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) })
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    })
    const api = createSyncApi(okFetch)
    expect(await api.start('beta', ['frontend', 'sessionsContent'], { mode: 'selected', workspaceIds: ['w1'] }, true)).toEqual({ ok: true })
    expect(await api.cancel('beta')).toEqual({ ok: true })
    expect(await api.retry('beta')).toEqual({ ok: true })
    expect(await api.deleteSnapshot('beta', 'all')).toEqual({ ok: true })
    expect(await api.mirror('beta', 'w1')).toEqual({ ok: true })
    expect(await api.mirrorRemove('beta', 'w1')).toEqual({ ok: true })
    expect(requests).toEqual([
      { url: SYNC_API.start, method: 'POST', body: { nodeId: 'beta', scopes: ['frontend', 'sessionsContent'], content: { mode: 'selected', workspaceIds: ['w1'] }, force: true } },
      { url: SYNC_API.cancel, method: 'POST', body: { nodeId: 'beta' } },
      { url: SYNC_API.retry, method: 'POST', body: { nodeId: 'beta' } },
      { url: SYNC_API.delete, method: 'POST', body: { nodeId: 'beta', what: 'all' } },
      { url: SYNC_API.mirror, method: 'POST', body: { nodeId: 'beta', workspaceId: 'w1' } },
      { url: SYNC_API.mirrorRemove, method: 'POST', body: { nodeId: 'beta', workspaceId: 'w1' } },
    ])

    const failing = createSyncApi(fakeFetch(() => ({ ok: false, status: 409, json: async () => ({ error: 'busy' }) })))
    expect(await failing.start('beta', ['frontend'])).toEqual({ ok: false, error: 'busy' })
    expect(await failing.cancel('beta')).toEqual({ ok: false, error: 'busy' })
  })

  it('GET 列表带查询参数并归一；接口失败返回 undefined', async () => {
    const urls: string[] = []
    const api = createSyncApi(fakeFetch((url) => {
      urls.push(url)
      if (url.startsWith(SYNC_API.workspaces)) return { ok: true, status: 200, json: async () => ({ workspaces: [{ workspaceId: 'w1', path: '/a' }] }) }
      if (url.startsWith(SYNC_API.files)) return { ok: true, status: 200, json: async () => ({ files: [{ relPath: 'a.ts', kind: 'file' }], total: 1 }) }
      if (url.startsWith(SYNC_API.sessions)) return { ok: true, status: 200, json: async () => ({ sessions: [{ sessionId: 's1' }], total: 1 }) }
      return { ok: true, status: 200, json: async () => ({ meta: {}, events: [], nextOffset: 50 }) }
    }))
    expect(await api.workspaces('beta')).toHaveLength(1)
    expect((await api.files('beta', 'w1', 0, 200))?.files).toHaveLength(1)
    expect((await api.sessions('beta', 50, 50))?.sessions).toHaveLength(1)
    expect((await api.session('beta', 's1', 10, 50))?.nextOffset).toBe(50)
    expect(urls[0]).toContain(`${SYNC_API.workspaces}?nodeId=beta`)
    expect(urls[1]).toContain(`${SYNC_API.files}?nodeId=beta&workspaceId=w1&offset=0&limit=200`)
    expect(urls[2]).toContain(`${SYNC_API.sessions}?nodeId=beta&offset=50&limit=50`)
    expect(urls[3]).toContain(`${SYNC_API.session}?nodeId=beta&sessionId=s1&offset=10&limit=50`)
  })
})
