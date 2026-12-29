/**
 * 主机行（src/sidebar-fork/HostRow.tsx）的行为覆盖：列表渲染、当前行标记、
 * 离线不可切、展开收起、切换成功/失败、接口失败保留旧列表。
 *
 * 网络使用假 fetch，检查真实渲染的 iframe 地址与外层页面。
 *
 * @vitest-environment jsdom
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
// The shell pulls Tooltip and icons off the primitives' `/client` entry, a
// host-module-table bundle that cannot run here; the stand-in renders the
// anchors so the shell's own rows stay visible to these assertions.
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', async () => await import('./stubs/ui-primitives-shell.ts'))
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import {
  CENTRAL_NODES_PATH, CENTRAL_SWITCH_PATH, CENTRAL_TITLE_PATH, HostRow, PREVIOUS_HOST_KEY,
} from '../src/sidebar-fork/HostRow.tsx'
import type { HostRowProps } from '../src/sidebar-fork/HostRow.tsx'
import { FRAME_TIMEOUT_MS } from '../src/sidebar-fork/HostFrame.tsx'
import { ForkSidebar } from '../src/sidebar-fork/ForkSidebar.tsx'
import { zh } from '../src/locales.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

/** 词典的中文读法（本仓源语言），占位符按调用侧约定替换。 */
function t(key: string, params?: Record<string, unknown>): string {
  return zh[key as keyof typeof zh]!.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))
}

type FakeResponse = {
  ok: boolean
  status: number
  json(): Promise<unknown>
}

/** 一个够用的应答替身：只需要 ok / status / json。 */
function reply(body: unknown, status = 200): FakeResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

type Handler = (url: string, init: RequestInit | undefined) => FakeResponse | Promise<FakeResponse>

/** 记录每次调用的假 fetch；`handler` 按 URL 决定应答。 */
function makeFetch(handler: Handler): { fetchImpl: typeof fetch; calls: Array<{ url: string; init: RequestInit | undefined }> } {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = []
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input)
    calls.push({ url, init })
    return await handler(url, init) as unknown as Response
  }) as unknown as typeof fetch
  return { fetchImpl, calls }
}

/** 三台主机：alpha 是当前页，beta 在线，gamma 离线。 */
const NODES_BODY = {
  pageNodeId: 'alpha',
  nodes: [
    { nodeId: 'alpha', title: 'MacBook Pro（办公室）', online: true, tunnelUp: true, lastHeartbeatAt: 1 },
    { nodeId: 'beta', title: 'gpu-server-01', online: true, tunnelUp: true, lastHeartbeatAt: 2 },
    { nodeId: 'gamma', title: 'dev-box', online: false, tunnelUp: false, lastHeartbeatAt: null },
  ],
}

type Mounted = {
  container: HTMLElement
  root: Root
  calls: Array<{ url: string; init: RequestInit | undefined }>
}

/** 等挂在 effect 里的异步加载落地（假 fetch 是微任务，几拍就够）。 */
async function flush(): Promise<void> {
  await act(async () => {
    for (let tick = 0; tick < 6; tick += 1) await Promise.resolve()
  })
}

async function mount(options: {
  handler: Handler
  wide?: boolean
}): Promise<Mounted> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const { fetchImpl, calls } = makeFetch(options.handler)
  const props: HostRowProps = {
    t,
    wide: options.wide ?? true,
    fetchImpl,
  }
  await act(async () => {
    root.render(createElement(HostRow, props))
  })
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

/** 行里第二格是显示名（第一格是状态点）。 */
const rowName = (row: HTMLElement): string => text(row.children[1] ?? null)

const trigger = (container: HTMLElement): HTMLElement =>
  container.querySelector<HTMLElement>(`[aria-label="${t('hostRow.label')}"]`)!

const rows = (container: HTMLElement): HTMLElement[] =>
  Array.from(container.querySelectorAll<HTMLElement>(`[aria-label="${t('hostRow.listLabel')}"] [data-host-row]`))

afterEach(() => {
  sessionStorage.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
  window.history.replaceState({}, '', '/')
})

