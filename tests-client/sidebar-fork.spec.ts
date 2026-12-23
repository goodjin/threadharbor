/**
 * 侧栏 fork 的注册面：同名槽 `sidebar` 与 `shell.leading`、八个洞与两个面板
 * 工厂的名字与种类、注入面照官方契约接、以及默认开的回滚开关。
 *
 * 这里只测注册形状，不渲染外壳：外壳是官方组件拷来的（文件头写了出处），
 * 它的行为由上游自己的测试与实机验收负责；本仓要守住的是「占哪个座、声明哪
 * 几个洞和工厂、种类对不对」——错一个，官方占用方（设置、插件行、入口定制的
 * 「更多」菜单）就注册进一个不存在或种类不对的洞里，表现为整块空白而不是报错。
 *
 * 期望表抄自官方 `ui-sidebar/src/client/index.ts`（0.3.0-rc.2），手抄而不从
 * 被测模块推导：漏掉一个洞、改错一个种类，这里才会红。
 *
 * @vitest-environment jsdom
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
// The fork components are upstream copies that pull the primitives'
// `/client` entry, a host-module-table bundle Node cannot load — and this spec
// is about the registration shape, not about rendering. Both are replaced by
// stand-ins; the identity assertions then still prove the registration hands
// over the components from these modules.
vi.mock('../src/sidebar-fork/ForkSidebar.tsx', () => ({ ForkSidebar: (): null => null }))
vi.mock('../src/sidebar-fork/ForkLeading.tsx', () => ({ ForkLeading: (): null => null }))
import { ForkLeading } from '../src/sidebar-fork/ForkLeading.tsx'
import { ForkSidebar } from '../src/sidebar-fork/ForkSidebar.tsx'
import { PanelIcon, PanelTrailing } from '../src/sidebar-fork/PanelIcon.tsx'
import {
  SIDEBAR_FORK_CHILDREN, SIDEBAR_FORK_FACTORIES, SIDEBAR_FORK_STORAGE_KEY, forkSidebarEnabled, registerForkSidebar,
} from '../src/sidebar-fork/register.ts'
import type { ForkSidebarFace, ForkSlotEntry, ForkSlotHost } from '../src/sidebar-fork/register.ts'

type HoleDef = { kind: string; scope: string; inline?: true; inject?: unknown }

/**
 * The official hole list, copied by hand from
 * `ui-sidebar/src/client/index.ts` (0.3.0-rc.2), with the one swap that is
 * this fork's design: the browsing region is `threadharbor.sidebar.sessionTree`
 * where upstream declares `sidebar.workspaces`.
 */
const OFFICIAL_HOLES: ReadonlyArray<readonly [string, string]> = [
  ['sidebar.brand.mark', 'single'],
  ['sidebar.brand.name', 'single'],
  ['sidebar.toggle.badge', 'single'],
  ['sidebar.panellist.actions', 'list'],
  ['threadharbor.sidebar.sessionTree', 'single'],
  ['sidebar.settings', 'single'],
  ['sidebar.footer.action', 'list'],
  ['sidebar.session.action', 'hoc'],
]

/** The official factory list: each factory's name and the hole it declares. */
const OFFICIAL_FACTORIES: ReadonlyArray<readonly [string, string]> = [
  ['sidebar.panel.icon', 'sidebar.panellist'],
  ['sidebar.panel.trailing', 'sidebar.panellist.trailing'],
]

type Recorded = {
  options: {
    name: string
    locale?: string
    scope?: string
    inline?: true
    children?: Record<string, HoleDef>
    inject?: () => unknown
  }
  component: unknown
  dispose: ReturnType<typeof vi.fn>
}

type Injected = { key: string; dispose: ReturnType<typeof vi.fn> }

function makeSlots(): { slots: ForkSlotHost; registrations: Recorded[]; injects: Injected[] } {
  const registrations: Recorded[] = []
  const injects: Injected[] = []
  const record = (options: Recorded['options'], component: unknown): ReturnType<typeof vi.fn> => {
    const dispose = vi.fn()
    registrations.push({ options, component, dispose })
    return dispose
  }
  const slots: ForkSlotHost = {
    // The real `slots.inject` runs the callback and hands back a disposer that
    // unwinds whatever the callback registered.
    inject: (key, callback) => {
      const unwind = callback()
      const dispose = vi.fn(() => { if (typeof unwind === 'function') unwind() })
      injects.push({ key, dispose })
      return dispose
    },
    register: (options, component) => record(options, component),
    registerFactory: (options, component) => record(options, component),
  }
  return { slots, registrations, injects }
}

function makeFace(overrides: Partial<ForkSidebarFace> = {}): ForkSidebarFace {
  return {
    layout: { toggleSidebar: () => {}, selectPanel: () => {} },
    panellist: { entries: () => [], subscribe: () => () => {} },
    panellistActions: { entries: () => [], subscribe: () => () => {} },
    ...overrides,
  }
}

/** The `sidebar` registration's inject face, as the renderer would bind it. */
function injectFaceOf(registrations: Recorded[], name: string): Record<string, any> {
  const inject = registrations.find(entry => entry.options.name === name)?.options.inject
  return (inject?.() ?? {}) as Record<string, any>
}

