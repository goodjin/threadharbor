/**
 * 左栏外壳（src/sidebar-fork/ForkSidebar.tsx、ForkLeading.tsx）的渲染级行为。
 *
 * 外壳是官方 ui-sidebar 0.3.0-rc.2 `SidebarRoot` 的拷贝（文件头写了出处），
 * 这里钉住两件事：
 *
 * 1. threadharbor 自己的设计（用户决定 2026-12-18）：没有品牌行、没有「新会话」
 *    按钮，折叠后的窄轨只剩展开按钮，展开态第一行是主机行；
 * 2. 拷回来的官方行为在本仓照样成立：面板行经图标/角标工厂渲染，「更多」只在
 *    `sidebar.panellist.actions` 有占用者时出现，取消固定后一行从左栏消失又能在
 *    「更多」里找回，抽屉模式带上对话框属性与官方标记，收起后焦点交还给窗口角
 *    上的打开按钮。
 *
 * 官方组件库的 `/client` 入口是宿主模块表格式的包，跑不进 Node，这里用渲染锚点
 * 的替身（stubs/ui-primitives-shell.ts）：外壳自己的行与按钮照常渲染，气泡与
 * 弹层不画。
 *
 * @vitest-environment jsdom
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
// The primitives' `/client` entry is a host-module-table bundle that cannot
// run here; the stand-in renders the anchors so the shell's own rows stay
// visible to these assertions (see the file header).
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', async () => await import('./stubs/ui-primitives-shell.ts'))

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { setDarwinDesktop } from './stubs/ui-primitives-shell.ts'
import { ForkLeading } from '../src/sidebar-fork/ForkLeading.tsx'
import { ForkSidebar } from '../src/sidebar-fork/ForkSidebar.tsx'
import { zh } from '../src/locales.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

/** 词典的中文读法（本仓源语言）。 */
function t(key: string, params?: Record<string, unknown>): string {
  return zh[key as keyof typeof zh]!.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))
}

type MountOptions = {
  openBot?: (id: string) => void
  collapsed?: boolean
  drawer?: boolean
  animating?: boolean
  /** 面板行（注册面过滤后送来的那一份）。 */
  panels?: ReadonlyArray<{ id: string; label: string; order: number }>
  /** 已取消固定的面板 id。 */
  unpinned?: readonly string[]
  /** `sidebar.panellist.actions` 是否有占用者。 */
  entryActions?: boolean
}

type Calls = {
  startSession: ReturnType<typeof vi.fn>
  toggleSidebar: ReturnType<typeof vi.fn>
  selectPanel: ReturnType<typeof vi.fn>
  setPinned: ReturnType<typeof vi.fn>
  trackEntryClick: ReturnType<typeof vi.fn>
  /** 每次工厂渲染的名字与入参。 */
  factory: Array<[string, Record<string, unknown>]>
  /** 各孔最近一次收到的属性。 */
  slotProps: Map<string, Record<string, unknown>>
}

type Mounted = {
  container: HTMLDivElement
  root: Root
  calls: Calls
  /** 用新的选项重渲染同一棵树。 */
  render(options: MountOptions): Promise<void>
  unmount(): Promise<void>
}

/** 把外壳挂起来；主机行要问主机名单，这里给它一份空的。 */
async function mount(options: MountOptions = {}): Promise<Mounted> {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const calls: Calls = {
    startSession: vi.fn(), toggleSidebar: vi.fn(), selectPanel: vi.fn(), setPinned: vi.fn(), trackEntryClick: vi.fn(),
    factory: [], slotProps: new Map(),
  }
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ pageNodeId: 'alpha', nodes: [], bots: [], spaces: [] }),
  })))
  const render = async (next: MountOptions): Promise<void> => {
    const props = {
      t,
      collapsed: next.collapsed ?? false,
      drawer: next.drawer ?? false,
      animating: next.animating ?? false,
      width: 284,
      openBot: next.openBot,
      startSession: calls.startSession,
      toggleSidebar: calls.toggleSidebar,
      selectPanel: calls.selectPanel,
      setPinned: calls.setPinned,
      trackEntryClick: calls.trackEntryClick,
      usePanels: () => next.panels ?? [],
      useEntryPins: () => next.unpinned ?? [],
      useEntryActions: () => next.entryActions ?? false,
      usePanelInfo: () => false,
      useShortcuts: () => undefined,
      renderSlot: (name: string, slotProps?: Record<string, unknown>) => {
        if (slotProps !== undefined) calls.slotProps.set(name, slotProps)
        return createElement('span', { 'data-slot': name })
      },
      renderFactorySlot: (name: string, factoryProps: Record<string, unknown>) => {
        calls.factory.push([name, factoryProps])
        return null
      },
    } as unknown as Parameters<typeof ForkSidebar>[0]
    await act(async () => { root.render(createElement(ForkSidebar, props)) })
  }
  await render(options)
  return {
    container, root, calls, render,
    unmount: async () => { await act(async () => { root.unmount() }) },
  }
}