describe('主机行：列表与当前页标记', () => {
  it.each([
    ['alpha', 'true'], ['gamma', 'false'], [undefined, 'unknown'],
  ] as const)('触发图标在当前页 %s 保留独立的 %s 状态点', async (pageNodeId, online) => {
    const { container, root } = await mount({ handler: () => reply({ ...NODES_BODY, pageNodeId }) })
    const dot = trigger(container).querySelector('[data-online]')!
    expect(dot.getAttribute('data-online')).toBe(online)
    expect(dot.parentElement!.getAttribute('aria-hidden')).toBe('true')
    const svg = dot.previousElementSibling!
    expect(svg.matches('svg[width="20"][height="20"][fill="currentColor"]')).toBe(true)
    expect(svg.querySelectorAll('circle[fill-opacity]')).toHaveLength(12)
    await unmount(root)
  })

  it('折叠时只有一行：按钮固定显示「多主机管理」+ 在线点 + 展开箭头；展开后列出全部主机', async () => {
    const { container, root, calls } = await mount({ handler: () => reply(NODES_BODY) })

    // 折叠：列表不在 DOM 里，触发按钮固定显示「多主机管理」，点是一个绿色在线点。
    expect(rows(container)).toHaveLength(0)
    const collapsed = trigger(container)
    expect(text(collapsed)).toContain(t('hostRow.triggerLabel'))
    expect(text(collapsed)).not.toContain('MacBook Pro（办公室）')
    expect(collapsed.getAttribute('aria-expanded')).toBe('false')
    expect(collapsed.querySelector<HTMLElement>('[data-online]')?.dataset['online']).toBe('true')
    expect(calls.map(call => call.url)).toEqual([CENTRAL_NODES_PATH])
    expect(calls[0]?.init?.credentials).toBe('same-origin')

    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()

    expect(trigger(container).getAttribute('aria-expanded')).toBe('true')
    expect(rows(container).map(row => rowName(row))).toEqual([
      'MacBook Pro（办公室）', 'gpu-server-01', 'dev-box',
    ])
    // 展开会重新读一次名单（用户要看的时候才取最新），第一次是挂载时读的。
    expect(calls.filter(call => call.url === CENTRAL_NODES_PATH)).toHaveLength(2)
    await unmount(root)
  })

  it('当前页那一行高亮并带「本机」，其他行没有', async () => {
    const { container, root } = await mount({ handler: () => reply(NODES_BODY) })
    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()

    const current = rows(container).filter(row => row.getAttribute('data-current') === 'true')
    expect(current).toHaveLength(1)
    expect(text(current[0] ?? null)).toContain('MacBook Pro（办公室）')
    expect(text(current[0] ?? null)).toContain(t('hostRow.selfTag'))
    expect(text(rows(container)[1] ?? null)).not.toContain(t('hostRow.selfTag'))
    await unmount(root)
  })

  it('online 为真但 tunnelUp 为假：行内标「隧道未通」，点击只提示、不发切换请求', async () => {
    const body = {
      pageNodeId: 'alpha',
      nodes: [
        { nodeId: 'alpha', title: 'alpha', online: true, tunnelUp: true, lastHeartbeatAt: 1 },
        { nodeId: 'beta', title: 'gpu-server-01', online: true, tunnelUp: false, lastHeartbeatAt: 2 },
      ],
    }
    const handler: Handler = (url) => {
      if (url === CENTRAL_NODES_PATH) return reply(body)
      throw new Error(`unexpected url ${url}`)
    }
    const { container, root, calls } = await mount({ handler })
    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()

    const beta = rows(container).find(row => text(row).includes('gpu-server-01'))!
    expect(beta.getAttribute('data-tunnel-down')).toBe('true')
    expect(beta.getAttribute('data-offline')).toBeNull()
    expect(text(beta)).toContain(t('hostRow.tunnelDown'))
    expect(text(beta)).not.toContain(t('hostRow.offline'))

    act(() => { beta.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    await flush()
    expect(calls.some(call => call.url === CENTRAL_SWITCH_PATH)).toBe(false)
    expect(text(container.querySelector('[role="status"]'))).toBe(t('hostRow.tunnelDownNotice', { title: 'gpu-server-01' }))
    expect(document.querySelector('iframe')).toBeNull()
    await unmount(root)
  })

  it('离线行不可切换：点了只给提示，不发切换请求', async () => {
    const { container, root, calls } = await mount({ handler: () => reply(NODES_BODY) })
    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()

    const offline = rows(container).find(row => text(row).includes('dev-box'))!
    expect(offline.getAttribute('data-offline')).toBe('true')
    expect(text(offline)).toContain(t('hostRow.offline'))

    click(container, item(3))
    await flush()

    expect(calls.some(call => call.url === CENTRAL_SWITCH_PATH)).toBe(false)
    expect(text(container.querySelector('[role="status"]'))).toContain('dev-box')
    expect(text(container.querySelector('[role="status"]'))).toContain(t('hostRow.offline'))
    await unmount(root)
  })

  it('再点一次收起列表', async () => {
    const { container, root } = await mount({ handler: () => reply(NODES_BODY) })
    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()
    expect(rows(container)).toHaveLength(3)

    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()
    expect(trigger(container).getAttribute('aria-expanded')).toBe('false')
    expect(rows(container)).toHaveLength(0)
    await unmount(root)
  })
})

describe('主机行：切换', () => {
  it('点在线主机：POST 当前节点的同源切换接口，只设置嵌框地址，不导航外层', async () => {
    const handler: Handler = (url) => {
      if (url === CENTRAL_NODES_PATH) return reply(NODES_BODY)
      if (url === CENTRAL_SWITCH_PATH) return reply({ path: '/h/beta/?switch=one-shot' })
      throw new Error(`unexpected url ${url}`)
    }
    const { container, root, calls } = await mount({ handler })
    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()

    click(container, item(2))
    await flush()

    const post = calls.find(call => call.url === CENTRAL_SWITCH_PATH)
    expect(post).toBeDefined()
    expect(post?.init?.method).toBe('POST')
    expect(JSON.parse(String(post?.init?.body))).toEqual({ nodeId: 'beta' })
    expect(window.location.pathname).toBe('/')
    expect(document.querySelector('iframe')?.getAttribute('src')).toBe('/h/beta/?switch=one-shot&embed=1')
    expect(text(trigger(container))).toContain(t('hostRow.triggerLabel'))
    expect(sessionStorage.getItem(PREVIOUS_HOST_KEY)).toBe('alpha')
    await unmount(root)
  })

  it('切换失败（非 2xx）：给可读提示，不导航', async () => {
    const handler: Handler = (url) => {
      if (url === CENTRAL_NODES_PATH) return reply(NODES_BODY)
      return reply({ error: 'bad-gateway' }, 502)
    }
    const { container, root } = await mount({ handler })
    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()

    click(container, item(2))
    await flush()

    expect(document.querySelector('iframe')).toBeNull()
    expect(window.location.pathname).toBe('/')
    expect(text(container.querySelector('[role="status"]'))).toBe(t('hostRow.switchFailed'))
    await unmount(root)
  })

  it('切换应答没有 path：同样不导航，给提示', async () => {
    const handler: Handler = (url) => {
      if (url === CENTRAL_NODES_PATH) return reply(NODES_BODY)
      return reply({ ok: true })
    }
    const { container, root } = await mount({ handler })
    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()

    click(container, item(2))
    await flush()

    expect(document.querySelector('iframe')).toBeNull()
    expect(window.location.pathname).toBe('/')
    expect(text(container.querySelector('[role="status"]'))).toBe(t('hostRow.switchFailed'))
    await unmount(root)
  })
})

describe('主机行：接口失败时的降级', () => {
  it('拿到过列表后再失败：保留旧列表，并标注「名单可能过期」', async () => {
    let failures = false
    const handler: Handler = () => {
      if (failures) return reply({ error: 'central-unreachable' }, 502)
      return reply(NODES_BODY)
    }
    const { container, root } = await mount({ handler })
    expect(text(trigger(container))).toContain(t('hostRow.triggerLabel'))
    expect(container.textContent).not.toContain(t('hostRow.stale'))

    failures = true
    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()

    // 旧名单还在（三行），并且明确说它可能过期了。
    expect(rows(container)).toHaveLength(3)
    expect(rows(container).map(row => rowName(row))).toEqual([
      'MacBook Pro（办公室）', 'gpu-server-01', 'dev-box',
    ])
    expect(container.textContent).toContain(t('hostRow.stale'))
    await unmount(root)
  })

  it('一次都没拿到：只显示当前这一台，占位行显示「本机 · nodeId」，不出现空白', async () => {
    window.history.replaceState({}, '', '/h/alpha/')
    const { container, root } = await mount({ handler: () => reply({ error: 'central-unreachable' }, 502) })
    await flush()

    expect(text(trigger(container))).toContain(t('hostRow.triggerLabel'))
    expect(trigger(container).getAttribute('aria-expanded')).toBe('false')
    expect(trigger(container).querySelector<HTMLElement>('[data-online]')?.dataset['online']).toBe('unknown')
    expect(container.textContent).toContain(t('hostRow.stale'))

    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()
    expect(rows(container)).toHaveLength(1)
    expect(text(rows(container)[0] ?? null)).toBe(t('hostRow.selfWithName', { name: 'alpha' }))
    await unmount(root)
  })

  it('应答没有 pageNodeId 时，用地址栏 /h/<id>/ 判定当前页', async () => {
    window.history.replaceState({}, '', '/h/beta/')
    const body = { nodes: NODES_BODY.nodes }
    const { container, root } = await mount({ handler: () => reply(body) })
    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()

    expect(text(trigger(container))).toContain(t('hostRow.triggerLabel'))
    const current = rows(container).filter(row => row.getAttribute('data-current') === 'true')
    expect(text(current[0] ?? null)).toContain('gpu-server-01')
    expect(current).toHaveLength(1)
    expect(text(current[0] ?? null)).toContain(t('hostRow.selfTag'))
    await unmount(root)
  })
})

const hostButton = `[aria-label="${t('hostRow.label')}"]`
const item = (n: number): string => `[role="group"] [data-host-row-wrap]:nth-child(${n}) [data-host-row]`

async function select(container: HTMLElement, n: number): Promise<void> {
  click(container, hostButton)
  await flush()
  click(container, item(n))
  await flush()
}

function switchHandler(): Handler {
  let grant = 0
  return (url, init) => {
    if (url === CENTRAL_NODES_PATH) return reply({
      ...NODES_BODY, nodes: NODES_BODY.nodes.map(node => ({ ...node, online: true, tunnelUp: true })),
    })
    const { nodeId } = JSON.parse(String(init?.body))
    return reply({ path: `/h/${nodeId}/?switch=${++grant}` })
  }
}

function frameEvent(type: 'error' | 'load'): void {
  act(() => { document.querySelector('iframe')!.dispatchEvent(new Event(type)) })
}

function message(source: Window | null, origin: string, data: unknown): void {
  act(() => { window.dispatchEvent(new MessageEvent('message', { source, origin, data })) })
}

function ready(frame = document.querySelector('iframe')!, origin = window.location.origin): void {
  message(frame.contentWindow, origin, { type: 'threadharbor:embed-ready' })
}

describe('中心与直连入口', () => {
  const path = '/h/beta/?switch=one%2Bshot'
  const center = 'https://center.example:8443'
  const handler = (centralBaseUrl?: string): Handler => url => url === CENTRAL_NODES_PATH
    ? reply({ ...NODES_BODY, centralBaseUrl }) : reply({ path })

  it('已通过中心打开：同源 /h/ 地址保留相对路径与授权的原始编码', async () => {
    window.history.replaceState({}, '', '/h/alpha/')
    const { container, root } = await mount({ handler: handler(`${window.location.origin}/`) })
    await select(container, 2)
    expect(document.querySelector('iframe')?.getAttribute('src')).toBe(`${path}&embed=1`)
    expect(window.location.pathname).toBe('/h/alpha/')
    await unmount(root)
  })

  it('直连节点：用中心 origin 而非本机地址；仅接受目标嵌框发出的就绪通知', async () => {
    const { container, root } = await mount({ handler: handler(`${center}/`) })
    await select(container, 2)
    const frame = document.querySelector('iframe')!
    expect(frame.getAttribute('src')).toBe(`${center}${path}&embed=1`)
    expect(window.location.pathname).toBe('/')
    const post = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {})
    frameEvent('load')
    expect(post).toHaveBeenCalledWith({ type: 'threadharbor:embed', headerHeight: 168 }, center)
    ready(frame, 'https://other.example')
    message(window, center, { type: 'threadharbor:embed-ready' })
    message(frame.contentWindow, center, 'threadharbor:frame-ready')
    message(frame.contentWindow, center, null)
    expect(frame.parentElement?.dataset.phase).toBe('loading')
    ready(frame, center)
    expect(frame.parentElement?.dataset.phase).toBe('ready')
    await unmount(root)
  })

  it.each([undefined, 'javascript:alert(1)', 'invalid'])('直连时中心地址缺失或无效（%s）：保留相对路径并诊断失败', async value => {
    const { container, root } = await mount({ handler: handler(value) })
    await select(container, 2)
    expect(document.querySelector('iframe')?.getAttribute('src')).toBe(`${path}&embed=1`)
    frameEvent('error')
    expect(text(document.querySelector('[role="alert"]'))).toContain('centralBaseUrl')
    click(document.body, '[role="alert"] button')
    expect(text(trigger(container))).toContain(t('hostRow.triggerLabel'))
    await unmount(root)
  })

  it('跨源只收到 load，不误把登录错误当作成功，超时仍可返回', async () => {
    vi.useFakeTimers()
    const { container, root } = await mount({ handler: handler(center) })
    await select(container, 2)
    frameEvent('load')
    act(() => { vi.advanceTimersByTime(FRAME_TIMEOUT_MS) })
    expect(text(document.querySelector('[role="alert"]'))).toContain('跨站登录')
    click(document.body, '[role="alert"] button')
    expect(document.querySelector('[role="alert"]')).toBeNull()
    await unmount(root)
  })
})

describe('外层壳与嵌框', () => {
  it.each(['error', 'timeout', 'load-only', 'embed-error'])('加载失败（%s）仍能打开主机行，一键回本机无需再申请', async reason => {
    vi.useFakeTimers()
    const { container, root, calls } = await mount({ handler: switchHandler() })
    await select(container, 2)
    if (reason === 'error') frameEvent('error')
    else if (reason === 'embed-error') {
      message(document.querySelector('iframe')!.contentWindow, window.location.origin,
        { type: 'threadharbor:embed-error', message: 'failed' })
    } else {
      if (reason === 'load-only') frameEvent('load')
      act(() => { vi.advanceTimersByTime(FRAME_TIMEOUT_MS - 1) })
      expect(document.querySelector('iframe')?.parentElement?.dataset.phase).toBe('loading')
      act(() => { vi.advanceTimersByTime(1) })
    }
    expect(text(document.querySelector('[role="alert"] button'))).toBe('回到 alpha')
    click(container, hostButton)
    await flush()
    expect(text(rows(container)[1]!)).toContain('gpu-server')
    click(document.body, '[role="alert"] button')
    expect(document.querySelector('iframe, [role="alert"]')).toBeNull()
    expect(text(trigger(container))).toContain(t('hostRow.triggerLabel'))
    expect(calls.filter(call => call.url === CENTRAL_SWITCH_PATH)).toHaveLength(1)
    await unmount(root)
  })

  it('切换两台远程主机，菜单返回重新取授权；收到就绪通知后取消超时并停止重发', async () => {
    vi.useFakeTimers()
    const { container, root } = await mount({ handler: switchHandler() })
    await select(container, 2)
    const first = document.querySelector('iframe')!
    // Cold tunnel startup on a real node took 32s, well past the grant request timeout.
    act(() => { vi.advanceTimersByTime(32_000) })
    expect(document.querySelector('iframe')).toBe(first)
    const post = vi.spyOn(first.contentWindow!, 'postMessage').mockImplementation(() => {})
    frameEvent('load')
    act(() => { vi.advanceTimersByTime(1000) })
    expect(post).toHaveBeenCalledTimes(2)
    ready()
    post.mockClear()
    act(() => { vi.advanceTimersByTime(FRAME_TIMEOUT_MS) })
    expect(post).not.toHaveBeenCalled()
    expect(document.querySelector('iframe')).toBe(first)
    await select(container, 3)
    expect(document.querySelectorAll('iframe')).toHaveLength(1)
    expect(document.querySelector('iframe')?.getAttribute('src')).toBe('/h/gamma/?switch=2&embed=1')
    expect(sessionStorage.getItem(PREVIOUS_HOST_KEY)).toBe('beta')
    ready(first)
    expect(document.querySelector('iframe')?.parentElement?.dataset.phase).toBe('loading')
    ready()
    click(container, hostButton)
    await flush()
    expect(text(rows(container).at(-1)!)).toBe('返回上一台')
    click(container, item(4))
    await flush()
    expect(document.querySelector('iframe')?.getAttribute('src')).toBe('/h/beta/?switch=3&embed=1')
    expect(sessionStorage.getItem(PREVIOUS_HOST_KEY)).toBe('gamma')
    await unmount(root)
    expect(document.querySelector('iframe')).toBeNull()
  })

  it('同源握手不访问嵌框文档；下一次加载报错可重新申请回上一台', async () => {
    const { container, root } = await mount({ handler: switchHandler() })
    await select(container, 2)
    const frame = document.querySelector('iframe')!
    const access = vi.spyOn(frame, 'contentDocument', 'get').mockImplementation(() => { throw new Error('denied') })
    frameEvent('load')
    ready()
    expect(access).not.toHaveBeenCalled()
    expect(document.querySelector('iframe')?.parentElement?.dataset.phase).toBe('ready')
    await select(container, 3)
    frameEvent('error')
    expect(text(document.querySelector('[role="alert"] button'))).toBe('回到 beta')
    click(document.body, '[role="alert"] button')
    await flush()
    expect(document.querySelector('iframe')?.getAttribute('src')).toBe('/h/beta/?switch=3&embed=1')
    frameEvent('error')
    expect(text(document.querySelector('[role="alert"] button'))).toBe('回到 alpha')
    await unmount(root)
  })

  it('重新挂载时读回上一台，不能把外部地址当成切换结果', async () => {
    sessionStorage.setItem(PREVIOUS_HOST_KEY, 'beta')
    const { container, root, calls } = await mount({ handler: url => url === CENTRAL_NODES_PATH
      ? reply(NODES_BODY) : reply({ path: 'https://invalid.example/h/beta/?switch=1' }) })
    await select(container, 4)
    expect(calls.at(-1)?.init?.body).toBe(JSON.stringify({ nodeId: 'beta' }))
    expect(text(container.querySelector('[role="status"]'))).toBe(t('hostRow.switchFailed'))
    expect(document.querySelector('iframe')).toBeNull()
    await unmount(root)
  })

  it('切换申请仍在 15 秒后提示失败，不等嵌框的冷启动时限', async () => {
    vi.useFakeTimers()
    const { container, root } = await mount({ handler: url =>
      url === CENTRAL_NODES_PATH ? reply(NODES_BODY) : new Promise<FakeResponse>(() => {}),
    })
    await select(container, 2)
    act(() => { vi.advanceTimersByTime(15_000) })
    expect(text(container.querySelector('[role="status"]'))).toBe(t('hostRow.switchFailed'))
    expect(document.querySelector('iframe')).toBeNull()
    await unmount(root)
  })

  it('放弃慢请求后，迟到的授权不能覆盖新选择', async () => {
    const slow = Promise.withResolvers<FakeResponse>()
    const handler = switchHandler()
    const { container, root } = await mount({ handler: (url, init) =>
      url === CENTRAL_SWITCH_PATH && String(init?.body).includes('beta') ? slow.promise : handler(url, init),
    })
    await select(container, 2)
    click(container, item(3))
    await flush()
    slow.resolve(reply({ path: '/h/beta/?switch=late' }))
    await flush()
    expect(document.querySelector('iframe')?.getAttribute('src')).toBe('/h/gamma/?switch=1&embed=1')
    await unmount(root)
  })

  it('中心配置变化后，继续用新 origin 校验消息和发送布局', async () => {
    let origin = 'https://one.example'
    const { container, root } = await mount({ handler: url => url === CENTRAL_NODES_PATH
      ? reply({ ...NODES_BODY, centralBaseUrl: origin }) : reply({ path: '/h/beta/?switch=once' }) })
    await select(container, 2)
    const frame = document.querySelector('iframe')!
    const post = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {})
    frameEvent('load')
    expect(post).toHaveBeenLastCalledWith({ type: 'threadharbor:embed', headerHeight: 168 }, origin)
    ready(frame, origin)
    expect(frame.parentElement?.dataset.phase).toBe('ready')
    origin = 'https://two.example'
    click(container, hostButton)
    await flush()
    expect(post).toHaveBeenLastCalledWith({ type: 'threadharbor:embed', headerHeight: 168 }, origin)
    ready(frame, 'https://one.example')
    expect(frame.parentElement?.dataset.phase).toBe('loading')
    await unmount(root)
  })
})

