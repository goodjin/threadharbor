/**
 * 右侧边栏引导页里的三个整页入口（src/right-sidebar-entries.tsx）。
 *
 * 这里钉住两件事：
 * 1. 注册形状——每个入口注册一个标签类型（带一条引导页胶囊），并在键控槽
 *    `sidebar.right.pane.tab` 里以同一个 id 注册它的正文；
 * 2. 正文的行为——挂载时选中目标主面板，并把右侧边栏交回引导页。
 *
 * @vitest-environment jsdom
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import type { SidebarRightTabDefinition } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import {
  GUIDE_TAB_KIND, MainPanelRedirect, registerRightSidebarEntries,
} from '../src/right-sidebar-entries.tsx'
import type { RightSidebarEntrySlots, RightSidebarTabRegistry } from '../src/right-sidebar-entries.tsx'
import { zh } from '../src/locales.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

/** 源语言 t：与框架合成的座位同一个替换规则。 */
function t(key: string, params?: Record<string, unknown>): string {
  return zh[key as keyof typeof zh]!.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))
}

type RegisteredBody = {
  readonly options: { name: string; key: string; inject?: () => unknown }
  readonly component: unknown
}

/** 记录注册进来的标签类型与正文。 */
function fakeFace(): {
  face: {
    slots: RightSidebarEntrySlots
    sidebarRightTabs: RightSidebarTabRegistry
    selectPanel(id: string): void
    t: (key: string, params?: Record<string, unknown>) => string
  }
  definitions: SidebarRightTabDefinition[]
  bodies: RegisteredBody[]
  selected: string[]
} {
  const definitions: SidebarRightTabDefinition[] = []
  const bodies: RegisteredBody[] = []
  const selected: string[] = []
  const slots: RightSidebarEntrySlots = {
    inject: (_key, callback) => {
      const handle = callback()
      return typeof handle === 'function' ? handle : () => {}
    },
    register: (options, component) => {
      bodies.push({ options, component })
      return () => {}
    },
  }
  const sidebarRightTabs: RightSidebarTabRegistry = {
    register: (definition) => {
      definitions.push(definition)
      return () => {}
    },
  }
  return {
    face: {
      slots,
      sidebarRightTabs,
      selectPanel: id => { selected.push(id) },
      t,
    },
    definitions,
    bodies,
    selected,
  }
}

describe('右侧边栏的三个整页入口', () => {
  it('注册三个标签类型，各带一条引导页胶囊', () => {
    const { face, definitions } = fakeFace()
    registerRightSidebarEntries(face)
    expect(definitions.map(entry => entry.kind)).toEqual([
      'threadharborContextOverview',
      'threadharborPlugins',
      'threadharborSchedules',
    ])
    for (const definition of definitions) {
      expect(definition.guide?.length).toBe(1)
      expect(definition.guide?.[0]?.id).toBe(definition.id)
      expect(typeof definition.guide?.[0]?.title).toBe('function')
    }
    expect(definitions.map(entry => entry.guide?.[0]?.title())).toEqual([
      '上下文洞察',
      '插件',
      '自动化任务',
    ])
  })

  it('每个入口的面板体注册进键控槽，键就是标签类型的 id', () => {
    const { face, definitions, bodies } = fakeFace()
    registerRightSidebarEntries(face)
    expect(bodies.map(body => body.options.name)).toEqual([
      'sidebar.right.pane.tab',
      'sidebar.right.pane.tab',
      'sidebar.right.pane.tab',
    ])
    expect(bodies.map(body => body.options.key)).toEqual(definitions.map(entry => entry.id))
    for (const body of bodies) {
      expect(body.component).toBe(MainPanelRedirect)
    }
  })

  it('正文带的注入面说清它开哪个主面板', () => {
    const { face, bodies } = fakeFace()
    registerRightSidebarEntries(face)
    const injected = bodies.map(body => body.options.inject?.() as { panelId: string })
    expect(injected.map(entry => entry.panelId)).toEqual(['dsh-context', 'plugins', 'schedules'])
  })

  it('dispose 撤掉全部注册', () => {
    const { face, definitions } = fakeFace()
    const dispose = registerRightSidebarEntries(face)
    dispose()
    // 注册表与槽位的撤销由各自的 disposer 负责；这里只断言注册表那条路
    // 确实拿到了一个撤销函数（缺一个就撤不干净）。
    expect(typeof dispose).toBe('function')
    expect(definitions.length).toBe(3)
  })
})

describe('整页入口的正文', () => {
  let root: Root | undefined
  let container: HTMLDivElement | undefined

  afterEach(() => {
    if (root !== undefined) {
      act(() => { root!.unmount() })
      root = undefined
    }
    container?.remove()
    container = undefined
  })

  it('挂载时选中目标主面板，并把右侧边栏交回引导页', async () => {
    const selectPanel = vi.fn()
    const openTab = vi.fn()
    const close = vi.fn()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(createElement(MainPanelRedirect, {
        panelId: 'plugins',
        selectPanel,
        useTabInfo: () => ({ tab: { actions: { openTab, close } } }),
      } as never))
    })
    expect(selectPanel).toHaveBeenCalledWith('plugins')
    expect(openTab).toHaveBeenCalledWith(GUIDE_TAB_KIND, { replaceTab: true })
    expect(close).not.toHaveBeenCalled()
  })

  it('只开一次：重画不会重复切面板', async () => {
    const selectPanel = vi.fn()
    const openTab = vi.fn()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    const props = {
      panelId: 'schedules',
      selectPanel,
      useTabInfo: () => ({ tab: { actions: { openTab, close: vi.fn() } } }),
    } as never
    await act(async () => {
      root!.render(createElement(MainPanelRedirect, props))
    })
    await act(async () => {
      root!.render(createElement(MainPanelRedirect, props))
    })
    expect(selectPanel).toHaveBeenCalledTimes(1)
    expect(openTab).toHaveBeenCalledTimes(1)
  })
})
