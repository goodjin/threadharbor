/**
 * 只读快照查看器（src/sidebar-fork/SnapshotViewer.tsx）：会话列表分组与分页、
 * 只读转写与工具调用折叠、事件分页、工作区文件清单、空态/错误态，以及
 * XSS/危险链接防护（全部 React 文本渲染，不注入 HTML）。
 *
 * @vitest-environment jsdom
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { SnapshotViewer } from '../src/sidebar-fork/SnapshotViewer.tsx'
import type { ViewerRequest } from '../src/sidebar-fork/SnapshotViewer.tsx'
import { SYNC_API } from '../src/sidebar-fork/sync-api.ts'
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
type Handler = (url: string, params: URLSearchParams, init: RequestInit | undefined) => FakeResponse | Promise<FakeResponse>

const XSS_TEXT = '<script>alert(1)</script><img src=x onerror="alert(2)"> https://ok.example/a javascript:alert(3)'

function defaultHandler(overrides: Handler = () => reply({})): Handler {
  return (url, params, init) => {
    const urlObj = new URL(url, 'http://localhost')
    if (url.startsWith(SYNC_API.sessions)) {
      const offset = Number(urlObj.searchParams.get('offset') ?? 0)
      if (offset === 0) {
        return reply({
          sessions: [
            { sessionId: 's1', title: '会话一', updatedAt: 1700000000000, state: 'ready', workspaceId: 'w1' },
            { sessionId: 's2', title: '未归会话', archived: true },
          ],
          total: 3,
        })
      }
      return reply({ sessions: [{ sessionId: 's3', title: '会话三', workspaceId: 'w1' }], total: 3 })
    }
    if (url.startsWith(SYNC_API.workspaces)) {
      return reply({ workspaces: [{ workspaceId: 'w1', title: '项目一', path: '/repo/one' }] })
    }
    if (url.startsWith(SYNC_API.session)) {
      const offset = Number(urlObj.searchParams.get('offset') ?? 0)
      if (offset === 0) {
        return reply({
          meta: { title: '会话一', state: 'ready' },
          events: [
            { type: 'user', text: '你好' },
            { type: 'assistant', content: [{ text: '回复正文' }] },
            { type: 'tool_call', text: 'run shell' },
            { type: 'tool_result', data: { text: 'exit 0' } },
            { type: 'user', text: XSS_TEXT },
          ],
          nextOffset: 3,
          total: 5,
        })
      }
      return reply({ meta: {}, events: [{ type: 'assistant', text: '第二页' }], total: 5 })
    }
    if (url.startsWith(SYNC_API.files)) {
      const offset = Number(urlObj.searchParams.get('offset') ?? 0)
      if (offset === 0) {
        return reply({
          files: [
            { relPath: 'src/a.ts', kind: 'file', size: 2048 },
            { relPath: 'src', kind: 'dir' },
          ],
          truncated: true,
          total: 3,
        })
      }
      return reply({ files: [{ relPath: 'README.md', kind: 'file', size: 10 }], truncated: true, total: 3 })
    }
    return overrides(url, params, init)
  }
}

type Mounted = { container: HTMLElement; root: Root; calls: Call[]; onClose: ReturnType<typeof vi.fn> }

async function mount(options: {
  handler?: Handler
  request?: ViewerRequest
} = {}): Promise<Mounted> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const calls: Call[] = []
  const handler = options.handler ?? defaultHandler()
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input)
    calls.push({ url, init })
    return await handler(url, new URL(url, 'http://localhost').searchParams, init) as unknown as Response
  }) as unknown as typeof fetch
  const onClose = vi.fn()
  await act(async () => {
    root.render(createElement(SnapshotViewer, {
      t,
      fetchImpl,
      request: options.request ?? { nodeId: 'beta', nodeTitle: 'gpu-server-01' },
      onClose,
    }))
  })
  await flush()
  return { container, root, calls, onClose }
}

async function flush(): Promise<void> {
  await act(async () => {
    for (let tick = 0; tick < 8; tick += 1) await Promise.resolve()
  })
}

async function unmount(root: Root): Promise<void> {
  await act(async () => { root.unmount() })
}

function click(selector: string, root: ParentNode = document): void {
  const target = root.querySelector<HTMLElement>(selector)
  if (target === null) throw new Error(`no element matches ${selector}`)
  act(() => { target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
}

function buttonByText(label: string, root: ParentNode = document): HTMLElement {
  const button = Array.from(root.querySelectorAll<HTMLElement>('button'))
    .find(candidate => candidate.textContent === label)
  if (button === undefined) throw new Error(`no button "${label}"`)
  return button
}

function clickText(label: string, root: ParentNode = document): void {
  act(() => { buttonByText(label, root).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
}

/** 同一标签的多个按钮里点最后一个（会话列表与事件流都有「加载更多」时用）。 */
function clickLastText(label: string, root: ParentNode = document): void {
  const buttons = Array.from(root.querySelectorAll<HTMLElement>('button'))
    .filter(candidate => candidate.textContent === label)
  const button = buttons.at(-1)
  if (button === undefined) throw new Error(`no button "${label}"`)
  act(() => { button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
}

const viewer = (): HTMLElement => document.querySelector<HTMLElement>('[data-sync-viewer]')!
const text = (node: Element | null): string => node?.textContent ?? ''

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('只读快照查看器：框架与空态', () => {
  it('显示只读与敏感数据提示、关闭按钮；没有输入/编辑控件；空会话态', async () => {
    const handler: Handler = (url) => {
      if (url.startsWith(SYNC_API.sessions)) return reply({ sessions: [], total: 0 })
      if (url.startsWith(SYNC_API.workspaces)) return reply({ workspaces: [] })
      return reply({})
    }
    const { root, calls, onClose } = await mount({ handler })
    expect(text(viewer())).toContain(t('sync.viewer.readonly'))
    expect(text(viewer())).toContain(t('sync.viewer.sensitive'))
    expect(text(viewer())).toContain(t('sync.viewer.emptySessions'))
    expect(viewer().querySelectorAll('textarea, input, [contenteditable]')).toHaveLength(0)
    expect(calls.some(call => call.url.startsWith(SYNC_API.sessions))).toBe(true)

    act(() => { buttonByText(t('sync.viewer.close'), viewer()).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    expect(onClose).toHaveBeenCalled()
    await unmount(root)
  })

  it('查看器模态的 XSS 防护：事件文本只作为文本节点，链接仅放行 http(s) 并带 noopener', async () => {
    const { root } = await mount()
    click('[data-session-id="s1"]')
    await flush()

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.querySelectorAll('script')).toHaveLength(0)
    expect(dialog.querySelectorAll('img')).toHaveLength(0)
    expect(dialog.querySelectorAll('[onerror]')).toHaveLength(0)
    expect(text(dialog)).toContain('<script>alert(1)</script>')
    expect(text(dialog)).toContain('<img src=x onerror="alert(2)">')

    const links = Array.from(dialog.querySelectorAll<HTMLAnchorElement>('a'))
    expect(links).toHaveLength(1)
    expect(links[0]?.getAttribute('href')).toBe('https://ok.example/a')
    expect(links[0]?.getAttribute('target')).toBe('_blank')
    expect(links[0]?.getAttribute('rel')).toBe('noopener noreferrer')
    expect(links.some(link => link.getAttribute('href')?.startsWith('javascript:'))).toBe(false)

    // 工具调用与工具结果折叠在 details 里。
    const details = Array.from(dialog.querySelectorAll('details'))
    expect(details).toHaveLength(2)
    expect(text(details[0] ?? null)).toContain(t('sync.viewer.event.tool'))
    expect(text(details[1] ?? null)).toContain(t('sync.viewer.event.toolResult'))
    expect(text(details[1] ?? null)).toContain('exit 0')
    await unmount(root)
  })
})

describe('只读快照查看器：会话列表与转写分页', () => {
  it('按工作区分组 + 未归组；分页加载更多会话', async () => {
    const { root, calls } = await mount()
    const dialog = viewer()
    expect(text(dialog)).toContain('项目一')
    expect(text(dialog)).toContain('会话一')
    expect(text(dialog)).toContain(t('sync.viewer.ungrouped'))
    expect(text(dialog)).toContain('未归会话')
    expect(text(dialog)).toContain(t('sync.viewer.archived'))
    expect(text(dialog)).toContain(t('sync.viewer.updatedAt', { time: new Date(1700000000000).toLocaleString() }))

    clickText(t('sync.viewer.loadMore'), dialog)
    await flush()
    expect(text(dialog)).toContain('会话三')
    const sessionCalls = calls.filter(call => call.url.startsWith(SYNC_API.sessions))
    expect(sessionCalls.some(call => call.url.includes('offset=2'))).toBe(true)
    await unmount(root)
  })

  it('选会话显示只读 meta/事件；事件分页追加；空事件态', async () => {
    const { root, calls } = await mount()
    click('[data-session-id="s1"]')
    await flush()
    const dialog = viewer()
    expect(text(dialog)).toContain(t('sync.viewer.meta.title', { title: '会话一' }))
    expect(text(dialog)).toContain(t('sync.viewer.meta.sessionId', { id: 's1' }))
    expect(text(dialog)).toContain(t('sync.viewer.meta.state', { state: t('sync.state.synced') }))
    expect(dialog.querySelectorAll('[data-event-kind="user"]').length).toBe(2)
    expect(dialog.querySelectorAll('[data-event-kind="assistant"]').length).toBe(1)
    expect(text(dialog)).toContain('回复正文')

    const sessionCall = calls.find(call => call.url.includes('sessionId=s1'))
    expect(sessionCall?.url).toContain('sessionId=s1&offset=0&limit=50')

    clickLastText(t('sync.viewer.loadMore'), dialog)
    await flush()
    expect(text(dialog)).toContain('第二页')
    expect(calls.some(call => call.url.includes('sessionId=s1&offset=3&limit=50'))).toBe(true)
    await unmount(root)
  })

  it('会话没有事件时显示空事件提示', async () => {
    const handler: Handler = (url) => {
      if (url.startsWith(SYNC_API.sessions)) return reply({ sessions: [{ sessionId: 's0', title: '空会话' }], total: 1 })
      if (url.startsWith(SYNC_API.workspaces)) return reply({ workspaces: [] })
      if (url.startsWith(SYNC_API.session)) return reply({ meta: {}, events: [], nextOffset: 0, total: 0 })
      return reply({})
    }
    const { root } = await mount({ handler })
    click('[data-session-id="s0"]')
    await flush()
    expect(text(viewer())).toContain(t('sync.viewer.emptyEvents'))
    await unmount(root)
  })

  it('列表/会话/文件读取失败都给出可读错误', async () => {
    const failAll: Handler = (url) => {
      if (url.startsWith(SYNC_API.sessions)) return reply({}, 500)
      if (url.startsWith(SYNC_API.workspaces)) return reply({}, 500)
      if (url.startsWith(SYNC_API.files)) return reply({}, 500)
      return reply({}, 500)
    }
    const first = await mount({ handler: failAll })
    expect(text(viewer())).toContain(t('sync.viewer.sessionsFailed'))
    await unmount(first.root)
    document.body.innerHTML = ''

    const failDetail: Handler = (url) => {
      if (url.startsWith(SYNC_API.sessions)) return reply({ sessions: [{ sessionId: 's1', title: '会话一' }], total: 1 })
      if (url.startsWith(SYNC_API.workspaces)) return reply({ workspaces: [] })
      return reply({}, 500)
    }
    const second = await mount({ handler: failDetail })
    click('[data-session-id="s1"]')
    await flush()
    expect(text(viewer())).toContain(t('sync.viewer.sessionFailed'))
    await unmount(second.root)
    document.body.innerHTML = ''

    const failFiles: Handler = (url) => {
      if (url.startsWith(SYNC_API.sessions)) return reply({ sessions: [], total: 0 })
      if (url.startsWith(SYNC_API.workspaces)) return reply({ workspaces: [{ workspaceId: 'w1', title: '项目一' }] })
      return reply({}, 500)
    }
    const third = await mount({ handler: failFiles, request: { nodeId: 'beta', nodeTitle: 'gpu-server-01', tab: 'files', workspaceId: 'w1' } })
    expect(text(viewer())).toContain(t('sync.viewer.filesFailed'))
    await unmount(third.root)
  })
})

describe('只读快照查看器：工作区文件清单', () => {
  it('文件页按工作区列出清单、截断提示、分页加载更多', async () => {
    const { root, calls } = await mount({
      request: { nodeId: 'beta', nodeTitle: 'gpu-server-01', tab: 'files', workspaceId: 'w1' },
    })
    const dialog = viewer()
    expect(text(dialog)).toContain('项目一')
    expect(text(dialog)).toContain('src/a.ts')
    expect(text(dialog)).toContain('src')
    expect(text(dialog)).toContain(t('sync.viewer.filesTotal', { total: 3 }))
    expect(text(dialog)).toContain(t('sync.viewer.filesTruncated', { total: 3 }))
    expect(text(dialog)).toContain('2.0 KB')

    clickText(t('sync.viewer.loadMore'), dialog)
    await flush()
    expect(text(dialog)).toContain('README.md')
    expect(calls.some(call => call.url.includes(`${SYNC_API.files}?nodeId=beta&workspaceId=w1&offset=2&limit=200`))).toBe(true)
    await unmount(root)
  })

  it('无工作区时显示选择提示与空清单态', async () => {
    const handler: Handler = (url) => {
      if (url.startsWith(SYNC_API.sessions)) return reply({ sessions: [], total: 0 })
      if (url.startsWith(SYNC_API.workspaces)) return reply({ workspaces: [] })
      return reply({})
    }
    const { root } = await mount({ handler, request: { nodeId: 'beta', nodeTitle: 'gpu-server-01', tab: 'files' } })
    expect(text(viewer())).toContain(t('sync.viewer.noWorkspaces'))
    expect(text(viewer())).toContain(t('sync.viewer.selectWorkspace'))
    await unmount(root)
  })

  it('工作区清单为空时显示空文件态', async () => {
    const handler: Handler = (url) => {
      if (url.startsWith(SYNC_API.sessions)) return reply({ sessions: [], total: 0 })
      if (url.startsWith(SYNC_API.workspaces)) return reply({ workspaces: [{ workspaceId: 'w1', title: '项目一' }] })
      if (url.startsWith(SYNC_API.files)) return reply({ files: [], truncated: false, total: 0 })
      return reply({})
    }
    const { root } = await mount({ handler, request: { nodeId: 'beta', nodeTitle: 'gpu-server-01', tab: 'files', workspaceId: 'w1' } })
    expect(text(viewer())).toContain(t('sync.viewer.emptyFiles'))
    await unmount(root)
  })
})