beforeEach(() => { localStorage.clear() })

describe('registerForkSidebar（同名槽、八个洞、两个工厂）', () => {
  it('按官方顺序注册：两个面板工厂、sidebar、shell.leading；组件是 fork 的那几个', () => {
    const { slots, registrations } = makeSlots()
    const result = registerForkSidebar(slots, makeFace())
    expect(result.registered).toBe(true)
    expect(registrations.map(entry => entry.options.name))
      .toEqual(['sidebar.panel.icon', 'sidebar.panel.trailing', 'sidebar', 'shell.leading'])
    expect(registrations.map(entry => entry.component)).toEqual([PanelIcon, PanelTrailing, ForkSidebar, ForkLeading])
  })

  it('两个面板工厂照官方声明：根作用域、内联、各自声明自己的那个孔', () => {
    const { slots, registrations } = makeSlots()
    registerForkSidebar(slots, makeFace())
    expect(registrations[0]?.options).toEqual({
      name: 'sidebar.panel.icon', scope: 'root', inline: true,
      children: { 'sidebar.panellist': { kind: 'list', scope: 'root' } },
    })
    expect(registrations[1]?.options).toEqual({
      name: 'sidebar.panel.trailing', scope: 'root', inline: true,
      children: { 'sidebar.panellist.trailing': { kind: 'list', scope: 'root', inline: true } },
    })
    // 入口定制的「更多」菜单按名字复用图标工厂，所以名字与它声明的孔都是契约。
    for (const [name, hole] of OFFICIAL_FACTORIES) {
      const factory = registrations.find(entry => entry.options.name === name)
      expect(factory?.options.children, name).toHaveProperty(hole)
    }
    // 面板图标孔由工厂声明，不再挂在 sidebar 名下（官方 0.3.0-rc.2 的结构）。
    expect(registrations[2]?.options.children).not.toHaveProperty('sidebar.panellist')
  })

  it('八个洞的名字与种类与官方一致，且词典用本插件的命名空间', () => {
    const { slots, registrations } = makeSlots()
    registerForkSidebar(slots, makeFace())
    const sidebar = registrations.find(entry => entry.options.name === 'sidebar')?.options
    expect(sidebar?.locale).toBe('threadharborClient')
    const children = sidebar?.children ?? {}
    expect(Object.keys(children)).toEqual(OFFICIAL_HOLES.map(([name]) => name))
    for (const [name, kind] of OFFICIAL_HOLES) {
      const expected = name === 'threadharbor.sidebar.sessionTree'
        ? { kind, scope: 'root', inject: expect.anything() }
        : { kind, scope: 'root' }
      expect(children[name], name).toEqual(expected)
    }
    // The browsing section mounts nothing without this hook wiring.
    expect(children['threadharbor.sidebar.sessionTree']?.inject).toEqual({
      hooks: { sectionScroller: expect.any(Function) },
    })
    // The module's own tables are the same tables (no second source of truth).
    expect(SIDEBAR_FORK_CHILDREN).toEqual(children)
    expect(SIDEBAR_FORK_FACTORIES.map(({ name }) => name)).toEqual(OFFICIAL_FACTORIES.map(([name]) => name))
  })

  it('注入面就是官方的 SidebarRootInjected：动作五个，钩子四个', () => {
    const startSession = vi.fn()
    const { slots, registrations } = makeSlots()
    registerForkSidebar(slots, makeFace({ workspaceNavigation: { startSession }, layout: { toggleSidebar: () => {}, selectPanel: () => {} } }))
    const face = injectFaceOf(registrations, 'sidebar')
    expect(Object.keys(face).sort()).toEqual(['hooks', 'selectPanel', 'setPinned', 'startSession', 'toggleSidebar', 'trackEntryClick'])
    expect(Object.keys(face.hooks).sort()).toEqual(['entryActions', 'entryPins', 'panels', 'shortcuts'])
    // sidebar 与 shell.leading 共用同一份注入（官方如此）。
    const sidebar = registrations.find(entry => entry.options.name === 'sidebar')
    const leading = registrations.find(entry => entry.options.name === 'shell.leading')
    expect(leading?.options.inject).toBe(sidebar?.options.inject)
  })

  it('动作照官方接线：切换与选面板走布局服务，新建会话走工作区服务', () => {
    const startSession = vi.fn()
    const toggleSidebar = vi.fn()
    const selectPanel = vi.fn()
    const { slots, registrations } = makeSlots()
    registerForkSidebar(slots, makeFace({ workspaceNavigation: { startSession }, layout: { toggleSidebar, selectPanel } }))
    const face = injectFaceOf(registrations, 'shell.leading')
    face['toggleSidebar']()
    expect(toggleSidebar).toHaveBeenCalledTimes(1)
    face['selectPanel']('other-panel')
    expect(selectPanel).toHaveBeenCalledWith('other-panel')
    face['startSession']('ws-1')
    expect(startSession).toHaveBeenCalledWith('ws-1')
    // 选面板本身不等于点击了官方入口：上报只由 trackEntryClick 负责。
    expect(face['trackEntryClick']).toEqual(expect.any(Function))
  })

  it('入口点击按官方口径原样转给产品分析（sidebar_menu_click）', () => {
    const track = vi.fn()
    const { slots, registrations } = makeSlots()
    registerForkSidebar(slots, makeFace({ analytics: { track } }))
    injectFaceOf(registrations, 'sidebar')['trackEntryClick']({ menu_name: 'more', position: 'sidebar' })
    expect(track).toHaveBeenCalledWith('sidebar_menu_click', { menu_name: 'more', position: 'sidebar' })
    // 没有分析服务也不报错。
    const bare = makeSlots()
    expect(() => registerForkSidebar(bare.slots, makeFace())).not.toThrow()
    expect(() => injectFaceOf(bare.registrations, 'sidebar')['trackEntryClick']({ menu_name: 'plugin', position: 'sidebar' })).not.toThrow()
  })

  it('置顶状态是官方的那份内存清单：固定面板（插件）不受影响', () => {
    const { slots, registrations } = makeSlots()
    registerForkSidebar(slots, makeFace())
    const { hooks, setPinned } = injectFaceOf(registrations, 'sidebar')
    expect(hooks['entryPins'].getSnapshot()).toEqual([])
    setPinned('other-panel', false)
    expect(hooks['entryPins'].getSnapshot()).toEqual(['other-panel'])
    setPinned('other-panel', true)
    expect(hooks['entryPins'].getSnapshot()).toEqual([])
    setPinned('plugins', false)
    expect(hooks['entryPins'].getSnapshot()).toEqual([])
  })

  it('「更多」是否出现跟着 sidebar.panellist.actions 的占用者走', () => {
    let entries: readonly unknown[] = []
    const listeners = new Set<() => void>()
    const { slots, registrations } = makeSlots()
    registerForkSidebar(slots, makeFace({
      panellistActions: {
        entries: () => entries,
        subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
      },
    }))
    const { hooks } = injectFaceOf(registrations, 'sidebar')
    expect(hooks['entryActions'].getSnapshot()).toBe(false)
    entries = [{ options: { id: 'entry-customization' } }]
    for (const listener of listeners) listener()
    expect(hooks['entryActions'].getSnapshot()).toBe(true)
  })

  it('dispose 把工厂、外壳、窗口角按钮一起撤掉，并退订两处孔的监听', () => {
    const { slots, registrations, injects } = makeSlots()
    const result = registerForkSidebar(slots, makeFace())
    expect(injects.map(inject => inject.key)).toEqual(['sidebar', 'shell.leading'])
    result.dispose()
    for (const inject of injects) expect(inject.dispose).toHaveBeenCalledTimes(1)
    for (const entry of registrations) expect(entry.dispose, entry.options.name).toHaveBeenCalledTimes(1)
  })

  it('同一槽位重复注册（HMR 场景）：第二次静默跳过', () => {
    const { slots } = makeSlots()
    expect(registerForkSidebar(slots, makeFace()).registered).toBe(true)
    expect(registerForkSidebar(slots, makeFace()).registered).toBe(false)
  })
})

