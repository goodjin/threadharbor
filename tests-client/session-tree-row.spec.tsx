/**
 * Parent-row expand marker (design §4.7 / §8).
 *
 * The session row carries the tree expander only when the integration passes
 * `onToggleExpand` (a parent with Router children); otherwise the row renders
 * exactly like the official flat list. Clicking the marker toggles the block;
 * `expanded` reflects the state machine's answer. The full browser mount
 * (dozens of host hooks) is out of unit scope — this mounts `SessionNodeItem`
 * directly with stub seats, the same pattern the child-row spec uses.
 *
 * @vitest-environment jsdom
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { SessionNodeItem } from '../src/sidebar-fork/session-tree/browser/Rows.tsx'
import type { SessionNode } from '../src/sidebar-fork/session-tree/browser/tree.ts'
// The real `/client` entry self-bootstraps through `window.__ModuleLoader__.load`
// and dies in node — mock it away so the import resolves (same pattern as the
// other session-tree specs).
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', async () => await import('./stubs/ui-primitives-render.ts'))
import { zh } from '../src/sidebar-fork/session-tree/browser/locales.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

function t(key: string, params?: Record<string, unknown>): string {
  const raw = (zh[key as keyof typeof zh] ?? key) as string
  return raw.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))
}

type Mounted = { container: HTMLDivElement; root: Root }

/** A minimal flat session row node. */
function node(overrides: Partial<SessionNode> = {}): SessionNode {
  return {
    id: 's1',
    title: '实现登录页',
    blank: false,
    running: false,
    runningSubagentCount: 0,
    completed: false,
    failed: false,
    pinned: false,
    archived: false,
    updatedAt: 0,
    ...overrides,
  }
}

/** Minimal hook seats the row needs (all render nothing). */
const seats = {
  renderSlot: (() => null) as unknown as Parameters<typeof SessionNodeItem>[0]['renderSlot'],
  renderFactorySlot: (() => null) as unknown as Parameters<typeof SessionNodeItem>[0]['renderFactorySlot'],
  useContextMenuOpener: (() => () => {}) as unknown as Parameters<typeof SessionNodeItem>[0]['useContextMenuOpener'],
  useContextMenu: (() => ({ getTriggerProps: () => ({}) })) as unknown as Parameters<typeof SessionNodeItem>[0]['useContextMenu'],
  useSessionAccess: (() => true) as unknown as Parameters<typeof SessionNodeItem>[0]['useSessionAccess'],
}
async function mount(props: Partial<SessionNodeItemProps> & { node: SessionNode }): Promise<Mounted> {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  await act(async () => {
    root.render(createElement(SessionNodeItem, {
      currentId: undefined,
      now: 1_000_000,
      onOpen: vi.fn(),
      onRenameRequest: vi.fn(),
      t,
      ...seats,
      ...props,
    }))
  })
  return { container, root }
}

function toggleButton(container: HTMLElement): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>('button[data-tree-toggle]')
  if (button === null) throw new Error('no expand marker rendered')
  return button
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('父行展开标记（§4.7 / §8）', () => {
  it('父行（有 Router 子会话）出现展开/收起标记；默认收起，点击切换', async () => {
    const onToggleExpand = vi.fn()
    const { container, root } = await mount({ node: node(), onToggleExpand, treeState: 'all', expanded: false, visibleChildren: 2 })
    // debug
    const button = toggleButton(container)
    expect(button.getAttribute('aria-expanded')).toBe('false')
    await act(async () => { button.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    // The button drives the store cycle; the legacy onToggleExpand seat is
    // the fallback entry when onCycleExpand is absent.
    expect(onToggleExpand).toHaveBeenCalledTimes(1)
    await act(async () => { root.unmount() })
  })

  it('expanded 为真时标记呈展开态', async () => {
    const { container, root } = await mount({ node: node(), onToggleExpand: vi.fn(), treeState: 'all', expanded: true, visibleChildren: 2 })
    expect(toggleButton(container).getAttribute('aria-expanded')).toBe('true')
    await act(async () => { root.unmount() })
  })

  it('没有子会话的父行不画标记（与官方平铺一致）', async () => {
    const { container, root } = await mount({ node: node(), onToggleExpand: undefined })
    expect(container.querySelector('button[data-tree-toggle]')).toBeNull()
    await act(async () => { root.unmount() })
  })

  it('B4：父行同时渲染展开箭头与行首槽（sidebar.session.row.leading 不被箭头吞掉）', async () => {
    const renderSlot = ((name: string) => name === 'sidebar.session.row.leading'
      ? createElement('span', { 'data-leading-entry': 'third-party' }, 'L')
      : null) as unknown as Parameters<typeof SessionNodeItem>[0]['renderSlot']
    const { container, root } = await mount({
      node: node(),
      onToggleExpand: vi.fn(),
      treeState: 'all',
      expanded: false,
      visibleChildren: 2,
      renderSlot,
    })
    expect(container.querySelector('button[data-tree-toggle]')).not.toBeNull()
    expect(container.querySelector('[data-leading-entry]')).not.toBeNull()
    // The chevron lives in its own cell next to the leading slot, not inside it.
    const toggle = toggleButton(container)
    const leading = container.querySelector('[data-leading-entry]')!
    expect(toggle.parentElement).not.toBe(leading.parentElement)
    await act(async () => { root.unmount() })
  })
})