async function mountSidebar(centralBaseUrl?: string) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const startSession = vi.fn()
  const handler = switchHandler()
  const { fetchImpl, calls } = makeFetch((url, init) => url === CENTRAL_NODES_PATH
    ? reply({ ...NODES_BODY, centralBaseUrl }) : handler(url, init))
  vi.stubGlobal('fetch', fetchImpl)
  const props = {
    t, collapsed: false, width: 284, drawer: false, animating: false, startSession,
    toggleSidebar: vi.fn(), selectPanel: vi.fn(), setPinned: vi.fn(), trackEntryClick: vi.fn(),
    // 面板行由注册面过滤后送来（那四个入口已经搬去右侧边栏）；这里给一行，
    // 好区分「展开态有面板区」与「看远端 / 嵌入态没有」。
    usePanels: () => [{ id: 'plugins', label: 'Plugins' }],
    useEntryPins: () => [], useEntryActions: () => false,
    usePanelInfo: () => false, useShortcuts: () => undefined,
    renderSlot: (name: string) => createElement('span', { 'data-slot': name }),
    renderFactorySlot: () => null,
  } as unknown as Parameters<typeof ForkSidebar>[0]
  await act(async () => { root.render(createElement(ForkSidebar, props)) })
  return { container, root, startSession, calls }
}

