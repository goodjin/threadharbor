/**
 * 左栏外壳（src/sidebar-fork/ForkSidebar.tsx）的渲染级行为。
 *
 * 用户决定（2026-12-18）：顶部品牌行整块去掉、「新会话」长条按钮与窄轨里的
 * 新会话图标都去掉、四个面板入口搬去右侧边栏。于是展开态的左栏只剩「多主机
 * 管理」一行；折叠后的 56px 窄轨只剩展开按钮。
 *
 * 快捷键（session.new）与工作区列表里的新建入口不由本外壳画：快捷键由宿主的
 * 服务处理，工作区列表是官方 `sidebar.workspaces` 座位里的东西，本外壳只负责
 * 把它渲染出来。所以这里能钉住的只有一件事——外壳自己不再画新建会话的控件。
 *
 * @vitest-environment jsdom
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { ForkSidebar } from '../src/sidebar-fork/ForkSidebar.tsx'
import { zh } from '../src/locales.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

/** 词典的中文读法（本仓源语言）。 */
function t(key: string, params?: Record<string, unknown>): string {
  return zh[key as keyof typeof zh]!.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))
}

type Mounted = {
  container: HTMLDivElement
  root: Root
  startSession: ReturnType<typeof vi.fn>
}

/** 把外壳挂起来；主机行要问主机名单，这里给它一份空的。 */
async function mount(options: { collapsed?: boolean } = {}): Promise<Mounted> {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const startSession = vi.fn()
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ pageNodeId: 'alpha', nodes: [] }),
  })))
  const props = {
    t,
    collapsed: options.collapsed ?? false,
    width: 284,
    startSession,
    toggleSidebar: vi.fn(),
    selectPanel: vi.fn(),
    // 面板行由注册面过滤后送来（那四个入口已经搬去右侧边栏）。
    usePanels: () => [],
    usePanelInfo: () => false,
    useShortcuts: () => undefined,
    renderSlot: (name: string) => createElement('span', { 'data-slot': name }),
  } as unknown as Parameters<typeof ForkSidebar>[0]
  await act(async () => { root.render(createElement(ForkSidebar, props)) })
  return { container, root, startSession }
}

/** 列里的按钮，按可访问名排出来——这一列该有什么，一眼能看全。 */
function buttonLabels(container: HTMLElement): Array<string | null> {
  const column = container.querySelector('[data-threadharbor-sidebar]')!
  return [...column.querySelectorAll('button')].map(button => button.getAttribute('aria-label'))
}

describe('左栏外壳的渲染', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('展开态：第一行是主机行，没有品牌行、没有新会话按钮、没有面板行', async () => {
    const { container, root, startSession } = await mount()
    const column = container.querySelector('[data-threadharbor-sidebar]')!
    // 品牌行整块去掉了：鱼标、品牌名、版本号都不在。
    expect(column.querySelector('[data-slot="sidebar.brand.mark"]')).toBeNull()
    expect(column.querySelector('[data-slot="sidebar.brand.name"]')).toBeNull()
    // 列里只有主机行与收起/展开按钮——新建会话的按钮没有了。
    expect(buttonLabels(container)).toEqual([t('hostRow.label'), t('toggle.collapse')])
    // 面板行过滤后为空，就不渲染面板区（不留空壳）。
    expect(column.querySelector('nav')).toBeNull()
    // 外壳不再碰新建会话：它手里没有开新会话的动作（槽位契约里还有这个
    // 属性，但外壳不再用它），新建只走快捷键与工作区列表里的入口。
    expect(startSession).not.toHaveBeenCalled()
    await act(async () => { root.unmount() })
  })

  it('折叠窄轨：只剩展开按钮，没有品牌、没有新会话图标', async () => {
    const { container, root } = await mount({ collapsed: true })
    const column = container.querySelector('[data-threadharbor-sidebar]')!
    expect(buttonLabels(container)).toEqual([t('toggle.open')])
    expect(column.querySelector('[data-slot="sidebar.brand.mark"]')).toBeNull()
    // 窄轨下工作区列表与设置都不渲染。
    expect(column.querySelector('[data-slot="sidebar.workspaces"]')).toBeNull()
    expect(column.querySelector('[data-slot="sidebar.settings"]')).toBeNull()
    await act(async () => { root.unmount() })
  })
})