describe('面板行与开关', () => {
  it('移到右侧边栏的四个面板行不再进左栏，其余行按 order 排序照旧', () => {
    let entries: readonly ForkSlotEntry[] = [
      { options: { id: 'plugins', order: 20, label: '插件' } },
      { options: { id: 'other-panel', order: 50, label: () => '别的面板' } },
      { options: { id: 'schedules', order: 10, label: '定时任务' } },
      { options: { id: 'dsh-context', order: 30, label: '上下文洞察' } },
      { options: { id: 'threadharbor-pairing', order: 40, label: '手机配对' } },
    ]
    const listeners = new Set<() => void>()
    const { slots, registrations } = makeSlots()
    registerForkSidebar(slots, makeFace({
      panellist: {
        entries: () => entries,
        subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
      },
    }))
    const hooks = injectFaceOf(registrations, 'sidebar')['hooks']
    // 四个入口搬去了右侧边栏，左栏只剩没被搬走的那一行。
    expect(hooks['panels'].getSnapshot()).toEqual([
      { id: 'other-panel', order: 50, label: '别的面板' },
    ])
    entries = [{ options: { id: 'schedules', order: 10, label: '定时任务' } }]
    for (const listener of listeners) listener()
    // 搬走的那一行即便排序最前也不进左栏：左栏不留空面板区。
    expect(hooks['panels'].getSnapshot()).toEqual([])
  })

  it('开关默认开；只有显式 off 才不注册', () => {
    expect(forkSidebarEnabled()).toBe(true)
    localStorage.setItem(SIDEBAR_FORK_STORAGE_KEY, 'on')
    expect(forkSidebarEnabled()).toBe(true)
    localStorage.setItem(SIDEBAR_FORK_STORAGE_KEY, 'off')
    expect(forkSidebarEnabled()).toBe(false)
    // An unreadable storage must not flip the default.
    expect(forkSidebarEnabled({ getItem: () => { throw new Error('denied') } })).toBe(true)
  })
})