const columnOf = (container: HTMLElement): HTMLElement =>
  container.querySelector<HTMLElement>('[data-threadharbor-sidebar]')!

/** 列里的按钮，按可访问名排出来——这一列该有什么，一眼能看全。 */
function buttonLabels(container: HTMLElement): Array<string | null> {
  return [...columnOf(container).querySelectorAll('button')].map(button => button.getAttribute('aria-label'))
}

async function click(element: Element): Promise<void> {
  await act(async () => { element.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
}

const OTHER = { id: 'other-panel', label: '别的面板', order: 1 } as const

afterEach(() => {
  vi.unstubAllGlobals()
  setDarwinDesktop(false)
  document.body.innerHTML = ''
})

describe('左栏外壳：threadharbor 的设计', () => {
  it('Bot 入口固定在工作区滚动区域外，空列表仍能创建', async () => {
    const mounted = await mount({ openBot: vi.fn() })
    try {
      const column = columnOf(mounted.container)
      const bots = column.querySelector('section[aria-label="Bot"]')!
      const port = column.querySelector('[data-sidebar-scrollport]')!
      expect(bots.parentElement).toBe(column)
      expect(bots.querySelector('[title="创建 Bot"]')).not.toBeNull()
      expect(port.contains(bots)).toBe(false)
      expect(bots.compareDocumentPosition(port) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    } finally { await mounted.unmount() }
  })
  it('展开态：第一行是主机行，没有品牌行、没有新会话按钮、没有面板行', async () => {
    const mounted = await mount()
    const { container, calls } = mounted
    const column = columnOf(container)
    // 品牌行整块去掉了：鱼标、品牌名、版本号都不在。
    expect(column.querySelector('[data-slot="sidebar.brand.mark"]')).toBeNull()
    expect(column.querySelector('[data-slot="sidebar.brand.name"]')).toBeNull()
    // 列里只有主机行与收起/展开按钮——新建会话的按钮没有了。
    expect(buttonLabels(container)).toEqual([t('hostRow.label'), t('toggle.collapse')])
    // 面板行过滤后为空，就不渲染面板区（不留空壳）。
    expect(column.querySelector('nav')).toBeNull()
    // 外壳不再碰新建会话：它手里没有开新会话的动作（槽位契约里还有这个
    // 属性，但外壳不再用它），新建只走快捷键与工作区列表里的入口。
    expect(calls.startSession).not.toHaveBeenCalled()
    await mounted.unmount()
  })

  it('折叠窄轨：只剩展开按钮，没有品牌、没有新会话图标', async () => {
    const mounted = await mount({ collapsed: true })
    const column = columnOf(mounted.container)
    expect(buttonLabels(mounted.container)).toEqual([t('toggle.open')])
    expect(column.querySelector('[data-slot="sidebar.brand.mark"]')).toBeNull()
    // 窄轨下工作区列表与设置都不渲染。
    expect(column.querySelector('[data-slot="threadharbor.sidebar.sessionTree"]')).toBeNull()
    expect(column.querySelector('[data-slot="sidebar.settings"]')).toBeNull()
    await mounted.unmount()
  })

  it('macOS 桌面：收起/展开按钮在标题栏条里，主机行不再自带', async () => {
    setDarwinDesktop(true)
    const mounted = await mount()
    const column = columnOf(mounted.container)
    const toggle = column.querySelector('[data-sidebar-toggle]')!
    // 标题栏条是整列的第一个孩子，按钮在它里面。
    expect(column.firstElementChild?.contains(toggle)).toBe(true)
    expect(toggle.getAttribute('aria-label')).toBe(t('toggle.collapse'))
    // 整列只有这一个切换按钮。
    expect(buttonLabels(mounted.container).filter(label => label === t('toggle.collapse'))).toHaveLength(1)
    await mounted.unmount()
  })
})

describe('左栏外壳：拷回来的官方行为（ui-sidebar 0.3.0-rc.2）', () => {
  it('面板行：图标走 sidebar.panel.icon 工厂、角标走 sidebar.panel.trailing，点击选面板', async () => {
    const mounted = await mount({ panels: [OTHER] })
    const nav = mounted.container.querySelector('nav')!
    expect(nav.getAttribute('aria-label')).toBe(t('panels.label'))
    const row = nav.querySelector<HTMLButtonElement>('button[aria-label="别的面板"]')!
    expect(row.textContent).toContain('别的面板')
    expect(row.getAttribute('aria-current')).toBeNull()
    expect(mounted.calls.factory).toEqual([
      ['sidebar.panel.icon', { id: 'other-panel', size: 16, active: false }],
      ['sidebar.panel.trailing', { id: 'other-panel', wide: true, active: false }],
    ])
    await click(row)
    expect(mounted.calls.selectPanel).toHaveBeenCalledWith('other-panel')
    // 不是官方入口（插件 / 定时任务），不上报点击。
    expect(mounted.calls.trackEntryClick).not.toHaveBeenCalled()
    // 没有占用者时没有「更多」。
    expect(nav.querySelector('button[aria-haspopup="menu"]')).toBeNull()
    await mounted.unmount()
  })

  it('「更多」只在 sidebar.panellist.actions 有占用者时出现；点开后把条目与动作交给那个孔', async () => {
    const withoutOccupant = await mount({ panels: [OTHER] })
    expect(withoutOccupant.container.querySelector('button[aria-haspopup="menu"]')).toBeNull()
    await withoutOccupant.unmount()

    const mounted = await mount({ panels: [OTHER], entryActions: true })
    const more = mounted.container.querySelector<HTMLButtonElement>('nav button[aria-haspopup="menu"]')!
    expect(more.getAttribute('aria-label')).toBe(t('panels.more'))
    expect(more.getAttribute('aria-expanded')).toBe('false')
    await click(more)
    expect(more.getAttribute('aria-expanded')).toBe('true')
    expect(mounted.calls.trackEntryClick).toHaveBeenCalledWith({ menu_name: 'more', position: 'sidebar' })
    const menu = mounted.calls.slotProps.get('sidebar.panellist.actions')!
    expect(menu['entries']).toEqual([{ id: 'other-panel', label: '别的面板', pinned: true, active: false }])
    // 从「更多」里打开一个面板：走布局服务。
    await act(async () => { (menu['onOpen'] as (id: string) => void)('other-panel') })
    expect(mounted.calls.selectPanel).toHaveBeenCalledWith('other-panel')
    // 占用者说要收起，菜单就收起。
    await act(async () => { (menu['onDismiss'] as () => void)() })
    expect(more.getAttribute('aria-expanded')).toBe('false')
    await mounted.unmount()
  })

  it('取消固定：行上的按钮调用 setPinned(id, false)，这一行随后从左栏消失，但留在「更多」里可以找回', async () => {
    const mounted = await mount({ panels: [OTHER], entryActions: true })
    const unpin = mounted.container.querySelector<HTMLButtonElement>(`nav button[aria-label="${t('panels.unpin', { name: '别的面板' })}"]`)!
    await click(unpin)
    expect(mounted.calls.setPinned).toHaveBeenCalledWith('other-panel', false)

    await mounted.render({ panels: [OTHER], entryActions: true, unpinned: ['other-panel'] })
    const nav = mounted.container.querySelector('nav')!
    expect(nav.querySelector('button[aria-label="别的面板"]')).toBeNull()
    const menu = mounted.calls.slotProps.get('sidebar.panellist.actions')!
    expect(menu['entries']).toEqual([{ id: 'other-panel', label: '别的面板', pinned: false, active: false }])
    // 「更多」里的「固定回去」走同一个动作。
    await act(async () => { (menu['onPinnedChange'] as (id: string, pinned: boolean) => void)('other-panel', true) })
    expect(mounted.calls.setPinned).toHaveBeenCalledWith('other-panel', true)
    await mounted.unmount()
  })

  it('固定面板（插件）不受置顶影响：别的行都能取消固定，它始终留在列里', async () => {
    const plugins = { id: 'plugins', label: '插件', order: 0 }
    const mounted = await mount({ panels: [plugins, OTHER], entryActions: true, unpinned: ['plugins', 'other-panel'] })
    const nav = mounted.container.querySelector('nav')!
    expect(nav.querySelector('button[aria-label="插件"]')).not.toBeNull()
    expect(nav.querySelector('button[aria-label="别的面板"]')).toBeNull()
    // 固定面板不列进「更多」，也不带取消固定按钮。
    expect(nav.querySelector(`button[aria-label="${t('panels.unpin', { name: '插件' })}"]`)).toBeNull()
    expect(mounted.calls.slotProps.get('sidebar.panellist.actions')!['entries']).toEqual([
      { id: 'other-panel', label: '别的面板', pinned: false, active: false },
    ])
    await mounted.unmount()
  })

  it('官方入口的点击按官方口径上报（插件 → plugin，定时任务 → cron）', async () => {
    const schedules = { id: 'schedules', label: '定时任务', order: 0 }
    const mounted = await mount({ panels: [schedules] })
    await click(mounted.container.querySelector('nav button[aria-label="定时任务"]')!)
    expect(mounted.calls.selectPanel).toHaveBeenCalledWith('schedules')
    expect(mounted.calls.trackEntryClick).toHaveBeenCalledWith({ menu_name: 'cron', position: 'sidebar' })
    await mounted.unmount()
  })

  it('官方标记：滚动视口、展开按钮、过渡中的列', async () => {
    const mounted = await mount({ animating: true })
    const column = columnOf(mounted.container)
    expect(column.getAttribute('data-sidebar-animating')).toBe('true')
    const port = mounted.container.querySelector('[data-sidebar-scrollport]')!
    expect(port.contains(mounted.container.querySelector('[data-slot="threadharbor.sidebar.sessionTree"]'))).toBe(true)
    expect(column.querySelector('[data-sidebar-toggle]')).not.toBeNull()
    await mounted.render({ animating: false })
    expect(columnOf(mounted.container).hasAttribute('data-sidebar-animating')).toBe(false)
    await mounted.unmount()
  })

  it('收起/展开按钮：点击走布局服务，窄轨下带上角标孔', async () => {
    const mounted = await mount()
    await click(mounted.container.querySelector('[data-sidebar-toggle]')!)
    expect(mounted.calls.toggleSidebar).toHaveBeenCalledTimes(1)
    // 展开态不画角标；窄轨画在展开按钮里（官方：更新提示之类的非交互标记）。
    expect(mounted.container.querySelector('[data-slot="sidebar.toggle.badge"]')).toBeNull()
    // 收起后内容先按原宽度淡出 150ms，落定才是窄轨。
    vi.useFakeTimers()
    try {
      await mounted.render({ collapsed: true })
      expect(mounted.container.querySelector('[data-slot="sidebar.toggle.badge"]')).toBeNull()
      await act(async () => { vi.advanceTimersByTime(150) })
      expect(mounted.container.querySelector('[data-sidebar-toggle] [data-slot="sidebar.toggle.badge"]')).not.toBeNull()
      // 窄轨只剩这一个按钮。
      expect(buttonLabels(mounted.container)).toEqual([t('toggle.open')])
    } finally {
      vi.useRealTimers()
    }
    await mounted.unmount()
  })
})

describe('抽屉模式（窄窗口）', () => {
  it('打开时是对话框：role、aria-modal、可访问名与 data-shortcut-modal 都是官方的', async () => {
    const mounted = await mount({ drawer: true })
    const column = columnOf(mounted.container)
    expect(column.getAttribute('role')).toBe('dialog')
    expect(column.getAttribute('aria-modal')).toBe('true')
    expect(column.getAttribute('aria-label')).toBe(t('navigation.label'))
    expect(column.getAttribute('data-shortcut-modal')).toBe('sidebar')
    expect(column.tabIndex).toBe(-1)
    // 展开按钮是抽屉里的首个焦点目标（官方 data-modal-autofocus）。
    expect(column.querySelector('[data-sidebar-toggle]')?.hasAttribute('data-modal-autofocus')).toBe(true)
    // 宽度取给定的整列宽，不是收起时冻结的上次宽度。
    expect(column.style.width).toBe('284px')
    await mounted.unmount()
  })

  it('收起时不再是打开的对话框，内容照常挂着', async () => {
    const mounted = await mount({ drawer: true, collapsed: true })
    const column = columnOf(mounted.container)
    expect(column.getAttribute('role')).toBe('dialog')
    expect(column.hasAttribute('aria-modal')).toBe(false)
    expect(mounted.container.querySelector('[data-slot="threadharbor.sidebar.sessionTree"]')).not.toBeNull()
    // 收起的抽屉仍然按整列宽排（内容保持挂载、不重排）。
    expect(column.style.width).toBe('284px')
    await mounted.unmount()
  })

  it('抽屉里收起后，焦点交还给窗口角上的打开按钮（官方焦点恢复）', async () => {
    const opener = document.createElement('button')
    opener.setAttribute('data-sidebar-opener', '')
    document.body.append(opener)
    const mounted = await mount({ drawer: true })
    const toggle = mounted.container.querySelector<HTMLElement>('[data-sidebar-toggle]')!
    await act(async () => { toggle.focus() })
    expect(document.activeElement).toBe(toggle)
    await mounted.render({ drawer: true, collapsed: true })
    expect(document.activeElement).toBe(opener)
    await mounted.unmount()
  })

  it('非抽屉的列收起后，焦点从列里的别处落到切换按钮上；焦点本来在列外就不去抢', async () => {
    const mounted = await mount()
    const outside = document.createElement('button')
    document.body.append(outside)
    outside.focus()
    // 焦点在列外：收起不去抢焦点。
    await mounted.render({ collapsed: true })
    expect(document.activeElement).toBe(outside)
    // 焦点在列里（主机行的按钮）：收起后回到切换按钮上。
    await mounted.render({ collapsed: false })
    const hostButton = mounted.container.querySelector<HTMLElement>(`button[aria-label="${t('hostRow.label')}"]`)!
    await act(async () => { hostButton.focus() })
    expect(document.activeElement).toBe(hostButton)
    await mounted.render({ collapsed: true })
    expect(document.activeElement).toBe(mounted.container.querySelector('[data-sidebar-toggle]'))
    await mounted.unmount()
  })
})

describe('窗口角上的打开按钮（shell.leading）', () => {
  async function mountLeading(): Promise<{ container: HTMLDivElement; root: Root; toggleSidebar: ReturnType<typeof vi.fn> }> {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const toggleSidebar = vi.fn()
    const props = {
      t, toggleSidebar, useShortcuts: () => undefined, startSession: vi.fn(), selectPanel: vi.fn(),
    } as unknown as Parameters<typeof ForkLeading>[0]
    await act(async () => { root.render(createElement(ForkLeading, props)) })
    return { container, root, toggleSidebar }
  }

  it('带官方的 data-sidebar-opener 标记（抽屉的焦点恢复找的就是它），点击走布局服务', async () => {
    const { container, root, toggleSidebar } = await mountLeading()
    const opener = container.querySelector<HTMLButtonElement>('button[data-sidebar-opener]')!
    expect(opener.getAttribute('aria-label')).toBe(t('toggle.open'))
    await click(opener)
    expect(toggleSidebar).toHaveBeenCalledTimes(1)
    await act(async () => { root.unmount() })
  })

  it('只有这一个按钮：新会话按钮按用户决定整块去掉了', async () => {
    const { container, root } = await mountLeading()
    expect(container.querySelectorAll('button')).toHaveLength(1)
    expect(container.textContent).not.toContain(t('hostRow.label'))
    await act(async () => { root.unmount() })
  })
})
