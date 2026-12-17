/**
 * 同步面板（src/sidebar-fork/SyncPanel.tsx）：分项勾选、进度/取消/重试、
 * 清理快照、配额/根路径、工作区清单与单向镜像（二次确认）、查看器入口。
 *
 * @vitest-environment jsdom
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { SyncPanel } from '../src/sidebar-fork/SyncPanel.tsx'
import { SYNC_API } from '../src/sidebar-fork/sync-api.ts'
import { idleScope, type NodeSyncState, type SyncOverview } from '../src/sidebar-fork/sync-state.ts'
import type { HostNode } from '../src/sidebar-fork/HostRow.tsx'
import { zh } from '../src/locales.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

function t(key: string, params?: Record<string, unknown>): string {
  return zh[key as keyof typeof zh]!.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))
}

type FakeResponse = { ok: boolean; status: number; json(): Promise<unknown> }
const reply = (body: unknown, status = 200): FakeResponse => ({
  ok: status >= 200 && status < 300, status, json: async () => body,
})
type Call = { url: string; init: RequestInit | undefined }
type Handler = (url: string, init: RequestInit | undefined) => FakeResponse | Promise<FakeResponse>

const NODE: HostNode = { nodeId: 'beta', title: 'gpu-server-01', online: true, tunnelUp: true, lastHeartbeatAt: 2 }

const syncState = (overrides: Partial<NodeSyncState> = {}): NodeSyncState => ({
  frontend: idleScope(),
  sessionsMeta: idleScope(),
  sessionsContent: idleScope(),
  workspaces: idleScope(),
  files: idleScope(),
  ...overrides,
})

const overview = (enabled = true, root = '/home/u/.dsh/threadharbor'): SyncOverview => ({
  enabled, snapshotRoot: root, machineId: 'm1', nodes: { beta: syncState() },
})

const WORKSPACES = {
  workspaces: [
    {
      workspaceId: 'w1', title: '项目一', path: '/repo/one', sessionCount: 3,
      files: { state: 'truncated', entries: 2000, bytes: 2048, truncated: true },
    },
    {
      workspaceId: 'w2', title: '项目二', path: '/repo/two', sessionCount: 1,
      files: { state: 'mirrored', entries: 5, bytes: 1024, truncated: false, mirroredAt: 1700000000000 },
    },
  ],
}

async function flush(): Promise<void> {
  await act(async () => {
    for (let tick = 0; tick < 8; tick += 1) await Promise.resolve()
  })
}

type Mounted = {
  container: HTMLElement
  root: Root
  calls: Call[]
  onClose: ReturnType<typeof vi.fn>
  onOpenViewer: ReturnType<typeof vi.fn>
  onRefresh: ReturnType<typeof vi.fn>
}

async function mount(options: {
  handler?: Handler
  sync?: NodeSyncState
  overview?: SyncOverview
} = {}): Promise<Mounted> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const calls: Call[] = []
  const handler = options.handler ?? (() => reply({ workspaces: [] }))
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input)
    calls.push({ url, init })
    return await handler(url, init) as unknown as Response
  }) as unknown as typeof fetch
  const onClose = vi.fn()
  const onOpenViewer = vi.fn()
  const onRefresh = vi.fn()
  await act(async () => {
    root.render(createElement(SyncPanel, {
      t,
      fetchImpl,
      node: NODE,
      nodeTitle: 'gpu-server-01',
      sync: options.sync ?? syncState(),
      overview: 'overview' in options ? options.overview : overview(),
      onClose,
      onOpenViewer,
      onRefresh,
    }))
  })
  await flush()
  return { container, root, calls, onClose, onOpenViewer, onRefresh }
}

async function unmount(root: Root): Promise<void> {
  await act(async () => { root.unmount() })
}

function click(container: HTMLElement, selector: string): void {
  const target = container.querySelector<HTMLElement>(selector)
  if (target === null) throw new Error(`no element matches ${selector}`)
  act(() => { target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
}

function buttonByText(container: HTMLElement, label: string): HTMLElement {
  const button = Array.from(container.querySelectorAll<HTMLElement>('button'))
    .find(candidate => candidate.textContent === label)
  if (button === undefined) throw new Error(`no button "${label}"`)
  return button
}

function clickText(container: HTMLElement, label: string): void {
  act(() => { buttonByText(container, label).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
}

function toggleInput(input: HTMLInputElement): void {
  act(() => { input.click() })
}

const text = (node: Element | null): string => node?.textContent ?? ''

afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('同步面板：禁用与总状态', () => {
  it('未开启同步或 overview 缺席：显示不可用提示，不加载工作区', async () => {
    const first = await mount({ overview: { enabled: false, nodes: {} } })
    expect(text(first.container)).toContain(t('sync.panel.disabled'))
    expect(first.container.querySelectorAll('input')).toHaveLength(0)
    await unmount(first.root)
    document.body.innerHTML = ''

    const second = await mount({ overview: undefined })
    expect(text(second.container)).toContain(t('sync.panel.disabled'))
    await unmount(second.root)
  })

  it('渲染进度、阶段、当前项、百分比、最近同步、配额、错误与根路径', async () => {
    const sync = syncState({
      frontend: { ...idleScope(), state: 'running', percent: 42, done: 4, total: 10, bytes: 1024, totalBytes: 4096 },
      sessionsMeta: { ...idleScope(), state: 'failed', error: 'bad metadata' },
      activeJob: {
        jobId: 'j1', state: 'running', phase: 'fetch-assets', done: 4, total: 10,
        bytes: 1024, totalBytes: 4096, percent: 42, current: 'assets/app.js',
      },
      quota: { usedBytes: 1024, maxBytes: 2048 },
    })
    const { container, root } = await mount({ sync })
    const bar = container.querySelector('[role="progressbar"]')
    expect(bar?.getAttribute('aria-valuenow')).toBe('42')
    expect(text(container)).toContain(t('sync.progress.percent', { percent: 42 }))
    expect(text(container)).toContain(t('sync.progress.items', { done: 4, total: 10 }))
    expect(text(container)).toContain(t('sync.progress.phase', { phase: 'fetch-assets' }))
    expect(text(container)).toContain(t('sync.progress.current', { current: 'assets/app.js' }))
    expect(text(container)).toContain(t('sync.quota', { used: '1.0 KB', max: '2.0 KB' }))
    expect(text(container)).toContain(t('sync.error', { error: 'bad metadata' }))
    expect(text(container)).toContain(t('sync.snapshotRoot', { path: '/home/u/.dsh/threadharbor' }))
    // 运行中：开始按钮禁用，取消按钮出现，重试不出现。
    expect((buttonByText(container, t('sync.action.start')) as HTMLButtonElement).disabled).toBe(true)
    expect(buttonByText(container, t('sync.action.cancel'))).toBeDefined()
    await unmount(root)
  })
})

describe('同步面板：范围勾选与开始同步', () => {
  it('默认全选、会话内容默认工作区范围，开始请求按设计字段', async () => {
    const { container, root, calls, onRefresh } = await mount({
      handler: url => url.startsWith(SYNC_API.workspaces) ? reply({ workspaces: [] }) : reply({ jobId: 'j1', state: 'running' }),
    })
    clickText(container, t('sync.action.start'))
    await flush()
    const post = calls.find(call => call.url === SYNC_API.start)
    expect(post?.init?.method).toBe('POST')
    expect(JSON.parse(String(post?.init?.body))).toEqual({
      nodeId: 'beta',
      scopes: ['frontend', 'sessionsMeta', 'sessionsContent', 'workspaces'],
      content: { mode: 'workspace' },
    })
    expect(onRefresh).toHaveBeenCalled()
    await unmount(root)
  })

  it('取消勾选分项 + 勾选工作区模式：未勾选工作区先提示，勾选后带上 workspaceIds', async () => {
    const { container, root, calls } = await mount({
      handler: url => url.startsWith(SYNC_API.workspaces)
        ? reply({ workspaces: WORKSPACES.workspaces })
        : reply({ jobId: 'j1', state: 'running' }),
      sync: syncState(),
    })
    await flush()
    const checkboxes = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
    // 前四个是分项；取消「会话元数据」。
    toggleInput(checkboxes[1]!)
    // 会话内容范围选「勾选工作区」。
    const radios = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="radio"]'))
    toggleInput(radios[2]!)
    await flush()

    clickText(container, t('sync.action.start'))
    await flush()
    expect(calls.some(call => call.url === SYNC_API.start)).toBe(false)
    expect(text(container)).toContain(t('sync.content.selectedEmpty'))

    const selectBox = container.querySelector<HTMLInputElement>(
      `input[type="checkbox"][aria-label="${t('sync.workspaces.select', { title: '项目一' })}"]`)
    expect(selectBox).not.toBeNull()
    toggleInput(selectBox!)
    await flush()
    clickText(container, t('sync.action.start'))
    await flush()

    const post = calls.find(call => call.url === SYNC_API.start)
    expect(JSON.parse(String(post?.init?.body))).toEqual({
      nodeId: 'beta',
      scopes: ['frontend', 'sessionsContent', 'workspaces'],
      content: { mode: 'selected', workspaceIds: ['w1'] },
    })
    await unmount(root)
  })

  it('启动失败：显示后端 error 文案', async () => {
    const { container, root } = await mount({
      handler: url => url.startsWith(SYNC_API.workspaces)
        ? reply({ workspaces: [] })
        : reply({ error: 'busy' }, 409),
    })
    clickText(container, t('sync.action.start'))
    await flush()
    expect(text(container)).toContain(t('sync.startFailed', { error: 'busy' }))
    await unmount(root)
  })

  it('运行中可取消；失败后可重试；都触发刷新', async () => {
    const running = await mount({
      handler: url => url.startsWith(SYNC_API.workspaces) ? reply({ workspaces: [] }) : reply({ state: 'cancelled' }),
      sync: syncState({ frontend: { ...idleScope(), state: 'running', percent: 10 } }),
    })
    clickText(running.container, t('sync.action.cancel'))
    await flush()
    const cancel = running.calls.find(call => call.url === SYNC_API.cancel)
    expect(JSON.parse(String(cancel?.init?.body))).toEqual({ nodeId: 'beta' })
    expect(running.onRefresh).toHaveBeenCalled()
    await unmount(running.root)
    document.body.innerHTML = ''

    const failed = await mount({
      handler: url => url.startsWith(SYNC_API.workspaces) ? reply({ workspaces: [] }) : reply({ jobId: 'j2', state: 'running' }),
      sync: syncState({ frontend: { ...idleScope(), state: 'failed' } }),
    })
    clickText(failed.container, t('sync.action.retry'))
    await flush()
    const retry = failed.calls.find(call => call.url === SYNC_API.retry)
    expect(JSON.parse(String(retry?.init?.body))).toEqual({ nodeId: 'beta' })
    expect(failed.onRefresh).toHaveBeenCalled()
    await unmount(failed.root)
  })
})

describe('同步面板：清理快照与根路径', () => {
  it('清理快照需二次确认，确认后 DELETE(what=all) 并提示完成', async () => {
    const { container, root, calls, onRefresh } = await mount({
      handler: url => url.startsWith(SYNC_API.workspaces) ? reply({ workspaces: [] }) : reply({ ok: true }),
    })
    clickText(container, t('sync.action.delete'))
    await flush()
    expect(calls.some(call => call.url === SYNC_API.delete)).toBe(false)
    expect(text(container)).toContain(t('sync.action.deleteHint'))
    clickText(container, t('sync.action.deleteConfirm'))
    await flush()
    const post = calls.find(call => call.url === SYNC_API.delete)
    expect(JSON.parse(String(post?.init?.body))).toEqual({ nodeId: 'beta', what: 'all' })
    expect(text(container)).toContain(t('sync.action.deleteDone'))
    expect(onRefresh).toHaveBeenCalled()
    await unmount(root)
  })

  it('复制根路径走剪贴板并切换为已复制', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    const { container, root } = await mount()
    clickText(container, t('sync.action.copyRoot'))
    await flush()
    expect(writeText).toHaveBeenCalledWith('/home/u/.dsh/threadharbor')
    expect(text(container)).toContain(t('sync.action.copied'))
    await unmount(root)
  })
})

describe('同步面板：工作区清单与镜像', () => {
  it('列出工作区（截断标记/已镜像），查看清单打开查看器工作区文件页', async () => {
    const { container, root, onOpenViewer } = await mount({
      handler: url => url.startsWith(SYNC_API.workspaces) ? reply(WORKSPACES) : reply({ ok: true }),
    })
    const w1 = container.querySelector<HTMLElement>('[data-workspace-id="w1"]')!
    expect(text(w1)).toContain('项目一')
    expect(text(w1)).toContain('/repo/one')
    expect(text(w1)).toContain(t('sync.workspaces.sessions', { n: 3 }))
    expect(text(w1)).toContain(t('sync.workspaces.truncated'))
    const w2 = container.querySelector<HTMLElement>('[data-workspace-id="w2"]')!
    expect(text(w2)).toContain('已镜像')

    const viewButtons = Array.from(w1.querySelectorAll<HTMLElement>('button'))
      .filter(button => button.textContent === t('sync.workspaces.viewFiles'))
    act(() => { viewButtons[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    expect(onOpenViewer).toHaveBeenCalledWith({
      nodeId: 'beta', nodeTitle: 'gpu-server-01', tab: 'files', workspaceId: 'w1',
    })
    await unmount(root)
  })

  it('镜像到本机需确认并展示排除/上限提示；已镜像可二次确认移出本机', async () => {
    const { container, root, calls } = await mount({
      handler: url => url.startsWith(SYNC_API.workspaces) ? reply(WORKSPACES) : reply({ ok: true }),
    })
    const w1 = container.querySelector<HTMLElement>('[data-workspace-id="w1"]')!
    const mirrorButton = Array.from(w1.querySelectorAll<HTMLElement>('button'))
      .find(button => button.textContent === t('sync.workspaces.mirror'))!
    act(() => { mirrorButton.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    await flush()
    expect(calls.some(call => call.url === SYNC_API.mirror)).toBe(false)
    expect(text(w1)).toContain(t('sync.workspaces.mirrorHint'))
    const confirm = Array.from(w1.querySelectorAll<HTMLElement>('button'))
      .find(button => button.textContent === t('sync.workspaces.mirrorConfirm'))!
    act(() => { confirm.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    await flush()
    const mirror = calls.find(call => call.url === SYNC_API.mirror)
    expect(JSON.parse(String(mirror?.init?.body))).toEqual({ nodeId: 'beta', workspaceId: 'w1' })

    const w2 = container.querySelector<HTMLElement>('[data-workspace-id="w2"]')!
    const remove = Array.from(w2.querySelectorAll<HTMLElement>('button'))
      .find(button => button.textContent === t('sync.workspaces.mirrorRemove'))!
    act(() => { remove.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    await flush()
    expect(text(w2)).toContain(t('sync.workspaces.mirrorRemoveHint'))
    const removeConfirm = Array.from(w2.querySelectorAll<HTMLElement>('button'))
      .find(button => button.textContent === t('sync.workspaces.mirrorRemoveConfirm'))!
    act(() => { removeConfirm.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    await flush()
    const removeCall = calls.find(call => call.url === SYNC_API.mirrorRemove)
    expect(JSON.parse(String(removeCall?.init?.body))).toEqual({ nodeId: 'beta', workspaceId: 'w2' })
    await unmount(root)
  })
})