describe('ForkSidebar', () => {
  it('embed=1 只有工作区与设置，不重复渲染品牌、新会话、主机或面板行', async () => {
    window.history.replaceState({}, '', '/h/beta/?embed=1')
    const { container, root, calls } = await mountSidebar()
    expect(container.querySelector('[data-threadharbor-header], button, nav')).toBeNull()
    expect(Array.from(container.querySelectorAll('[data-slot]'), el => el.getAttribute('data-slot')))
      .toEqual(['threadharbor.sidebar.sessionTree', 'sidebar.settings'])
    expect(calls).toHaveLength(0)
    expect(container.querySelector<HTMLElement>('[data-threadharbor-sidebar]')?.style.paddingTop).toBe('168px')
    await unmount(root)
  })

  it.each([window.location.origin, 'http://127.0.0.1:3091'])('URL 模式渲染后只向直接父窗口 %s 回一次 ready', async origin => {
    window.history.replaceState({}, '', '/h/beta/?embed=1')
    const parent = { postMessage: vi.fn() } as unknown as Window
    vi.spyOn(window, 'parent', 'get').mockReturnValue(parent)
    vi.spyOn(document, 'referrer', 'get').mockReturnValue(`${origin}/`)
    const { container, root } = await mountSidebar()
    expect(parent.postMessage).toHaveBeenCalledWith({ type: 'threadharbor:embed-ready' }, origin)
    const sidebar = container.querySelector<HTMLElement>('[data-threadharbor-sidebar]')!
    message(parent, origin, { type: 'threadharbor:embed', headerHeight: 281 })
    expect(sidebar.style.paddingTop).toBe('281px')
    message(parent, origin, { type: 'threadharbor:embed', headerHeight: 168 })
    expect(sidebar.style.paddingTop).toBe('168px')
    expect(parent.postMessage).toHaveBeenCalledOnce()
    await unmount(root)
  })

  it('URL 参数和 referrer 缺失时只能由可信父窗口发送有效高度进入嵌入模式', async () => {
    const origin = 'http://127.0.0.1:3091'
    const parent = { postMessage: vi.fn() } as unknown as Window
    vi.spyOn(window, 'parent', 'get').mockReturnValue(parent)
    const { container, root } = await mountSidebar()
    const layout = { type: 'threadharbor:embed', headerHeight: 210 }
    message(window, origin, layout)
    message(parent, 'https://127.0.0.1.invalid', layout)
    message(parent, 'null', layout)
    for (const headerHeight of [NaN, -1, Infinity, '20px', null]) message(parent, origin, { ...layout, headerHeight })
    expect(parent.postMessage).not.toHaveBeenCalled()
    // 品牌行与新会话长条按钮已去掉（2026-12-18）：非嵌入态与嵌入态的区别
    // 改看底部的设置座位——嵌入态只剩工作区与设置。
    expect(container.querySelector('[data-slot="sidebar.footer.action"]')).not.toBeNull()
    message(parent, origin, layout)
    expect(container.querySelector('button, nav, [data-threadharbor-header]')).toBeNull()
    expect(container.querySelector<HTMLElement>('[data-threadharbor-sidebar]')?.style.paddingTop).toBe('210px')
    expect(Array.from(container.querySelectorAll('[data-slot]'), el => el.getAttribute('data-slot')))
      .toEqual(['threadharbor.sidebar.sessionTree', 'sidebar.settings'])
    expect(parent.postMessage).toHaveBeenCalledWith({ type: 'threadharbor:embed-ready' }, origin)
    message(parent, 'http://127.0.0.1:3001', { ...layout, headerHeight: 10 })
    expect(container.querySelector<HTMLElement>('[data-threadharbor-sidebar]')?.style.paddingTop).toBe('210px')
    await unmount(root)
  })

  it.each([window.location.origin, 'https://center.example:8443'])('外层只保留主机行，向 %s 同步高度，返回本机恢复原槽位', async origin => {
    const disconnect = vi.fn()
    let resize: () => void
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resize = callback }
      observe() {}
      disconnect = disconnect
    })
    const { container, root } = await mountSidebar(origin)
    const localSlots = 'nav, [data-slot="threadharbor.sidebar.sessionTree"], [data-slot="sidebar.settings"], [data-slot="sidebar.footer.action"]'
    expect(container.querySelectorAll(localSlots)).toHaveLength(4)
    await select(container, 2)
    expect(container.querySelectorAll(localSlots)).toHaveLength(0)
    // 品牌行整块去掉了：看别人的主机时，外层只剩主机行。
    expect(container.querySelector('[data-slot="sidebar.brand.mark"]')).toBeNull()
    // 新建会话的按钮整块去掉了，没有远端例外。
    expect(container.querySelector('button[data-threadharbor-header]')).toBeNull()
    const frame = document.querySelector('iframe')!
    const remote = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {})
    const shell = container.querySelector<HTMLElement>('[data-threadharbor-shell]')!
    const rect = vi.spyOn(shell, 'getBoundingClientRect').mockReturnValue({ bottom: 180.5 } as DOMRect)
    ready(frame, origin)
    expect(remote).toHaveBeenLastCalledWith({ type: 'threadharbor:embed', headerHeight: 181 }, origin)
    rect.mockReturnValue({ bottom: 281 } as DOMRect)
    resize!()
    expect(remote).toHaveBeenLastCalledWith({ type: 'threadharbor:embed', headerHeight: 281 }, origin)
    await select(container, 1)
    expect(disconnect).toHaveBeenCalled()
    // 回到本机：左栏恢复，但新会话按钮按用户要求整块去掉了（新建会话仍可走
    // 快捷键与工作区列表里的新建入口）。
    expect(container.querySelector('button[data-threadharbor-header]')).toBeNull()
    expect(container.querySelectorAll(localSlots)).toHaveLength(4)
    expect(document.querySelector('iframe')).toBeNull()
    await unmount(root)
  })
})

