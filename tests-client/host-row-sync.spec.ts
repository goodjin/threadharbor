/**
 * 主机行同步 UI：本机页面才显示同步按钮、按钮状态机、点行门禁与「仍要打开」
 * 兜底、开始预热后 ready 自动打开、后台分项不阻断、旧中心缺接口降级不影响
 * 现有切换、同步按钮点击不触发切换并展开面板。
 *
 * @vitest-environment jsdom
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { CENTRAL_NODES_PATH, CENTRAL_SWITCH_PATH, CENTRAL_TITLE_PATH, HostRow } from '../src/sidebar-fork/HostRow.tsx'
import type { HostRowProps } from '../src/sidebar-fork/HostRow.tsx'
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
type Handler = (url: string, init: RequestInit | undefined) => FakeResponse | Promise<FakeResponse>

const NODES_BODY = {
  pageNodeId: 'alpha',
  webMode: 'port',
  centralBaseUrl: 'https://center.example',
  nodes: [
    { nodeId: 'alpha', title: '本机', online: true, tunnelUp: true, lastHeartbeatAt: 1, webPort: 8443 },
    { nodeId: 'beta', title: 'gpu-server-01', online: true, tunnelUp: true, lastHeartbeatAt: 2, webPort: 8443 },
  ],
}

const idleScope = { state: 'idle', percent: 0, done: 0, total: 0, bytes: 0, totalBytes: 0 }
const nodeSync = (overrides: Record<string, unknown> = {}) => ({
  frontend: idleScope,
  sessionsMeta: idleScope,
  sessionsContent: idleScope,
  workspaces: idleScope,
  files: idleScope,
  ...overrides,
})

function overviewBody(overrides: Record<string, unknown> = {}) {
  return {
    machineId: 'm1',
    enabled: true,
    snapshotRoot: '/home/u/.dsh/threadharbor',
    nodes: {
      alpha: nodeSync(),
      beta: nodeSync(overrides),
    },
  }
}

type Mounted = { container: HTMLElement; root: Root; calls: Call[] }

async function flush(): Promise<void> {
  await act(async () => {
    for (let tick = 0; tick < 8; tick += 1) await Promise.resolve()
  })
}

async function tick(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms)
    for (let round = 0; round < 8; round += 1) await Promise.resolve()
  })
}

async function mount(options: {
  handler: Handler
  localPage?: boolean
}): Promise<Mounted> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const calls: Call[] = []
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input)
    calls.push({ url, init })
    return await options.handler(url, init) as unknown as Response
  }) as unknown as typeof fetch
  const props: HostRowProps = {
    t,
    wide: true,
    fetchImpl,
    localPage: options.localPage ?? true,
  }
  await act(async () => { root.render(createElement(HostRow, props)) })
  await flush()
  return { container, root, calls }
}

async function unmount(root: Root): Promise<void> {
  await act(async () => { root.unmount() })
}

function click(container: HTMLElement, selector: string): void {
  const target = container.querySelector<HTMLElement>(selector)
  if (target === null) throw new Error(`no element matches ${selector}`)
  act(() => {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}

const text = (node: Element | null): string => node?.textContent ?? ''
const rowButton = (container: HTMLElement, nodeId: string): HTMLElement =>
  container.querySelector<HTMLElement>(`[data-host-row="${nodeId}"]`)!
const syncButton = (container: HTMLElement, nodeId: string): HTMLElement =>
  container.querySelector<HTMLElement>(`[data-sync-button="${nodeId}"]`)!
const gate = (container: HTMLElement): HTMLElement | null =>
  container.querySelector<HTMLElement>('[data-sync-gate]')
function gateButton(container: HTMLElement, label: string): HTMLElement {
  const button = Array.from(gate(container)?.querySelectorAll<HTMLElement>('button') ?? [])
    .find(candidate => candidate.textContent === label)
  if (button === undefined) throw new Error(`no gate button "${label}"`)
  return button
}

async function expand(container: HTMLElement): Promise<void> {
  click(container, `[aria-label="${t('hostRow.label')}"]`)
  await flush()
}

function baseHandler(options: {
  overview?: () => unknown
  start?: () => FakeResponse
  switchStatus?: number
} = {}): Handler {
  let grant = 0
  return (url, init) => {
    if (url === CENTRAL_NODES_PATH) return reply(NODES_BODY)
    if (url === SYNC_API.overview) return reply(options.overview?.() ?? overviewBody())
    if (url === SYNC_API.start) return options.start?.() ?? reply({ jobId: 'j1', state: 'running' })
    if (url === SYNC_API.cancel || url === SYNC_API.retry || url === SYNC_API.delete) return reply({ ok: true })
    if (url.startsWith(SYNC_API.workspaces)) return reply({ workspaces: [] })
    if (url === CENTRAL_SWITCH_PATH) {
      if (options.switchStatus !== undefined) return reply({ error: 'bad' }, options.switchStatus)
      const { nodeId } = JSON.parse(String(init?.body)) as { nodeId: string }
      return reply({ url: `https://center.example:8443/?switch=${nodeId}-${++grant}` })
    }
    throw new Error(`unexpected url ${url}`)
  }
}

const switches = (calls: Call[]): Call[] => calls.filter(call => call.url === CENTRAL_SWITCH_PATH)

afterEach(() => {
  sessionStorage.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
  window.history.replaceState({}, '', '/')
})

describe('同步按钮显示范围与降级', () => {
  it('远端 iframe（非本机页面）不显示同步按钮，点行仍是直接切换', async () => {
    vi.useFakeTimers()
    const { container, root, calls } = await mount({ handler: baseHandler(), localPage: false })
    await expand(container)
    expect(container.querySelectorAll('[data-sync-button]')).toHaveLength(0)
    expect(calls.some(call => call.url === SYNC_API.overview)).toBe(false)
    click(container, '[data-host-row="beta"]')
    await flush()
    expect(switches(calls)).toHaveLength(1)
    expect(document.querySelector('iframe')).not.toBeNull()
    await unmount(root)
  })

  it('旧中心没有 overview 接口（404）：按钮显示「不适用」，点行直接打开，不影响现有切换', async () => {
    const handler: Handler = (url, init) => {
      if (url === CENTRAL_NODES_PATH) return reply(NODES_BODY)
      if (url === SYNC_API.overview) return reply({ error: 'not-found' }, 404)
      if (url === CENTRAL_SWITCH_PATH) {
        const { nodeId } = JSON.parse(String(init?.body)) as { nodeId: string }
        return reply({ url: `https://center.example:8443/?switch=${nodeId}-1` })
      }
      throw new Error(`unexpected url ${url}`)
    }
    const { container, root, calls } = await mount({ handler })
    await expand(container)
    const button = syncButton(container, 'beta')
    expect(button.dataset['syncState']).toBe('unsupported')
    expect(text(button)).toContain(t('sync.state.unsupported'))
    expect((button as HTMLButtonElement).disabled).toBe(true)

    click(container, '[data-host-row="beta"]')
    await flush()
    expect(switches(calls)).toHaveLength(1)
    expect(gate(container)).toBeNull()
    expect(document.querySelector('iframe')).not.toBeNull()
    await unmount(root)
  })

  it('行按钮按状态映射：预热中百分比 / 已同步 / 失败 / 同步中', async () => {
    vi.useFakeTimers()
    let beta: Record<string, unknown> = { frontend: { ...idleScope, state: 'running', percent: 42 } }
    const { container, root } = await mount({ handler: baseHandler({ overview: () => overviewBody(beta) }) })
    await expand(container)
    expect(syncButton(container, 'beta').dataset['syncState']).toBe('warming')
    expect(text(syncButton(container, 'beta'))).toContain(t('sync.state.warming', { percent: 42 }))
    // 本机 alpha 也是 idle 记录 → 显示「同步」。
    expect(syncButton(container, 'alpha').dataset['syncState']).toBe('idle')
    expect(text(syncButton(container, 'alpha'))).toContain(t('sync.state.idle'))

    beta = {
      frontend: { ...idleScope, state: 'ready', finishedAt: 1000 },
      sessionsMeta: { ...idleScope, state: 'ready', updatedAt: 1000 },
    }
    await tick(1000)
    expect(syncButton(container, 'beta').dataset['syncState']).toBe('synced')
    expect(text(syncButton(container, 'beta'))).toContain(t('sync.state.synced'))

    beta = { frontend: { ...idleScope, state: 'failed', error: 'boom' } }
    await tick(1000)
    expect(syncButton(container, 'beta').dataset['syncState']).toBe('failed')
    expect(text(syncButton(container, 'beta'))).toContain(t('sync.state.failed'))

    beta = {
      frontend: { ...idleScope, state: 'ready' },
      sessionsContent: { ...idleScope, state: 'running', percent: 15 },
    }
    await tick(1000)
    expect(syncButton(container, 'beta').dataset['syncState']).toBe('syncing')
    expect(text(syncButton(container, 'beta'))).toContain(t('sync.state.syncing', { percent: 15 }))
    await unmount(root)
  })
})

describe('点行门禁与「仍要打开」兜底', () => {
  it('frontend 未预热：点行先弹门禁，不直接切换；「仍要打开」才发切换请求', async () => {
    vi.useFakeTimers()
    const { container, root, calls } = await mount({ handler: baseHandler() })
    await expand(container)
    click(container, '[data-host-row="beta"]')
    await flush()

    expect(switches(calls)).toHaveLength(0)
    expect(document.querySelector('iframe')).toBeNull()
    const panel = gate(container)
    expect(panel).not.toBeNull()
    expect(text(panel)).toContain(t('sync.gate.message', { title: 'gpu-server-01' }))
    expect(panel?.querySelectorAll('button')).toHaveLength(3)

    act(() => { gateButton(container, t('sync.gate.stillOpen')).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    await flush()
    expect(gate(container)).toBeNull()
    expect(switches(calls)).toHaveLength(1)
    expect(JSON.parse(String(switches(calls)[0]?.init?.body))).toEqual({ nodeId: 'beta' })
    expect(document.querySelector('iframe')).not.toBeNull()
    await unmount(root)
  })

  it('门禁里点「开始预热」：只发 frontend 范围，进度显示；ready 后自动打开', async () => {
    vi.useFakeTimers()
    let beta: Record<string, unknown> = {}
    const { container, root, calls } = await mount({
      handler: baseHandler({
        overview: () => overviewBody(beta),
        start: () => {
          beta = { frontend: { ...idleScope, state: 'running', percent: 40, done: 4, total: 10 } }
          return reply({ jobId: 'j1', state: 'running' })
        },
      }),
    })
    await expand(container)
    click(container, '[data-host-row="beta"]')
    await flush()
    act(() => { gateButton(container, t('sync.gate.start')).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    await flush()

    const startCall = calls.find(call => call.url === SYNC_API.start)
    expect(startCall?.init?.method).toBe('POST')
    expect(JSON.parse(String(startCall?.init?.body))).toEqual({ nodeId: 'beta', scopes: ['frontend'] })
    expect(switches(calls)).toHaveLength(0)
    expect(text(gate(container))).toContain(t('sync.gate.progress', { percent: 40 }))
    expect(syncButton(container, 'beta').dataset['syncState']).toBe('warming')

    beta = { frontend: { ...idleScope, state: 'ready', percent: 100 } }
    await tick(1000)
    expect(gate(container)).toBeNull()
    expect(switches(calls)).toHaveLength(1)
    expect(document.querySelector('iframe')).not.toBeNull()
    await unmount(root)
  })

  it('预热失败：门禁显示错误并提供「重试」与「仍要打开」', async () => {
    vi.useFakeTimers()
    const { container, root, calls } = await mount({
      handler: baseHandler({
        overview: () => overviewBody({ frontend: { ...idleScope, state: 'failed', error: 'node offline' } }),
      }),
    })
    await expand(container)
    click(container, '[data-host-row="beta"]')
    await flush()

    expect(text(gate(container))).toContain(t('sync.gate.failed', { error: 'node offline' }))
    const retry = gateButton(container, t('sync.gate.retry'))
    expect(retry).toBeDefined()
    expect(switches(calls)).toHaveLength(0)

    act(() => { gateButton(container, t('sync.gate.stillOpen')).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    await flush()
    expect(switches(calls)).toHaveLength(1)
    await unmount(root)
  })

  it('取消门禁：关闭提示且不切换', async () => {
    vi.useFakeTimers()
    const { container, root, calls } = await mount({ handler: baseHandler() })
    await expand(container)
    click(container, '[data-host-row="beta"]')
    await flush()
    act(() => { gateButton(container, t('sync.gate.cancel')).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    await flush()
    expect(gate(container)).toBeNull()
    expect(switches(calls)).toHaveLength(0)
    await unmount(root)
  })

  it('frontend 已 ready 或 partial：点行直接打开，不弹门禁', async () => {
    vi.useFakeTimers()
    for (const state of ['ready', 'partial'] as const) {
      const { container, root, calls } = await mount({
        handler: baseHandler({ overview: () => overviewBody({ frontend: { ...idleScope, state } }) }),
      })
      await expand(container)
      click(container, '[data-host-row="beta"]')
      await flush()
      expect(gate(container)).toBeNull()
      expect(switches(calls)).toHaveLength(1)
      expect(document.querySelector('iframe')).not.toBeNull()
      await unmount(root)
      document.body.innerHTML = ''
      window.history.replaceState({}, '', '/')
    }
  })

  it('其它分项（元数据/内容/工作区）失败或运行中不阻断打开', async () => {
    vi.useFakeTimers()
    const { container, root, calls } = await mount({
      handler: baseHandler({
        overview: () => overviewBody({
          frontend: { ...idleScope, state: 'ready' },
          sessionsMeta: { ...idleScope, state: 'failed', error: 'bad metadata' },
          sessionsContent: { ...idleScope, state: 'running', percent: 12 },
        }),
      }),
    })
    await expand(container)
    expect(syncButton(container, 'beta').dataset['syncState']).toBe('syncing')
    click(container, '[data-host-row="beta"]')
    await flush()
    expect(gate(container)).toBeNull()
    expect(switches(calls)).toHaveLength(1)
    await unmount(root)
  })
})

describe('同步按钮与面板', () => {
  it('点同步按钮只展开面板，不触发主机切换', async () => {
    vi.useFakeTimers()
    const { container, root, calls } = await mount({ handler: baseHandler() })
    await expand(container)
    click(container, '[data-sync-button="beta"]')
    await flush()

    expect(switches(calls)).toHaveLength(0)
    expect(document.querySelector('iframe')).toBeNull()
    const panel = container.querySelector<HTMLElement>('[data-sync-panel="beta"]')
    expect(panel).not.toBeNull()
    expect(text(panel)).toContain(t('sync.panel.title', { title: 'gpu-server-01' }))
    expect(text(panel)).toContain(t('sync.scope.frontend'))
    expect(syncButton(container, 'beta').getAttribute('aria-pressed')).toBe('true')

    // 再点一次收起。
    click(container, '[data-sync-button="beta"]')
    await flush()
    expect(container.querySelector('[data-sync-panel]')).toBeNull()
    expect(syncButton(container, 'beta').getAttribute('aria-pressed')).toBe('false')
    await unmount(root)
  })
})

describe('门禁竞态：overview 未返回或节点状态未知时不得跳过门禁', () => {
  type Deferred<T> = { promise: Promise<T>; resolve(value: T): void }
  function deferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void
    const promise = new Promise<T>(r => { resolve = r })
    return { promise, resolve }
  }

  /** overview 由一个可手动兑现的应答控制；其余接口与 baseHandler 相同。 */
  function pendingOverviewHandler(overview: Promise<FakeResponse>): Handler {
    let grant = 0
    return (url, init) => {
      if (url === CENTRAL_NODES_PATH) return reply(NODES_BODY)
      if (url === SYNC_API.overview) return overview
      if (url === SYNC_API.start) return reply({ jobId: 'j1', state: 'running' })
      if (url.startsWith(SYNC_API.workspaces)) return reply({ workspaces: [] })
      if (url === CENTRAL_SWITCH_PATH) {
        const { nodeId } = JSON.parse(String(init?.body)) as { nodeId: string }
        return reply({ url: `https://center.example:8443/?switch=${nodeId}-${++grant}` })
      }
      throw new Error(`unexpected url ${url}`)
    }
  }

  it('overview 未返回时点行：先弹 loading 门禁、不切换；overview ready 且已预热后自动打开', async () => {
    vi.useFakeTimers()
    const pending = deferred<FakeResponse>()
    const { container, root, calls } = await mount({ handler: pendingOverviewHandler(pending.promise) })
    await expand(container)

    click(container, '[data-host-row="beta"]')
    await flush()
    expect(switches(calls)).toHaveLength(0)
    expect(document.querySelector('iframe')).toBeNull()
    const loadingGate = gate(container)
    expect(loadingGate).not.toBeNull()
    expect(loadingGate?.dataset['syncGateLoading']).toBe('true')
    expect(text(loadingGate)).toContain(t('sync.gate.checkingTitle'))
    expect(text(loadingGate)).toContain(t('sync.gate.checking', { title: 'gpu-server-01' }))
    // loading 门禁不提供「开始预热」，但保留兜底与取消。
    expect(Array.from(loadingGate?.querySelectorAll('button') ?? []).map(button => button.textContent))
      .toEqual([t('sync.gate.stillOpen'), t('sync.gate.cancel')])

    pending.resolve(reply(overviewBody({ frontend: { ...idleScope, state: 'ready', percent: 100 } })))
    await flush()
    expect(gate(container)).toBeNull()
    expect(switches(calls)).toHaveLength(1)
    expect(JSON.parse(String(switches(calls)[0]?.init?.body))).toEqual({ nodeId: 'beta' })
    expect(document.querySelector('iframe')).not.toBeNull()
    await unmount(root)
  })

  it('overview 未返回时点行：overview ready 但未预热 → 转正常门禁（开始预热/仍要打开），不自动打开', async () => {
    vi.useFakeTimers()
    const pending = deferred<FakeResponse>()
    const { container, root, calls } = await mount({ handler: pendingOverviewHandler(pending.promise) })
    await expand(container)
    click(container, '[data-host-row="beta"]')
    await flush()
    expect(gate(container)?.dataset['syncGateLoading']).toBe('true')

    pending.resolve(reply(overviewBody()))
    await flush()
    const normalGate = gate(container)
    expect(normalGate).not.toBeNull()
    expect(normalGate?.dataset['syncGateLoading']).toBeUndefined()
    expect(text(normalGate)).toContain(t('sync.gate.message', { title: 'gpu-server-01' }))
    expect(Array.from(normalGate?.querySelectorAll('button') ?? []).map(button => button.textContent))
      .toEqual([t('sync.gate.start'), t('sync.gate.stillOpen'), t('sync.gate.cancel')])
    expect(switches(calls)).toHaveLength(0)

    act(() => { gateButton(container, t('sync.gate.stillOpen')).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    await flush()
    expect(switches(calls)).toHaveLength(1)
    await unmount(root)
  })

  it('overview 未返回时点行：overview ready 但前端预热失败 → 转门禁并给出重试/仍要打开', async () => {
    vi.useFakeTimers()
    const pending = deferred<FakeResponse>()
    const { container, root, calls } = await mount({ handler: pendingOverviewHandler(pending.promise) })
    await expand(container)
    click(container, '[data-host-row="beta"]')
    await flush()

    pending.resolve(reply(overviewBody({ frontend: { ...idleScope, state: 'failed', error: 'node offline' } })))
    await flush()
    expect(text(gate(container))).toContain(t('sync.gate.failed', { error: 'node offline' }))
    expect(gateButton(container, t('sync.gate.retry'))).toBeDefined()
    expect(switches(calls)).toHaveLength(0)
    await unmount(root)
  })

  it('overview 未返回时点行：接口不可用（404）→ 降级后自动打开，不卡在门禁', async () => {
    vi.useFakeTimers()
    const pending = deferred<FakeResponse>()
    const { container, root, calls } = await mount({ handler: pendingOverviewHandler(pending.promise) })
    await expand(container)
    click(container, '[data-host-row="beta"]')
    await flush()
    expect(gate(container)?.dataset['syncGateLoading']).toBe('true')
    expect(switches(calls)).toHaveLength(0)

    pending.resolve(reply({ error: 'not-found' }, 404))
    await flush()
    expect(gate(container)).toBeNull()
    expect(switches(calls)).toHaveLength(1)
    expect(document.querySelector('iframe')).not.toBeNull()
    await unmount(root)
  })

  it('loading 门禁里点「仍要打开」：不等 overview 立即切换，迟到的应答不再干扰', async () => {
    vi.useFakeTimers()
    const pending = deferred<FakeResponse>()
    const { container, root, calls } = await mount({ handler: pendingOverviewHandler(pending.promise) })
    await expand(container)
    click(container, '[data-host-row="beta"]')
    await flush()
    act(() => { gateButton(container, t('sync.gate.stillOpen')).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    await flush()
    expect(gate(container)).toBeNull()
    expect(switches(calls)).toHaveLength(1)

    pending.resolve(reply(overviewBody()))
    await flush()
    await tick(1000)
    expect(switches(calls)).toHaveLength(1)
    expect(document.querySelector('iframe')).not.toBeNull()
    await unmount(root)
  })

  it('overview 已就绪但该节点缺记录或字段不完整（未知状态）：按未同步弹门禁，不直接打开', async () => {
    vi.useFakeTimers()
    for (const nodes of [
      { alpha: nodeSync() },
      { alpha: nodeSync(), beta: {} },
    ]) {
      const handler: Handler = (url, init) => {
        if (url === CENTRAL_NODES_PATH) return reply(NODES_BODY)
        if (url === SYNC_API.overview) return reply({ machineId: 'm1', enabled: true, snapshotRoot: '/snap', nodes })
        if (url === CENTRAL_SWITCH_PATH) {
          const { nodeId } = JSON.parse(String(init?.body)) as { nodeId: string }
          return reply({ url: `https://center.example:8443/?switch=${nodeId}-1` })
        }
        throw new Error(`unexpected url ${url}`)
      }
      const { container, root, calls } = await mount({ handler })
      await expand(container)
      expect(syncButton(container, 'beta').dataset['syncState']).toBe('idle')
      click(container, '[data-host-row="beta"]')
      await flush()
      expect(switches(calls)).toHaveLength(0)
      expect(document.querySelector('iframe')).toBeNull()
      expect(gate(container)?.dataset['syncGateLoading']).toBeUndefined()
      expect(gateButton(container, t('sync.gate.start'))).toBeDefined()
      expect(gateButton(container, t('sync.gate.stillOpen'))).toBeDefined()
      await unmount(root)
      document.body.innerHTML = ''
      window.history.replaceState({}, '', '/')
    }
  })
})


describe('本机占位行的同步按钮按同机节点（localTarget）计算', () => {
  const OBSERVER_NODES = {
    pageNodeId: 'desktop',
    selfMachineId: 'm1',
    webMode: 'port',
    centralBaseUrl: 'https://center.example',
    nodes: [
      { nodeId: 'bridge1', title: 'good-m5', online: true, tunnelUp: true, lastHeartbeatAt: 1, machineId: 'm1', webPort: 8443 },
      { nodeId: 'macmini', title: 'macmini', online: true, tunnelUp: true, lastHeartbeatAt: 2, machineId: 'm2', webPort: 8443 },
    ],
  }

  function observerOverview(bridge: Record<string, unknown> = {}, macmini: Record<string, unknown> = {}) {
    return {
      machineId: 'm1',
      enabled: true,
      snapshotRoot: '/home/u/.dsh/threadharbor',
      nodes: {
        bridge1: nodeSync(bridge),
        macmini: nodeSync(macmini),
      },
    }
  }

  function observerHandler(options: { overview?: () => unknown; queryNodes?: unknown } = {}): Handler {
    let grant = 0
    return (url, init) => {
      if (url === CENTRAL_NODES_PATH) return reply(options.queryNodes ?? OBSERVER_NODES)
      if (url === CENTRAL_TITLE_PATH) return reply({ title: 'good-m5' })
      if (url === SYNC_API.overview) return reply(options.overview?.() ?? observerOverview())
      if (url.startsWith(SYNC_API.workspaces)) return reply({ workspaces: [] })
      if (url === CENTRAL_SWITCH_PATH) {
        const { nodeId } = JSON.parse(String(init?.body)) as { nodeId: string }
        return reply({ url: `https://center.example:8443/?switch=${nodeId}-${++grant}` })
      }
      throw new Error(`unexpected url ${url}`)
    }
  }

  it('本机占位行有同机节点目标：按钮用 bridge1 的已同步状态，点行仍直接打开 bridge1，面板目标是 bridge1', async () => {
    vi.useFakeTimers()
    const { container, root, calls } = await mount({
      handler: observerHandler({
        overview: () => observerOverview({ frontend: { ...idleScope, state: 'ready', finishedAt: 1000 } }),
      }),
    })
    await expand(container)
    // 同机 bridge1 被去重隐藏，列表是本机占位行 + macmini。
    expect(container.querySelectorAll('[data-host-row]')).toHaveLength(2)
    expect(text(container.querySelector('[data-host-row="desktop"]'))).toContain('本机 · good-m5')
    expect(container.querySelector('[data-host-row="bridge1"]')).toBeNull()

    const localButton = syncButton(container, 'desktop')
    expect(localButton.dataset['syncTarget']).toBe('bridge1')
    expect(localButton.dataset['syncState']).toBe('synced')
    expect(text(localButton)).toContain(t('sync.state.synced'))
    expect(localButton.getAttribute('aria-label')).toBe(t('sync.state.aria', { state: t('sync.state.synced') }))

    // 点本机行：仍打开同机节点 bridge1，已 ready 不弹门禁（门禁逻辑不变）。
    click(container, '[data-host-row="desktop"]')
    await flush()
    expect(gate(container)).toBeNull()
    expect(switches(calls)).toHaveLength(1)
    expect(JSON.parse(String(switches(calls)[0]?.init?.body))).toEqual({ nodeId: 'bridge1' })
    expect(document.querySelector('iframe')?.getAttribute('src')).toContain('switch=bridge1-1')
    await unmount(root)
    document.body.innerHTML = ''
    window.history.replaceState({}, '', '/')

    // 面板目标也是 bridge1（本机行点同步按钮不触发切换）。
    const second = await mount({
      handler: observerHandler({
        overview: () => observerOverview({ frontend: { ...idleScope, state: 'ready', finishedAt: 1000 } }),
      }),
    })
    await expand(second.container)
    click(second.container, '[data-sync-button="desktop"]')
    await flush()
    expect(switches(second.calls)).toHaveLength(0)
    const panel = second.container.querySelector<HTMLElement>('[data-sync-panel="bridge1"]')
    expect(panel).not.toBeNull()
    expect(text(panel)).toContain(t('sync.panel.title', { title: 'good-m5' }))
    expect(second.calls.some(call => call.url.includes(`${SYNC_API.workspaces}?nodeId=bridge1`))).toBe(true)
    expect(syncButton(second.container, 'desktop').getAttribute('aria-pressed')).toBe('true')
    await unmount(second.root)
  })

  it('本机占位行目标未预热：按钮显示同步，点行仍弹目标节点的门禁；点同步按钮打开目标面板', async () => {
    vi.useFakeTimers()
    const { container, root, calls } = await mount({ handler: observerHandler() })
    await expand(container)
    const localButton = syncButton(container, 'desktop')
    expect(localButton.dataset['syncTarget']).toBe('bridge1')
    expect(localButton.dataset['syncState']).toBe('idle')
    expect(text(localButton)).toContain(t('sync.state.idle'))

    click(container, '[data-host-row="desktop"]')
    await flush()
    expect(switches(calls)).toHaveLength(0)
    expect(gate(container)?.getAttribute('data-sync-gate')).toBe('bridge1')
    expect(text(gate(container))).toContain(t('sync.gate.message', { title: 'good-m5' }))
    expect(gateButton(container, t('sync.gate.start'))).toBeDefined()
    expect(gateButton(container, t('sync.gate.stillOpen'))).toBeDefined()
    act(() => { gateButton(container, t('sync.gate.cancel')).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    await flush()

    click(container, '[data-sync-button="desktop"]')
    await flush()
    expect(switches(calls)).toHaveLength(0)
    expect(container.querySelector('[data-sync-panel="bridge1"]')).not.toBeNull()
    await unmount(root)
  })

  it('本机占位行目标失败：按钮用目标节点的失败状态（可点开面板），不误报不适用', async () => {
    vi.useFakeTimers()
    const { container, root } = await mount({
      handler: observerHandler({
        overview: () => observerOverview({ frontend: { ...idleScope, state: 'failed', error: 'node offline' } }),
      }),
    })
    await expand(container)
    const localButton = syncButton(container, 'desktop')
    expect(localButton.dataset['syncTarget']).toBe('bridge1')
    expect(localButton.dataset['syncState']).toBe('failed')
    expect(text(localButton)).toContain(t('sync.state.failed'))
    await unmount(root)
  })

  it('本机占位行没有同机节点目标：才降级显示不适用', async () => {
    vi.useFakeTimers()
    const queryNodes = {
      pageNodeId: 'desktop',
      selfMachineId: 'no-such-machine',
      webMode: 'port',
      centralBaseUrl: 'https://center.example',
      nodes: [
        { nodeId: 'macmini', title: 'macmini', online: true, tunnelUp: true, lastHeartbeatAt: 2, machineId: 'm2', webPort: 8443 },
      ],
    }
    const { container, root } = await mount({
      handler: observerHandler({
        queryNodes,
        overview: () => ({
          machineId: 'm1', enabled: true, snapshotRoot: '/snap',
          nodes: { macmini: nodeSync({ frontend: { ...idleScope, state: 'ready', finishedAt: 1 } }) },
        }),
      }),
    })
    await expand(container)
    const localButton = syncButton(container, 'desktop')
    expect(localButton.dataset['syncTarget']).toBe('desktop')
    expect(localButton.dataset['syncState']).toBe('unsupported')
    expect(text(localButton)).toContain(t('sync.state.unsupported'))
    // macmini 行仍是自己的已同步状态。
    expect(syncButton(container, 'macmini').dataset['syncState']).toBe('synced')
    await unmount(root)
  })
})
