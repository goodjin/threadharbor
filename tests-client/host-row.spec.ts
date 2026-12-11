/**
 * 主机行（src/sidebar-fork/HostRow.tsx）的行为覆盖：列表渲染、当前行标记、
 * 离线不可切、展开收起、切换成功/失败、接口失败保留旧列表。
 *
 * 网络全用假 fetch，导航注入一个记录器（不碰真的 location.assign），所以
 * 这几个场景不需要连任何服务、也不会把 jsdom 带到真实跳转上。
 *
 * @vitest-environment jsdom
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import {
  CENTRAL_NODES_PATH, CENTRAL_SWITCH_PATH, HostRow,
} from '../src/sidebar-fork/HostRow.tsx'
import type { HostRowProps } from '../src/sidebar-fork/HostRow.tsx'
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
  navigate: ReturnType<typeof vi.fn>
}

/** 等挂在 effect 里的异步加载落地（假 fetch 是微任务，几拍就够）。 */
async function flush(): Promise<void> {
  await act(async () => {
    for (let tick = 0; tick < 6; tick += 1) await Promise.resolve()
  })
}

async function mount(options: {
  handler: Handler
  navigate?: (url: string) => void
  wide?: boolean
}): Promise<Mounted> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const navigate = vi.fn(options.navigate ?? (() => {}))
  const { fetchImpl, calls } = makeFetch(options.handler)
  const props: HostRowProps = {
    t,
    wide: options.wide ?? true,
    fetchImpl,
    navigate: url => { navigate(url) },
  }
  await act(async () => {
    root.render(createElement(HostRow, props))
  })
  await flush()
  return { container, root, calls, navigate }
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
  Array.from(container.querySelectorAll<HTMLElement>(`[aria-label="${t('hostRow.listLabel')}"] button`))

afterEach(() => {
  document.body.innerHTML = ''
  window.history.replaceState({}, '', '/')
})

describe('主机行：列表与当前页标记', () => {
  it('折叠时只有一行：当前页显示名 + 在线点 + 展开箭头；展开后列出全部主机', async () => {
    const { container, root, calls } = await mount({ handler: () => reply(NODES_BODY) })

    // 折叠：列表不在 DOM 里，行上就是当前页的名字，点是一个绿色在线点。
    expect(rows(container)).toHaveLength(0)
    const collapsed = trigger(container)
    expect(text(collapsed)).toContain('MacBook Pro（办公室）')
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

  it('离线行不可切换：点了只给提示，不发切换请求', async () => {
    const { container, root, calls } = await mount({ handler: () => reply(NODES_BODY) })
    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()

    const offline = rows(container).find(row => text(row).includes('dev-box'))!
    expect(offline.getAttribute('data-offline')).toBe('true')
    expect(text(offline)).toContain(t('hostRow.offline'))

    click(container, `[aria-label="${t('hostRow.listLabel')}"] button:nth-child(3)`)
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
  it('点在线主机：POST 当前节点的同源切换接口，拿到 path 就导航过去', async () => {
    const handler: Handler = (url) => {
      if (url === CENTRAL_NODES_PATH) return reply(NODES_BODY)
      if (url === CENTRAL_SWITCH_PATH) return reply({ path: '/h/beta/?switch=one-shot' })
      throw new Error(`unexpected url ${url}`)
    }
    const { container, root, calls, navigate } = await mount({ handler })
    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()

    click(container, `[aria-label="${t('hostRow.listLabel')}"] button:nth-child(2)`)
    await flush()

    const post = calls.find(call => call.url === CENTRAL_SWITCH_PATH)
    expect(post).toBeDefined()
    expect(post?.init?.method).toBe('POST')
    expect(JSON.parse(String(post?.init?.body))).toEqual({ nodeId: 'beta' })
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(navigate).toHaveBeenCalledWith('/h/beta/?switch=one-shot')
    await unmount(root)
  })

  it('切换失败（非 2xx）：给可读提示，不导航', async () => {
    const handler: Handler = (url) => {
      if (url === CENTRAL_NODES_PATH) return reply(NODES_BODY)
      return reply({ error: 'bad-gateway' }, 502)
    }
    const { container, root, navigate } = await mount({ handler })
    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()

    click(container, `[aria-label="${t('hostRow.listLabel')}"] button:nth-child(2)`)
    await flush()

    expect(navigate).not.toHaveBeenCalled()
    expect(text(container.querySelector('[role="status"]'))).toBe(t('hostRow.switchFailed'))
    await unmount(root)
  })

  it('切换应答没有 path：同样不导航，给提示', async () => {
    const handler: Handler = (url) => {
      if (url === CENTRAL_NODES_PATH) return reply(NODES_BODY)
      return reply({ ok: true })
    }
    const { container, root, navigate } = await mount({ handler })
    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()

    click(container, `[aria-label="${t('hostRow.listLabel')}"] button:nth-child(2)`)
    await flush()

    expect(navigate).not.toHaveBeenCalled()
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
    expect(container.textContent).toContain('MacBook Pro（办公室）')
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

  it('一次都没拿到：只显示当前这一台，名字未知时用「本机」占位，不出现空白', async () => {
    window.history.replaceState({}, '', '/h/alpha/')
    const { container, root } = await mount({ handler: () => reply({ error: 'central-unreachable' }, 502) })

    expect(text(trigger(container))).toContain(t('hostRow.selfPlaceholder'))
    expect(trigger(container).getAttribute('aria-expanded')).toBe('false')
    expect(trigger(container).querySelector<HTMLElement>('[data-online]')?.dataset['online']).toBe('unknown')
    expect(container.textContent).toContain(t('hostRow.stale'))

    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()
    expect(rows(container)).toHaveLength(1)
    expect(text(rows(container)[0] ?? null)).toContain(t('hostRow.selfTag'))
    await unmount(root)
  })

  it('应答没有 pageNodeId 时，用地址栏 /h/<id>/ 判定当前页', async () => {
    window.history.replaceState({}, '', '/h/beta/')
    const body = { nodes: NODES_BODY.nodes }
    const { container, root } = await mount({ handler: () => reply(body) })
    click(container, `[aria-label="${t('hostRow.label')}"]`)
    await flush()

    expect(text(trigger(container))).toContain('gpu-server-01')
    const current = rows(container).filter(row => row.getAttribute('data-current') === 'true')
    expect(current).toHaveLength(1)
    expect(text(current[0] ?? null)).toContain(t('hostRow.selfTag'))
    await unmount(root)
  })
})