describe('主机行：本机改名', () => {
  function renameOpenButton(container: HTMLElement): HTMLElement {
    const button = Array.from(container.querySelectorAll('button'))
      .find(candidate => candidate.textContent === t('hostRow.rename.open'))
    if (button === undefined) throw new Error('rename button not found')
    return button
  }

  function renameInput(container: HTMLElement): HTMLInputElement {
    const input = container.querySelector<HTMLInputElement>(`input[aria-label="${t('hostRow.rename.label')}"]`)
    if (input === null) throw new Error('rename input not found')
    return input
  }

  function typeTitle(container: HTMLElement, value: string): void {
    const input = renameInput(container)
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    act(() => {
      setter?.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  function submitTitle(container: HTMLElement): void {
    const form = container.querySelector('form')
    if (form === null) throw new Error('rename form not found')
    act(() => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
  }

  it('展开后可从本机行改名：POST 本机标题接口、刷新名单看到新名字，按钮仍是「多主机管理」', async () => {
    let title = 'MacBook Pro（办公室）'
    const handler: Handler = (url, init) => {
      if (url === CENTRAL_NODES_PATH) {
        return reply({
          ...NODES_BODY,
          nodes: NODES_BODY.nodes.map(node => node.nodeId === 'alpha' ? { ...node, title } : node),
        })
      }
      if (url === CENTRAL_TITLE_PATH) {
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init?.body)) as { title: string }
          title = body.title
          return reply({ title, synced: true })
        }
        return reply({ title, nodeId: 'alpha' })
      }
      throw new Error(`unexpected url ${url}`)
    }
    const { container, root, calls } = await mount({ handler })
    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()

    act(() => { renameOpenButton(container).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    await flush()
    expect(renameInput(container).value).toBe('MacBook Pro（办公室）')
    typeTitle(container, '  新本机名  ')
    submitTitle(container)
    await flush()

    const post = calls.find(call => call.url === CENTRAL_TITLE_PATH && call.init?.method === 'POST')
    expect(post).toBeDefined()
    expect(JSON.parse(String(post?.init?.body))).toEqual({ title: '新本机名' })
    expect(container.querySelector('form')).toBeNull()
    expect(text(container.querySelector('[role="status"]'))).toBe(t('hostRow.rename.savedSynced'))
    expect(calls.filter(call => call.url === CENTRAL_NODES_PATH)).toHaveLength(3)
    expect(rows(container).map(row => rowName(row))[0]).toBe('新本机名')
    expect(text(trigger(container))).toContain(t('hostRow.triggerLabel'))
    await unmount(root)
  })

  it('名称非法时不发请求，就地提示规则', async () => {
    const handler: Handler = (url, init) => {
      if (url === CENTRAL_NODES_PATH) return reply(NODES_BODY)
      if (url === CENTRAL_TITLE_PATH && init?.method !== 'POST') return reply({ title: 'MacBook Pro（办公室）', nodeId: 'alpha' })
      throw new Error(`unexpected url ${url}`)
    }
    const { container, root, calls } = await mount({ handler })
    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()
    act(() => { renameOpenButton(container).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    await flush()

    typeTitle(container, 'a'.repeat(65))
    submitTitle(container)
    await flush()
    expect(calls.some(call => call.url === CENTRAL_TITLE_PATH && call.init?.method === 'POST')).toBe(false)
    expect(text(container.querySelector('[role="alert"]'))).toBe(t('hostRow.rename.invalid'))

    typeTitle(container, 'bad\u0007name')
    submitTitle(container)
    await flush()
    expect(calls.some(call => call.url === CENTRAL_TITLE_PATH && call.init?.method === 'POST')).toBe(false)
    expect(text(container.querySelector('[role="alert"]'))).toBe(t('hostRow.rename.invalid'))
    await unmount(root)
  })

  it('宿主拒绝保存时留在编辑态并给出失败提示', async () => {
    const handler: Handler = (url, init) => {
      if (url === CENTRAL_NODES_PATH) return reply(NODES_BODY)
      if (url === CENTRAL_TITLE_PATH) {
        return init?.method === 'POST'
          ? reply({ error: 'title-invalid' }, 400)
          : reply({ title: 'MacBook Pro（办公室）', nodeId: 'alpha' })
      }
      throw new Error(`unexpected url ${url}`)
    }
    const { container, root } = await mount({ handler })
    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()
    act(() => { renameOpenButton(container).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    await flush()
    typeTitle(container, 'bad')
    submitTitle(container)
    await flush()
    expect(container.querySelector('form')).not.toBeNull()
    expect(text(container.querySelector('[role="alert"]'))).toBe(t('hostRow.rename.invalid'))
    await unmount(root)
  })

  it('宿主 5xx 时留在编辑态并提示保存失败', async () => {
    const handler: Handler = (url, init) => {
      if (url === CENTRAL_NODES_PATH) return reply(NODES_BODY)
      if (url === CENTRAL_TITLE_PATH) {
        return init?.method === 'POST'
          ? reply({ error: 'settings-write-failed' }, 503)
          : reply({ title: 'MacBook Pro（办公室）', nodeId: 'alpha' })
      }
      throw new Error(`unexpected url ${url}`)
    }
    const { container, root } = await mount({ handler })
    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()
    act(() => { renameOpenButton(container).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    await flush()
    typeTitle(container, '新名字')
    submitTitle(container)
    await flush()
    expect(container.querySelector('form')).not.toBeNull()
    expect(text(container.querySelector('[role="alert"]'))).toBe(t('hostRow.rename.failed'))
    await unmount(root)
  })

  it('观察者：占位行显示 host-store 本机名称；预填当前名称，保存 synced=false 后行内名称立即更新并留提示', async () => {
    const observerNodes = {
      pageNodeId: 'desktop',
      nodes: NODES_BODY.nodes,
    }
    let hostTitle = '桌面-改名测试'
    let saved = ''
    const handler: Handler = (url, init) => {
      if (url === CENTRAL_NODES_PATH) return reply(observerNodes)
      if (url === CENTRAL_TITLE_PATH) {
        if (init?.method === 'POST') {
          saved = (JSON.parse(String(init.body)) as { title: string }).title
          hostTitle = saved
          return reply({ title: saved, synced: false })
        }
        return reply({ title: hostTitle, nodeId: 'desktop' })
      }
      throw new Error(`unexpected url ${url}`)
    }
    const { container, root, calls } = await mount({ handler })
    await flush()
    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()
    expect(text(rows(container)[0] ?? null)).toBe(t('hostRow.selfWithName', { name: '桌面-改名测试' }))
    act(() => { renameOpenButton(container).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    await flush()

    expect(renameInput(container).value).toBe('桌面-改名测试')
    typeTitle(container, '桌面-改名测试2')
    submitTitle(container)
    await flush()

    expect(saved).toBe('桌面-改名测试2')
    expect(container.querySelector('form')).toBeNull()
    expect(text(container.querySelector('[role="status"]'))).toBe(t('hostRow.rename.savedPending'))
    expect(text(rows(container)[0] ?? null)).toBe(t('hostRow.selfWithName', { name: '桌面-改名测试2' }))
    expect(calls.filter(call => call.url === CENTRAL_NODES_PATH)).toHaveLength(3)
    expect(text(trigger(container))).toContain(t('hostRow.triggerLabel'))
    await unmount(root)
  })

  it('host-store 没有 title 时占位行与预填都回退 nodeId', async () => {
    const observerNodes = { pageNodeId: 'desktop', nodes: NODES_BODY.nodes }
    const handler: Handler = (url, init) => {
      if (url === CENTRAL_NODES_PATH) return reply(observerNodes)
      if (url === CENTRAL_TITLE_PATH) {
        return init?.method === 'POST' ? reply({ title: 'x', synced: false }) : reply({ title: '', nodeId: 'desktop' })
      }
      throw new Error(`unexpected url ${url}`)
    }
    const { container, root } = await mount({ handler })
    await flush()
    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()
    expect(text(rows(container)[0] ?? null)).toBe(t('hostRow.selfWithName', { name: 'desktop' }))
    act(() => { renameOpenButton(container).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    await flush()
    expect(renameInput(container).value).toBe('desktop')
    await unmount(root)
  })
})

describe('主机行：同机去重（machineId）', () => {
  it('观察者页隐藏所有同机已登记节点（离线/隧道未通也隐藏），远端多节点不合并；点本机行打开 online 优先的同机节点页', async () => {
    const body = {
      pageNodeId: 'desktop',
      selfMachineId: 'self-fp',
      nodes: [
        { nodeId: 'bridge1-off', title: 'bridge1-off', online: false, tunnelUp: false, lastHeartbeatAt: 1, machineId: 'self-fp' },
        { nodeId: 'bridge1', title: 'bridge1', online: true, tunnelUp: true, lastHeartbeatAt: 3, machineId: 'self-fp' },
        { nodeId: 'bridge1-down', title: 'bridge1-down', online: true, tunnelUp: false, lastHeartbeatAt: 2, machineId: 'self-fp' },
        { nodeId: 'macmini', title: 'macmini', online: true, tunnelUp: true, lastHeartbeatAt: 4, machineId: 'other-fp' },
        { nodeId: 'tencent03', title: 'tencent03', online: true, tunnelUp: true, lastHeartbeatAt: 5, machineId: 'other-fp' },
      ],
    }
    const handler: Handler = (url, init) => {
      if (url === CENTRAL_NODES_PATH) return reply(body)
      if (url === CENTRAL_TITLE_PATH) return reply({ title: 'good-m5', nodeId: 'desktop' })
      if (url === CENTRAL_SWITCH_PATH) {
        const requested = JSON.parse(String(init?.body)) as { nodeId: string }
        return reply({ path: `/h/${requested.nodeId}/?switch=swap` })
      }
      throw new Error(`unexpected url ${url}`)
    }
    const { container, root, calls } = await mount({ handler })
    await flush()
    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()

    expect(rows(container).map(row => rowName(row))).toEqual([
      t('hostRow.selfWithName', { name: 'good-m5' }),
      'macmini',
      'tencent03',
    ])

    act(() => { rows(container)[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    await flush()
    const switched = calls.find(call => call.url === CENTRAL_SWITCH_PATH)
    expect(JSON.parse(String(switched?.init?.body))).toEqual({ nodeId: 'bridge1' })
    expect(document.querySelector('iframe')?.getAttribute('src')).toBe('/h/bridge1/?switch=swap&embed=1')
    await unmount(root)
  })

  it('已登记节点页保留当前节点行、隐藏同机其它节点；远端同机多节点仍分别显示', async () => {
    const body = {
      pageNodeId: 'bridge1',
      selfMachineId: 'self-fp',
      nodes: [
        { nodeId: 'bridge1', title: 'bridge1', online: true, tunnelUp: true, lastHeartbeatAt: 1, machineId: 'self-fp' },
        { nodeId: 'bridge1-old', title: 'bridge1-old', online: false, tunnelUp: false, lastHeartbeatAt: 2, machineId: 'self-fp' },
        { nodeId: 'bridge1-down', title: 'bridge1-down', online: true, tunnelUp: false, lastHeartbeatAt: 3, machineId: 'self-fp' },
        { nodeId: 'macmini', title: 'macmini', online: true, tunnelUp: true, lastHeartbeatAt: 4, machineId: 'other-fp' },
        { nodeId: 'macmini-2', title: 'macmini-2', online: true, tunnelUp: true, lastHeartbeatAt: 5, machineId: 'other-fp' },
      ],
    }
    const handler: Handler = (url) => {
      if (url === CENTRAL_NODES_PATH) return reply(body)
      throw new Error(`unexpected url ${url}`)
    }
    const { container, root } = await mount({ handler })
    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()

    expect(rows(container).map(row => rowName(row))).toEqual(['bridge1', 'macmini', 'macmini-2'])
    const current = rows(container).filter(row => row.getAttribute('data-current') === 'true')
    expect(current).toHaveLength(1)
    expect(rowName(current[0]!)).toBe('bridge1')
    expect(text(current[0]!)).toContain(t('hostRow.selfTag'))
    await unmount(root)
  })

  it('旧节点/旧中心没有 machineId 字段时不去重（向后兼容）', async () => {
    const body = {
      pageNodeId: 'desktop',
      selfMachineId: 'self-fp',
      nodes: [
        { nodeId: 'bridge1', title: 'bridge1', online: true, tunnelUp: true, lastHeartbeatAt: 1 },
        { nodeId: 'macmini', title: 'macmini', online: true, tunnelUp: true, lastHeartbeatAt: 2 },
      ],
    }
    const handler: Handler = (url) => {
      if (url === CENTRAL_NODES_PATH) return reply(body)
      if (url === CENTRAL_TITLE_PATH) return reply({ title: '', nodeId: 'desktop' })
      throw new Error(`unexpected url ${url}`)
    }
    const { container, root } = await mount({ handler })
    await flush()
    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()
    expect(rows(container).map(row => rowName(row))).toEqual([
      t('hostRow.selfWithName', { name: 'desktop' }),
      'bridge1',
      'macmini',
    ])
    await unmount(root)
  })
})

describe('本机行退出与慢加载', () => {
  const observerBody = {
    pageNodeId: 'desktop',
    selfMachineId: 'self-fp',
    nodes: [
      { nodeId: 'bridge1', title: 'bridge1', online: true, tunnelUp: true, lastHeartbeatAt: 1, machineId: 'self-fp' },
      { nodeId: 'macmini', title: 'macmini', online: true, tunnelUp: true, lastHeartbeatAt: 2, machineId: 'other-fp' },
    ],
  }
  const observerHandler: Handler = (url, init) => {
    if (url === CENTRAL_NODES_PATH) return reply(observerBody)
    if (url === CENTRAL_TITLE_PATH) return reply({ title: 'good-m5', nodeId: 'desktop' })
    if (url === CENTRAL_SWITCH_PATH) {
      const requested = JSON.parse(String(init?.body)) as { nodeId: string }
      return reply({ path: `/h/${requested.nodeId}/?switch=swap` })
    }
    throw new Error(`unexpected url ${url}`)
  }

  it('首页点本机行打开 bridge1 节点页；frame 内（加载中）点本机行不发 switch、立即卸载 iframe 并清掉超时计时器', async () => {
    vi.useFakeTimers()
    const { container, root, calls } = await mount({ handler: observerHandler })
    await flush()
    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()
    const localLabel = t('hostRow.selfWithName', { name: 'good-m5' })
    expect(rows(container).map(rowName)).toEqual([localLabel, 'macmini'])

    // 首页：本机占位行打开同机节点页（bridge1）。
    act(() => { rows(container)[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    await flush()
    const switches = (): Array<{ url: string; init: RequestInit | undefined }> =>
      calls.filter(call => call.url === CENTRAL_SWITCH_PATH)
    expect(switches()).toHaveLength(1)
    expect(JSON.parse(String(switches()[0]!.init?.body))).toEqual({ nodeId: 'bridge1' })
    expect(document.querySelector('iframe')?.getAttribute('src')).toBe('/h/bridge1/?switch=swap&embed=1')
    expect(document.querySelector('iframe')?.parentElement?.dataset.phase).toBe('loading')

    // frame 内（仍在加载）：点本机行直接退出，不再 POST switch，也不新建 iframe。
    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()
    const localRow = rows(container).find(row => rowName(row) === localLabel)!
    act(() => { localRow.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    await flush()
    expect(switches()).toHaveLength(1)
    expect(document.querySelector('iframe')).toBeNull()
    expect(document.querySelector('[role="alert"]')).toBeNull()

    // 已卸载的 HostFrame 不再触发旧计时器失败。
    act(() => { vi.advanceTimersByTime(FRAME_TIMEOUT_MS) })
    expect(document.querySelector('iframe, [role="alert"]')).toBeNull()
    await unmount(root)
  })

  it('慢加载：显示次要提示，60s 仍在加载，120s 才超时失败', async () => {
    expect(FRAME_TIMEOUT_MS).toBe(120_000)
    vi.useFakeTimers()
    const { container, root } = await mount({ handler: switchHandler() })
    await select(container, 2)
    const status = document.querySelector('[role="status"]')!
    expect(text(status)).toContain(t('hostRow.loading', { nodeId: 'beta' }))
    expect(text(status)).toContain(t('hostRow.loadingSlow'))

    act(() => { vi.advanceTimersByTime(60_000) })
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(document.querySelector('iframe')?.parentElement?.dataset.phase).toBe('loading')

    act(() => { vi.advanceTimersByTime(60_000) })
    expect(text(document.querySelector('[role="alert"]'))).toContain(t('hostRow.loadFailed', { nodeId: 'beta' }))
    await unmount(root)
  })
})

describe('主机行：端口模式（webMode=port）', () => {
  const PORT_BODY = {
    pageNodeId: 'alpha',
    webMode: 'port',
    centralBaseUrl: 'https://dsh.agentlab.fun',
    nodes: [
      { nodeId: 'alpha', title: 'alpha', online: true, tunnelUp: true, lastHeartbeatAt: 1, webPort: 29_915 },
      { nodeId: 'beta', title: 'gpu-server-01', online: true, tunnelUp: true, lastHeartbeatAt: 2, webPort: 29_519 },
      { nodeId: 'gamma', title: 'dev-box', online: false, tunnelUp: false, lastHeartbeatAt: null },
    ],
  }
  const handlerWith = (switchReply: unknown, body: unknown = PORT_BODY): Handler => url =>
    url === CENTRAL_NODES_PATH ? reply(body) : reply(switchReply)

  it('校验通过：iframe 用节点端口 url，布局与就绪握手发给 iframe 自己的 origin', async () => {
    const { container, root } = await mount({
      handler: handlerWith({ url: 'https://dsh.agentlab.fun:29519/?switch=one-shot' }),
    })
    await select(container, 2)
    const iframe = document.querySelector('iframe')!
    expect(iframe.getAttribute('src')).toBe('https://dsh.agentlab.fun:29519/?switch=one-shot&embed=1')
    const post = vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation(() => {})
    frameEvent('load')
    expect(post).toHaveBeenCalledWith(
      { type: 'threadharbor:embed', headerHeight: 168 }, 'https://dsh.agentlab.fun:29519',
    )
    ready(iframe, 'https://dsh.agentlab.fun')
    expect(iframe.parentElement?.dataset.phase).toBe('loading')
    ready(iframe, 'https://dsh.agentlab.fun:29519')
    expect(iframe.parentElement?.dataset.phase).toBe('ready')
    await unmount(root)
  })

  it.each([
    ['不同 hostname', 'https://evil.example:29519/?switch=one-shot'],
    ['端口与目标行 webPort 不符', 'https://dsh.agentlab.fun:29915/?switch=one-shot'],
    ['非根路径', 'https://dsh.agentlab.fun:29519/h/beta/?switch=one-shot'],
    ['带有额外查询参数', 'https://dsh.agentlab.fun:29519/?switch=one-shot&next=%2F'],
    ['缺少 switch 参数', 'https://dsh.agentlab.fun:29519/?embed=1'],
    ['重复 switch 参数', 'https://dsh.agentlab.fun:29519/?switch=a&switch=b'],
    ['非 http(s) 协议', 'javascript:alert(1)'],
    ['相对地址', '/h/beta/?switch=one-shot'],
    ['带 userinfo', 'https://user:pass@dsh.agentlab.fun:29519/?switch=one-shot'],
    ['只有用户名 userinfo', 'https://user@dsh.agentlab.fun:29519/?switch=one-shot'],
    ['协议与中心不一致（http）', 'http://dsh.agentlab.fun:29519/?switch=one-shot'],
  ])('拒绝不合规 url（%s）：不建 iframe 并提示失败', async (_label, url) => {
    const { container, root } = await mount({ handler: handlerWith({ url }) })
    await select(container, 2)
    expect(document.querySelector('iframe')).toBeNull()
    expect(text(container.querySelector('[role="status"]'))).toBe(t('hostRow.switchFailed'))
    await unmount(root)
  })

  it.each([
    ['目标行缺 webPort', {
      ...PORT_BODY,
      nodes: PORT_BODY.nodes.map(node => node.nodeId === 'beta' ? { ...node, webPort: undefined } : node),
    }],
    ['缺 centralBaseUrl', { ...PORT_BODY, centralBaseUrl: undefined }],
  ])('缺校验依据（%s）：不信任 url，提示失败', async (_label, body) => {
    const { container, root } = await mount({
      handler: handlerWith({ url: 'https://dsh.agentlab.fun:29519/?switch=one-shot' }, body),
    })
    await select(container, 2)
    expect(document.querySelector('iframe')).toBeNull()
    expect(text(container.querySelector('[role="status"]'))).toBe(t('hostRow.switchFailed'))
    await unmount(root)
  })

  it('port 模式收到旧式 path 应答：拒绝，不建 iframe', async () => {
    const { container, root } = await mount({
      handler: handlerWith({ path: '/h/beta/?switch=one-shot' }),
    })
    await select(container, 2)
    expect(document.querySelector('iframe')).toBeNull()
    expect(text(container.querySelector('[role="status"]'))).toBe(t('hostRow.switchFailed'))
    await unmount(root)
  })

  it('path 模式显式声明 webMode=path：仍按原 /h/ 逻辑建 iframe', async () => {
    const body = { ...PORT_BODY, webMode: 'path' }
    const { container, root } = await mount({
      handler: handlerWith({ path: '/h/beta/?switch=one-shot' }, body),
    })
    await select(container, 2)
    expect(document.querySelector('iframe')?.getAttribute('src')).toBe(
      'https://dsh.agentlab.fun/h/beta/?switch=one-shot&embed=1',
    )
    await unmount(root)
  })
})
