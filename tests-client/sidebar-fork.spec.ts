/**
 * 侧栏 fork 的注册面：同名槽 `sidebar` 与 `shell.leading`、七个洞的名字与
 * 种类、注入面照官方接、以及默认开的回滚开关。
 *
 * 这里只测注册形状，不渲染外壳：外壳是官方组件原样拷来的（文件头写了出处），
 * 它的行为由上游自己的测试与实机验收负责；本仓要守住的是「占哪个座、声明哪
 * 几个洞、洞的种类对不对」——错一个，官方占用方（工作区、设置、插件行）就
 * 注册进一个不存在或种类的洞里，表现为整块空白而不是报错。
 *
 * @vitest-environment jsdom
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
// The fork components are upstream copies that pull
// `@deepseek-ai/dsh-client-ui-primitives`, whose built files import `.module.css`
// — Node cannot load those, and this spec is about the registration shape, not
// about rendering. Both are replaced by stand-ins; the identity assertions then
// still prove the registration hands over the components from these modules.
vi.mock('../src/sidebar-fork/ForkSidebar.tsx', () => ({ ForkSidebar: (): null => null }))
vi.mock('../src/sidebar-fork/ForkLeading.tsx', () => ({ ForkLeading: (): null => null }))
import { ForkLeading } from '../src/sidebar-fork/ForkLeading.tsx'
import { ForkSidebar } from '../src/sidebar-fork/ForkSidebar.tsx'
import {
  SIDEBAR_FORK_CHILDREN, SIDEBAR_FORK_STORAGE_KEY, forkSidebarEnabled, registerForkSidebar,
} from '../src/sidebar-fork/register.ts'
import type { ForkSidebarFace, ForkSlotEntry, ForkSlotHost } from '../src/sidebar-fork/register.ts'

/**
 * The official declaration, copied by hand from
 * `ui-sidebar/src/client/index.ts` (v0.2.2-rc.5). Keeping the expected
 * table here — rather than deriving it from the module under test — is what
 * makes a dropped or retyped hole fail this spec.
 */
const OFFICIAL_HOLES: ReadonlyArray<readonly [string, string]> = [
  ['sidebar.brand.mark', 'single'],
  ['sidebar.brand.name', 'single'],
  ['sidebar.toggle.badge', 'single'],
  ['sidebar.panellist.actions', 'list'],
  ['sidebar.panellist', 'list'],
  ['threadharbor.sidebar.sessionTree', 'single'],
  ['sidebar.settings', 'single'],
  ['sidebar.footer.action', 'list'],
  ['sidebar.session.action', 'hoc'],
]

type RecordedRegistration = {
  options: {
    name: string
    locale?: string
    children?: Record<string, { kind: string; scope: string; inject?: unknown }>
    inject?: () => unknown
  }
  component: unknown
}

function makeSlots(): { slots: ForkSlotHost; registrations: RecordedRegistration[] } {
  const registrations: RecordedRegistration[] = []
  return {
    registrations,
    slots: {
      // The real `slots.inject` runs the callback and hands back its disposer.
      inject: (_key, callback) => callback(),
      register: (options, component) => {
        registrations.push({ options, component })
        return () => {}
      },
    },
  }
}

function makeFace(overrides: Partial<ForkSidebarFace> = {}): ForkSidebarFace {
  return {
    layout: { toggleSidebar: () => {}, selectPanel: () => {} },
    panellist: { entries: () => [], subscribe: () => () => {} },
    ...overrides,
  }
}

beforeEach(() => { localStorage.clear() })

describe('registerForkSidebar（同名槽与七个洞）', () => {
  it('注册 sidebar 与 shell.leading，组件是 fork 的那两个', () => {
    const { slots, registrations } = makeSlots()
    const result = registerForkSidebar(slots, makeFace())
    expect(result.registered).toBe(true)
    expect(registrations.map(entry => entry.options.name)).toEqual(['sidebar', 'shell.leading'])
    expect(registrations[0]?.component).toBe(ForkSidebar)
    expect(registrations[1]?.component).toBe(ForkLeading)
  })

  it('九个洞的名字与种类与官方一致，且词典用本插件的命名空间', () => {
    const { slots, registrations } = makeSlots()
    registerForkSidebar(slots, makeFace())
    const sidebar = registrations[0]?.options
    expect(sidebar?.locale).toBe('threadharborClient')
    const children = sidebar?.children ?? {}
    expect(Object.keys(children)).toEqual(OFFICIAL_HOLES.map(([name]) => name))
    for (const [name, kind] of OFFICIAL_HOLES) {
      const expected = name === 'threadharbor.sidebar.sessionTree'
        ? { kind, scope: 'root', inject: expect.anything() }
        : { kind, scope: 'root' }
      expect(children[name]).toEqual(expected)
    }
    // The workspaces section mounts nothing without this hook wiring.
    expect(children['threadharbor.sidebar.sessionTree']?.inject).toEqual({
      hooks: { sectionScroller: expect.any(Function) },
    })
    // The module's own table is the same table (no second source of truth).
    expect(SIDEBAR_FORK_CHILDREN).toEqual(children)
  })

  it('shell.leading 的注入面只有官方那两个动作（startSession / toggleSidebar）', () => {
    const startSession = vi.fn()
    const toggleSidebar = vi.fn()
    const { slots, registrations } = makeSlots()
    registerForkSidebar(slots, makeFace({ workspaceNavigation: { startSession }, layout: { toggleSidebar, selectPanel: () => {} } }))
    const inject = registrations[1]?.options.inject as (() => Record<string, unknown>) | undefined
    const face = inject?.() ?? {}
    expect(Object.keys(face).sort()).toEqual(['hooks', 'selectPanel', 'startSession', 'toggleSidebar'])
    ;(face['toggleSidebar'] as () => void)()
    expect(toggleSidebar).toHaveBeenCalledTimes(1)
    ;(face['startSession'] as () => void)()
    expect(startSession).toHaveBeenCalledTimes(1)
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
    const inject = registrations[0]?.options.inject as (() => {
      hooks: { panels: { getSnapshot(): readonly { id: string; order: number; label: string }[] } }
    }) | undefined
    const hooks = inject?.()?.hooks
    // 四个入口搬去了右侧边栏，左栏只剩没被搬走的那一行。
    expect(hooks?.panels.getSnapshot()).toEqual([
      { id: 'other-panel', order: 50, label: '别的面板' },
    ])
    entries = [{ options: { id: 'schedules', order: 10, label: '定时任务' } }]
    for (const listener of listeners) listener()
    // 搬走的那一行即便排序最前也不进左栏：左栏不留空面板区。
    expect(hooks?.panels.getSnapshot()).toEqual([])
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
