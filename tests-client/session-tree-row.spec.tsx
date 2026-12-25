/**
 * Parent-row expand marker (design §4.7 / §8).
 *
 * The session row carries the tree expander whenever it has Router
 * children (any mode, including the collapsed default) — the marker is the
 * only entry into the block, so a collapsed parent must still show it.
 * `treeChildren` drives both the marker and the count badge; `treeState`
 * drives the +N hint (only `active`) and the badge's shortcut form (only
 * `collapsed`). The full browser mount (dozens of host hooks) is out of unit
 * scope — this mounts `SessionNodeItem` directly with stub seats, the same
 * pattern the child-row spec uses.
 *
 * @vitest-environment jsdom
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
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
    const onCycleExpand = vi.fn()
    const { container, root } = await mount({ node: node(), onCycleExpand, treeState: 'all', expanded: false, visibleChildren: 2, treeChildren: 2 })
    const button = toggleButton(container)
    expect(button.getAttribute('aria-expanded')).toBe('false')
    await act(async () => { button.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(onCycleExpand).toHaveBeenCalledTimes(1)
    await act(async () => { root.unmount() })
  })

  it('折叠态也有展开箭头（marker 是唯一入口，collapsed 也要渲染）', async () => {
    const onCycleExpand = vi.fn()
    const { container, root } = await mount({ node: node(), onCycleExpand, treeState: 'collapsed', expanded: false, treeChildren: 3 })
    const button = toggleButton(container)
    expect(button).not.toBeNull()
    expect(button.getAttribute('aria-expanded')).toBe('false')
    await act(async () => { button.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(onCycleExpand).toHaveBeenCalledTimes(1)
    await act(async () => { root.unmount() })
  })

  it('expanded 为真时标记呈展开态', async () => {
    const { container, root } = await mount({ node: node(), onCycleExpand: vi.fn(), treeState: 'all', expanded: true, treeChildren: 2 })
    expect(toggleButton(container).getAttribute('aria-expanded')).toBe('true')
    await act(async () => { root.unmount() })
  })

  it('没有子会话的父行不画标记（与官方平铺一致）', async () => {
    const { container, root } = await mount({ node: node(), treeChildren: 0 })
    expect(container.querySelector('button[data-tree-toggle]')).toBeNull()
    await act(async () => { root.unmount() })
  })

  it('B4：父行同时渲染展开箭头与行首槽（sidebar.session.row.leading 不被箭头吞掉）', async () => {
    const renderSlot = ((name: string) => name === 'sidebar.session.row.leading'
      ? createElement('span', { 'data-leading-entry': 'third-party' }, 'L')
      : null) as unknown as Parameters<typeof SessionNodeItem>[0]['renderSlot']
    const { container, root } = await mount({
      node: node(),
      onCycleExpand: vi.fn(),
      treeState: 'collapsed',
      expanded: false,
      treeChildren: 2,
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

  it('v7：父行运行状态点放大（16px 持续旋转 loader / 11px 实心点），普通行保持默认 14/10', async () => {
    // A parent row (children) enlarges the dot whatever its own state, so the
    // running animation beside the arrow has room.
    const parentRunning = await mount({ node: node({ running: true }), treeChildren: 2, treeState: 'all', expanded: true })
    expect(parentRunning.container.querySelector('[data-state-dot="ongoing"]')?.getAttribute('data-state-dot-size')).toBe('16')
    await act(async () => { parentRunning.root.unmount() })

    // failed shows a dot only alongside completed (the unread/error pair).
    const parentFailed = await mount({ node: node({ failed: true, completed: true }), treeChildren: 2 })
    expect(parentFailed.container.querySelector('[data-state-dot="error"]')?.getAttribute('data-state-dot-size')).toBe('16')
    await act(async () => { parentFailed.root.unmount() })

    const parentDone = await mount({ node: node({ completed: true }), treeChildren: 2 })
    expect(parentDone.container.querySelector('[data-state-dot="done"]')?.getAttribute('data-state-dot-size')).toBe('16')
    await act(async () => { parentDone.root.unmount() })

    // A plain (childless) row keeps the default dot size.
    const plain = await mount({ node: node({ running: true, runningSubagentCount: 0 }), treeChildren: 0 })
    expect(plain.container.querySelector('[data-state-dot="ongoing"]')?.getAttribute('data-state-dot-size')).toBeNull()
    await act(async () => { plain.root.unmount() })
  })

  it('v7：箭头与状态点之间有间距（toggle cell 不再负 margin 贴住行首槽）', async () => {
    const css = readFileSync(
      new URL('./src/sidebar-fork/session-tree/browser/Rows.module.css', `file://${process.cwd()}/`),
      'utf8',
    )
    // The toggle cell keeps a positive gap from the status slot.
    expect(css).toContain('margin-inline-start: 6px')
    // No negative margin pulling the arrow toward the status dot.
    expect(css).not.toContain('margin-inline-start: calc(-1')
    // Only rows that actually carry the arrow cell tighten the title gap;
    // plain rows keep the original 6px label gap.
    expect(css).toContain('.sessionRow:has(.treeToggleCell) .title')
    expect(css).toContain('.sessionRow .title')
    // The arrow glyph is bigger than the old 14px.
    expect(css).toContain('width: 16px')
    expect(css).toContain('height: 16px')
  })

  it('折叠态：徽标可点（快捷方式），active 态：徽标是纯文本 +N 提示在箭头旁', async () => {
    // collapsed: badge is a button (shortcut) and there is no +N hint.
    const collapsed = await mount({ node: node(), treeState: 'collapsed', treeChildren: 3, visibleChildren: 1 })
    const collapsedBadge = collapsed.container.querySelector<HTMLButtonElement>('button[data-child-count]')
    expect(collapsedBadge).not.toBeNull()
    expect(collapsed.container.querySelector('[data-tree-more]')).toBeNull()
    await act(async () => { collapsed.root.unmount() })

    // active: badge is a plain span (not a button) and the +N hint renders.
    const active = await mount({ node: node(), treeState: 'active', treeChildren: 3, visibleChildren: 1 })
    expect(active.container.querySelector('button[data-child-count]')).toBeNull()
    expect(active.container.querySelector('[data-child-count]')).not.toBeNull()
    expect(active.container.querySelector('[data-tree-more]')).not.toBeNull()
    await act(async () => { active.root.unmount() })

    // all: badge is a plain span, no +N hint.
    const all = await mount({ node: node(), treeState: 'all', treeChildren: 3, visibleChildren: 3 })
    expect(all.container.querySelector('button[data-child-count]')).toBeNull()
    expect(all.container.querySelector('[data-tree-more]')).toBeNull()
    await act(async () => { all.root.unmount() })
  })
})
