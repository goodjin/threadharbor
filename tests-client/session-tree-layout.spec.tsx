/**
 * Layout gates for the session tree (design §4.8 / §8, N12).
 *
 * - narrow rail (collapsed sidebar, no drawer): the shell does not render the
 *   session tree hole at all, so neither parent nor child rows mount;
 * - viewing a remote host (the outer shell embeds the remote page): the shell
 *   likewise does not render the session tree hole;
 * - drawer (a viewport under the frame's 768px breakpoint): the column is an
 *   overlay that keeps its content mounted while hidden, as the official shell
 *   does (ui-sidebar 0.3.0-rc.2), so the hole renders whether the drawer is
 *   open or closed.
 *
 * HostRow is replaced with a button that flips the shell's viewing state, so
 * the test drives the real ForkSidebar render conditions.
 *
 * @vitest-environment jsdom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// The shell pulls Tooltip and icons off the primitives' `/client` entry, a
// host-module-table bundle that cannot run here; the stand-in renders the
// anchors so the shell's own rows stay visible to these assertions.
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', async () => await import('./stubs/ui-primitives-shell.ts'))

vi.mock('../src/sidebar-fork/HostRow.tsx', () => ({
  HostRow: ({ onViewingChange }: { onViewingChange?: (viewing: boolean) => void }) =>
    createElement('button', {
      type: 'button',
      'data-testid': 'view-remote',
      onClick: () => { onViewingChange?.(true) },
    }, 'view remote'),
}))

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { ForkSidebar } from '../src/sidebar-fork/ForkSidebar.tsx'
import { zh } from '../src/locales.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

function t(key: string, params?: Record<string, unknown>): string {
  return zh[key as keyof typeof zh]!.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))
}

type Mounted = {
  container: HTMLDivElement
  root: Root
  slotNames: string[]
}

async function mount(options: { collapsed?: boolean; drawer?: boolean } = {}): Promise<Mounted> {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const slotNames: string[] = []
  const props = {
    t,
    collapsed: options.collapsed ?? false,
    drawer: options.drawer ?? false,
    animating: false,
    width: 284,
    startSession: vi.fn(),
    toggleSidebar: vi.fn(),
    selectPanel: vi.fn(),
    setPinned: vi.fn(),
    trackEntryClick: vi.fn(),
    usePanels: () => [],
    useEntryPins: () => [],
    useEntryActions: () => false,
    usePanelInfo: () => false,
    useShortcuts: () => undefined,
    renderSlot: (name: string) => {
      slotNames.push(name)
      return createElement('span', { 'data-slot': name })
    },
    renderFactorySlot: () => null,
  } as unknown as Parameters<typeof ForkSidebar>[0]
  await act(async () => { root.render(createElement(ForkSidebar, props)) })
  return { container, root, slotNames }
}

const treeHole = (container: HTMLElement): Element | null =>
  container.querySelector('[data-slot="threadharbor.sidebar.sessionTree"]')
const columnOf = (container: HTMLElement): HTMLElement =>
  container.querySelector<HTMLElement>('[data-threadharbor-sidebar]')!

beforeEach(() => {
  document.body.innerHTML = ''
  window.history.replaceState({}, '', '/')
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('会话树的布局门禁（N12）', () => {
  it('展开态渲染 threadharbor.sidebar.sessionTree 孔，落在官方的滚动视口里', async () => {
    const mounted = await mount()
    expect(mounted.slotNames).toContain('threadharbor.sidebar.sessionTree')
    expect(treeHole(mounted.container)).not.toBeNull()
    // 官方外壳的视口（滚轮接力、拖拽边缘滚动都绑在它上面）包着会话区。
    const port = mounted.container.querySelector('[data-sidebar-scrollport]')
    expect(port?.contains(treeHole(mounted.container))).toBe(true)
    await act(async () => { mounted.root.unmount() })
  })

  it('窄轨折叠时不渲染会话树孔（父行/子行不会挂载）', async () => {
    const mounted = await mount({ collapsed: true })
    expect(mounted.slotNames).not.toContain('threadharbor.sidebar.sessionTree')
    expect(treeHole(mounted.container)).toBeNull()
    await act(async () => { mounted.root.unmount() })
  })

  it('看远端（嵌入远端页面）时不渲染会话树孔', async () => {
    const mounted = await mount()
    expect(mounted.slotNames).toContain('threadharbor.sidebar.sessionTree')
    mounted.slotNames.length = 0
    const viewRemote = mounted.container.querySelector<HTMLButtonElement>('[data-testid="view-remote"]')
    expect(viewRemote).not.toBeNull()
    await act(async () => { viewRemote!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(mounted.slotNames).not.toContain('threadharbor.sidebar.sessionTree')
    expect(treeHole(mounted.container)).toBeNull()
    await act(async () => { mounted.root.unmount() })
  })

  it('N12 嵌入 sidebar（embed=1 / headerHeight）：会话树照常渲染、宿主行隐藏、顶部让出 headerHeight', async () => {
    window.history.replaceState({}, '', '/?embed=1')
    const mounted = await mount()
    // The embedded column still renders the session-tree hole.
    expect(mounted.slotNames).toContain('threadharbor.sidebar.sessionTree')
    expect(treeHole(mounted.container)).not.toBeNull()
    // Host selection belongs to the outer page, never inside the frame.
    expect(mounted.container.querySelector('[data-testid="view-remote"]')).toBeNull()
    // Initial web header height (DEFAULT_HEADER_HEIGHT = 168) is applied as top padding.
    const column = columnOf(mounted.container)
    expect(column.style.paddingTop).toBe('168px')
    await act(async () => { mounted.root.unmount() })
  })

  it('N12 窄窗口（抽屉模式）：抽屉收起时会话树仍然挂载，列不再是打开的对话框', async () => {
    const mounted = await mount({ drawer: true, collapsed: true })
    const column = columnOf(mounted.container)
    // 抽屉的内容在隐藏时保持挂载（官方行为：展开时不重新建列表）。
    expect(treeHole(mounted.container)).not.toBeNull()
    expect(column.getAttribute('role')).toBe('dialog')
    expect(column.hasAttribute('aria-modal')).toBe(false)
    await act(async () => { mounted.root.unmount() })
  })
})
