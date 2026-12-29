/**
 * Parent-row expand marker (design §4.7 / §8).
 *
 * The session row carries the tree expander whenever it has Router
 * children (any mode, including the collapsed default) — the marker is the
 * only entry into the block, so a collapsed parent must still show it.
 * `treeChildren` drives both the marker and the progress badge; `treeState`
 * drives the badge's shortcut form (only `collapsed`). The badge reads
 * "(done/total)" (`treeDoneChildren` / `treeChildren`) and never renders a
 * "+N hidden" hint — that affordance was dropped with the v8 readout. The
 * full browser mount (dozens of host hooks) is out of unit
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
import { expectRoleActivity } from './helpers/role-activity.ts'
import { SessionNodeItem } from '../src/sidebar-fork/session-tree/browser/Rows.tsx'
import type { SessionNode } from '../src/sidebar-fork/session-tree/browser/tree.ts'
// The real `/client` entry self-bootstraps through `window.__ModuleLoader__.load`
// and dies in node — mock it away so the import resolves (same pattern as the
// other session-tree specs).
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', async () => await import('./stubs/ui-primitives-render.ts'))
import { zh } from '../src/sidebar-fork/session-tree/browser/locales.ts'
import { treeZh } from '../src/sidebar-fork/session-tree/browser/tree-locales.ts'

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

/** The fork-owned tree seat (register.ts binds the `threadharbor-tree` namespace). */
function treeT(key: string, params?: Record<string, unknown>): string {
  const raw = (treeZh[key as keyof typeof treeZh] ?? key) as string
  return raw.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))
}
async function mount(props: Partial<Parameters<typeof SessionNodeItem>[0]> & { node: SessionNode }): Promise<Mounted> {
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
      treeT,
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
    const { container, root } = await mount({ node: node(), onCycleExpand, treeState: 'all', expanded: false, treeChildren: 2 })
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
      renderSlot,
    })
    expect(container.querySelector('button[data-tree-toggle]')).not.toBeNull()
    expect(container.querySelector('[data-leading-entry]')).not.toBeNull()
    // The chevron lives in its own cell next to the leading slot, not inside it.
    const toggle = toggleButton(container)
    const leading = container.querySelector('[data-leading-entry]')!
    expect(toggle.parentElement).not.toBe(leading.parentElement)
    // v12: the frame and the leading slot live on the inner box; the role icon
    // stays outside it (a sibling of the box, not a descendant).
    const box = container.querySelector('[class*="rowBox"]')!
    expect(box).not.toBeNull()
    expect(leading.closest('[class*="rowBox"]')).not.toBeNull()
    expect(box.contains(toggle)).toBe(false)
    await act(async () => { root.unmount() })
  })

  for (const tag of ['button', 'span']) {
    it.each([[false, false], [true, false], [false, true], [true, true]])(
      `父行 ${tag}：自身运行 %s，后代运行 %s`, async (running, descendantRunning) => {
        const { container, root } = await mount({
          node: node({ running }), treeChildren: tag === 'button' ? 1 : 0, descendantRunning,
        })
        const icon = expectRoleActivity(container.querySelector('[data-row-key="session:s1"]')!, running, descendantRunning)
        expect(icon.localName).toBe(tag)
        expect(icon.dataset.roleIcon).toBe(tag === 'button' ? 'supervisor' : 'default')
        await act(async () => { root.unmount() })
      },
    )
  }

  it('v9：父行角色图标按运行状态打 data-icon-running（有子会话用主管图标，无子会话用默认图标）', async () => {
    // A parent row (children) renders the supervisor icon; running marks it.
    const parentRunning = await mount({ node: node({ running: true }), treeChildren: 2, treeState: 'all', expanded: true })
    const parentIcon = parentRunning.container.querySelector('[data-role-icon]')
    expect(parentIcon).not.toBeNull()
    expect(parentIcon!.getAttribute('data-role-icon')).toBe('supervisor')
    expect(parentIcon!.getAttribute('data-icon-running')).toBe('true')
    // The running state no longer enlarges a state dot on parent rows; the
    // row-leading slot (the official third-party entry point) stays empty.
    expect(parentRunning.container.querySelector('[data-state-dot-size="16"]')).toBeNull()
    await act(async () => { parentRunning.root.unmount() })

    // A plain (childless) row renders the default preset icon; running marks it.
    const plain = await mount({ node: node({ running: true, runningSubagentCount: 0 }), treeChildren: 0 })
    const plainIcon = plain.container.querySelector('[data-role-icon]')
    expect(plainIcon).not.toBeNull()
    expect(plainIcon!.getAttribute('data-role-icon')).toBe('default')
    expect(plainIcon!.getAttribute('data-icon-running')).toBe('true')
    await act(async () => { plain.root.unmount() })

    // An idle plain row carries no running marker.
    const idle = await mount({ node: node({ running: false }), treeChildren: 0 })
    expect(idle.container.querySelector('[data-icon-running]')).toBeNull()
    await act(async () => { idle.root.unmount() })
  })

  it('v11：活跃父行（自身 running 或有运行子会话）加 data-row-running，idle 不加', async () => {
    // Own running, or running direct subagents, both mark the parent row.
    const ownRunning = await mount({
      node: node({ running: true, runningSubagentCount: 0 }), treeChildren: 2, treeState: 'all', expanded: true,
    })
    expect(ownRunning.container.querySelector('[data-row-key^="session:"]')?.getAttribute('data-row-running')).toBe('true')
    await act(async () => { ownRunning.root.unmount() })

    const subagentRunning = await mount({
      node: node({ running: false, runningSubagentCount: 2 }), treeChildren: 2, treeState: 'all', expanded: true,
    })
    expect(subagentRunning.container.querySelector('[data-row-key^="session:"]')?.getAttribute('data-row-running')).toBe('true')
    expectRoleActivity(subagentRunning.container.querySelector('[data-row-key="session:s1"]')!, true, false)
    await act(async () => { subagentRunning.root.unmount() })

    // Idle parent (no own running, no running subagents) carries no tint.
    const idle = await mount({
      node: node({ running: false, runningSubagentCount: 0 }), treeChildren: 2, treeState: 'all', expanded: true,
    })
    expect(idle.container.querySelector('[data-row-key^="session:"]')?.getAttribute('data-row-running')).toBeNull()
    await act(async () => { idle.root.unmount() })

    // The CSS carries the low-contrast running wash keyed on the attribute.
    const css = readFileSync(
      new URL('./src/sidebar-fork/session-tree/browser/Rows.module.css', `file://${process.cwd()}/`),
      'utf8',
    )
    expect(css).toContain("[data-row-running='true']")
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
    // Only rows that actually carry the role-icon cell tighten the title gap;
    // plain rows keep the original 12px label gap. The title now lives inside the
    // framed box, so the selectors are scoped to `.rowBox`. v15: the box carries
    // its own padding, so the icon-cell rows need no extra title leading gap.
    expect(css).toContain('.sessionRow:has(.roleIconCell) .rowBox .title')
    expect(css).toContain('.sessionRow .title')
    expect(css).toContain('padding-inline: 8px')
    // The arrow glyph is bigger than the old 14px.
    expect(css).toContain('width: 16px')
    expect(css).toContain('height: 16px')
  })

  it('v11：会话行框改细（单层 1px、无 paint-inset 第二层）；子会话徽标无外框', () => {
    const css = readFileSync(
      new URL('./src/sidebar-fork/session-tree/browser/Rows.module.css', `file://${process.cwd()}/`),
      'utf8',
    )
    // v19: the box stretches (flex: 1) so every row's frame is the same width
    // and right-aligned — it never changes with the title length (v15's
    // content-sized box left a ragged right edge).
    expect(css).toMatch(/\.rowBox\s*\{[^}]*flex:\s*1\s*;/)
    // The box carries horizontal padding so the title keeps its breathing room.
    expect(css).toMatch(/\.rowBox\s*\{[^}]*padding-inline:\s*8px/)
    const frameMatch = css.match(/\.rowBox\s*\{([^}]*)\}/)
    expect(frameMatch).not.toBeNull()
    const frame = frameMatch![1]
    // A single hairline 0.5px rule — the old two-layer (1px + paint-inset)
    // box-shadow pair is gone, and 1px on a HiDPI panel read too heavy: no
    // comma (a second layer) and no paint-inset in the shadow.
    expect(frame).toContain('box-shadow: inset 0 0 0 0.5px')
    const shadowDecl = frame.match(/box-shadow:[^;]*/)![0]
    expect(shadowDecl.includes(',')).toBe(false)
    expect(shadowDecl).not.toContain('paint-inset')
    // Resting frame is the lighter l3; selection steps up to l4 (still single layer).
    expect(css).toContain('.rowBox.selected')
    expect(css).toMatch(/\.rowBox\.selected\s*\{[^}]*box-shadow:\s*inset 0 0 0 0.5px var\(--dsw-alias-border-l4\)/)
    // A pending interaction replaces the running wash on the same box.
    expect(css).toMatch(/\.sessionRow\[data-row-running='true'\]:not\(\[data-pending\]\)\s*\.rowBox/)
    expect(css).toMatch(/\.sessionRow\[data-pending\]\s*\.rowBox[^{]*\{[^}]*--pending-accent/)
    // childBadge resets the UA button box — no border, no background fill.
    expect(css).toMatch(/\.childBadge\s*{[^}]*border:\s*0/)
    expect(css).toMatch(/\.childBadge\s*{[^}]*background:\s*none/)
    expect(css).toMatch(/\.childBadge\s*{[^}]*padding:\s*0/)
    // The active-child emphasis dot is gone.
    expect(css).not.toContain('.childBadgeDot')
  })

  it('v11：工作区行加细框 + 低对比背景色', () => {
    const css = readFileSync(
      new URL('./src/sidebar-fork/session-tree/browser/Rows.module.css', `file://${process.cwd()}/`),
      'utf8',
    )
    // projectRow carries the thin frame and a low-contrast fill.
    expect(css).toMatch(/\.projectRow\s*{[^}]*box-shadow:\s*inset 0 0 0 1px/)
    // v22: the workspace fill is a soft brand tint — the accent mixed into the
    // layer colour (10% resting, 16% on hover / open menu), not plain white.
    expect(css).toMatch(/\.projectRow\s*{[^}]*--dsh-workspace-row-fill:\s*color-mix\(in srgb, var\(--dsw-alias-state-business-primary\) 10%, var\(--dsw-alias-bg-layer-1\)\)/)
    expect(css).toMatch(/\.projectRow\s*{[^}]*background-color:\s*var\(--dsh-workspace-row-fill\)/)
    expect(css).toMatch(/\.projectRow\s*{[^}]*--dsh-workspace-row-fill-hover:\s*color-mix\(in srgb, var\(--dsw-alias-state-business-primary\) 16%, var\(--dsw-alias-bg-layer-1\)\)/)
    // Hover deepens the fill (tint stays, just stronger).
    expect(css).toMatch(/\.projectRow:hover\s*{[^}]*background-color:\s*var\(--dsh-workspace-row-fill-hover\)/)
    expect(css).toMatch(/\.projectRow\.menuOpen\s*{[^}]*background-color:\s*var\(--dsh-workspace-row-fill-hover\)/)
    // Session rows are not given the projectRow background (only .projectRow is).
    expect(css).not.toMatch(/\.sessionRow\s*{[^}]*background-color/)
  })

  it('v23：工作区栏悬停时前面的图标不隐藏、不位移（只变色）', () => {
    const css = readFileSync(
      new URL('./src/sidebar-fork/session-tree/browser/Rows.module.css', `file://${process.cwd()}/`),
      'utf8',
    )
    // The old hover swap (chevron in, folder display:none) is gone — it hid the
    // leading slot and shifted the workspace label left on hover.
    expect(css).not.toMatch(/\.projectRow:hover\s+\.folder\s*\{[^}]*display:\s*none/)
    expect(css).not.toMatch(/\.projectRow\s+\.chevron\s*\{[^}]*display:\s*none/)
    // The folder keeps its slot and only its colour changes on hover.
    expect(css).toMatch(/\.folder\s*\{[^}]*color:\s*var\(--dsw-alias-label-tertiary\)/)
    expect(css).toMatch(/\.projectRow:hover\s+\.folder:not\(\.folderActive\)\s*\{[^}]*color:\s*var\(--dsw-alias-label-primary\)/)
    // The current workspace keeps its brand colour (also on hover).
    expect(css).toMatch(/\.folder\.folderActive\s*\{[^}]*color:\s*var\(--dsw-alias-state-business-primary\)/)
  })

  it('v12/v19：角色图标在框外（.rowBox 之外）；标题、徽标与行尾操作都在同一个等宽框内；徽标无活跃小圆点', async () => {
    const { container, root } = await mount({
      node: node(), treeState: 'collapsed', treeChildren: 3, treeDoneChildren: 1,
    })
    const rowEl = container.querySelector('[data-row-key^="session:"]')!
    const box = rowEl.querySelector('[class*="rowBox"]')!
    expect(box).not.toBeNull()
    // The role icon is the row's first cell, a sibling of the box — not inside it.
    const icon = rowEl.querySelector('[data-role-icon]')!
    expect(icon).not.toBeNull()
    expect(box.contains(icon)).toBe(false)
    // v19: the whole-width frame wraps the title, the badge and the hover
    // actions — the box is the row's only framed element and right-aligned.
    const badge = rowEl.querySelector<HTMLButtonElement>('button[data-child-count]')
    expect(badge).not.toBeNull()
    expect(box.contains(badge)).toBe(true)
    expect(box.contains(rowEl.querySelector('[class*="title"]')!)).toBe(true)
    expect(box.contains(rowEl.querySelector('[class*="rowActions"]')!)).toBe(true)
    // No active-child emphasis dot anywhere (the (已完成/总数) readout is pure numbers).
    expect(container.querySelector('[data-child-active]')).toBeNull()
    expect(container.querySelector('.childBadgeDot')).toBeNull()
    await act(async () => { root.unmount() })
  })
  it('v16/v19：右端读数（rowMeta）靠自动外边距贴到框的最右；徽标是读数里最右一项；框后紧跟悬停操作条；悬停/选中底色只落在框上', async () => {
    const { container, root } = await mount({
      node: node(), treeState: 'collapsed', treeChildren: 3, treeDoneChildren: 1,
    })
    const rowEl = container.querySelector('[data-row-key^="session:"]')!
    const box = rowEl.querySelector('[class*="rowBox"]')!
    const meta = rowEl.querySelector('[class*="rowMeta"]')!
    expect(meta).not.toBeNull()
    // v19: the right-side group lives INSIDE the uniform-width box, after the title.
    expect(box.contains(meta)).toBe(true)
    expect(meta.closest('[class*="rowMeta"]')).toBe(meta)
    expect(meta.parentElement).toBe(box)
    // It holds the time cluster and the badge; the badge is its last (rightmost) child.
    expect(meta.querySelector('[class*="rowResting"]')).not.toBeNull()
    const badge = meta.querySelector('[data-child-count]')!
    expect(badge).not.toBeNull()
    expect(meta.lastElementChild).toBe(badge)
    // The hover actions strip comes right after the readout group, inside the box.
    const after = meta.nextElementSibling
    expect(after).not.toBeNull()
    expect(after!.className).toContain('rowActions')
    expect(box.contains(after!)).toBe(true)
    await act(async () => { root.unmount() })

    const css = readFileSync(
      new URL('./src/sidebar-fork/session-tree/browser/Rows.module.css', `file://${process.cwd()}/`),
      'utf8',
    )
    // The group pins itself to the far right with an auto inline margin.
    expect(css).toMatch(/\.rowMeta\s*\{[^}]*margin-inline-start:\s*auto/)
    // Hover / selection fills ride the framed box only — the bare icon outside
    // it never sits inside a fill, and the row itself is not filled.
    expect(css).toMatch(/\.sessionRow:hover\s+\.rowBox\s*\{[^}]*background-color:\s*var\(--dsw-alias-interactive-bg-hover\)/)
    expect(css).not.toMatch(/\.sessionRow:hover\s*\{\s*background-color/)
    expect(css).not.toMatch(/\.sessionRow\.selected\s*\{[^}]*background-color/)
    expect(css).not.toMatch(/\.sessionRow\.menuOpen\s*\{[^}]*background-color/)
    expect(css).toMatch(/\.sessionRow\.menuOpen\s+\.rowBox\s*\{[^}]*background-color/)
    expect(css).toMatch(/\.rowBox\.selected\s*\{[^}]*background-color:\s*var\(--dsw-alias-interactive-bg-hover\)/)
  })

  it('折叠态：徽标可点（快捷方式），展开态：徽标是纯文本；两态都读 (已完成/总数)，无 +N 提示', async () => {
    // collapsed: badge is a button (shortcut), "(1/3)", no +N hint anywhere.
    const collapsed = await mount({
      node: node(), treeState: 'collapsed', treeChildren: 3, treeDoneChildren: 1,
    })
    const collapsedBadge = collapsed.container.querySelector<HTMLButtonElement>('button[data-child-count]')
    expect(collapsedBadge).not.toBeNull()
    expect(collapsedBadge!.textContent).toContain('(1/3)')
    expect(collapsedBadge!.getAttribute('data-child-count')).toBe('3')
    expect(collapsedBadge!.getAttribute('data-child-done')).toBe('1')
    expect(collapsedBadge!.getAttribute('aria-label')).toBe('子会话：已完成 1，共 3 个')
    expect(collapsed.container.querySelector('[data-tree-more]')).toBeNull()
    expect(collapsed.container.textContent).not.toContain('不活跃')
    await act(async () => { collapsed.root.unmount() })

    // active: badge is a plain span (not a button), same readout.
    const active = await mount({
      node: node(), treeState: 'active', treeChildren: 3, treeDoneChildren: 1,
    })
    expect(active.container.querySelector('button[data-child-count]')).toBeNull()
    const activeBadge = active.container.querySelector<HTMLElement>('[data-child-count]')
    expect(activeBadge).not.toBeNull()
    expect(activeBadge!.textContent).toContain('(1/3)')
    expect(active.container.querySelector('[data-tree-more]')).toBeNull()
    await act(async () => { active.root.unmount() })

    // all: badge is a plain span, "(0/2)" when nothing is reported done yet.
    const all = await mount({ node: node(), treeState: 'all', treeChildren: 2, treeDoneChildren: 0 })
    const allBadge = all.container.querySelector<HTMLElement>('[data-child-count]')
    expect(allBadge).not.toBeNull()
    expect(allBadge!.textContent).toContain('(0/2)')
    expect(all.container.querySelector('[data-tree-more]')).toBeNull()
    await act(async () => { all.root.unmount() })
  })
})

describe('会话图标三态样式', () => {
  const sheet = document.createElement('style')
  sheet.textContent = readFileSync('src/sidebar-fork/session-tree/browser/Rows.module.css', 'utf8')
  document.head.append(sheet)
  const rules = Array.from(sheet.sheet!.cssRules)
  sheet.remove()
  const own = '.roleIcon.iconRunning'
  const below = '.roleIcon.iconDescendantRunning:not(.iconRunning)'
  const style = (selector: string) => rules.find((rule): rule is CSSStyleRule =>
    rule instanceof CSSStyleRule && rule.selectorText === selector)!.style

  it('空闲用次要文字色；自身和仅后代运行分别混入业务色和在线色', () => {
    expect(style('.roleIcon').color).toBe('var(--dsw-alias-label-caption, color-mix(in srgb, CanvasText 58%, Canvas 42%))')
    expect(style(own).color).toBe('color-mix(in srgb, var(--dsw-alias-state-business-primary, #4d6bfe) 80%, var(--dsw-alias-label-primary, CanvasText))')
    expect(style(below).color).toBe('color-mix(in srgb, var(--dsw-alias-state-success-primary, #3fb950) 64%, var(--dsw-alias-label-primary, CanvasText))')
    expect(sheet.textContent).not.toMatch(/\.iconDescendantRunning(?!:not\(\.iconRunning\))/)
    expect(sheet.textContent).not.toContain('.roleIcon::after')
  })

  it('仅自身呼吸且只缩放；外弧保持居中，半环顺转、双弧慢速逆转', () => {
    const keyframes = (name: string) => rules.find((rule): rule is CSSKeyframesRule =>
      'name' in rule && rule.name === name)!
    const breathe = keyframes('roleIconBreathe')
    expect(Array.from(breathe.cssRules, frame => (frame as CSSKeyframeRule).style.transform))
      .toEqual(['scale(0.96)', 'scale(1.04)'])
    expect(breathe.cssText).not.toContain('opacity')
    expect(keyframes('roleIconSpin').cssText).toContain('rotate(360deg)')
    expect(style(`${own} svg`).animation).toBe('roleIconBreathe 1.8s ease-in-out infinite')
    expect(style(`${below} svg`).animation).toBe('none')
    expect(style('.roleIcon').position).toBe('relative')
    expect(style('.roleIcon').overflow).toBe('visible')
    expect(style('.roleIconCell').height).toBe('28px')
    const arc = style(`${own}::after, ${below}::after`)
    expect(arc.position).toBe('absolute')
    expect(arc.inset).toBe('-1px')
    expect(arc.boxSizing).toBe('border-box')
    expect(arc.borderRadius).toBe('50%')
    expect(arc.pointerEvents).toBe('none')
    expect(arc.borderWidth).toBe('1px')
    expect(arc.borderStyle).toBe('solid')
    expect(arc.borderTopColor).toBe('currentcolor')
    expect(arc.borderLeftColor).toBe('transparent')
    expect(arc.borderRightColor).toBe('transparent')
    expect(arc.borderBottomColor).toBe('transparent')
    expect(style(`${own}::after`).borderRightColor).toBe('currentcolor')
    expect(style(`${own}::after`).animation).toBe('roleIconSpin 1.8s linear infinite')
    expect(style(`${below}::after`).borderBottomColor).toBe('currentcolor')
    expect(style(`${below}::after`).animation).toBe('roleIconSpin 5.6s linear infinite reverse')
  })

  it('减少动态效果时两种活动图标都停止动画，保留原色与静态弧线', () => {
    const reduced = rules.flatMap(rule => rule instanceof CSSMediaRule && rule.conditionText === '(prefers-reduced-motion: reduce)'
      ? Array.from(rule.cssRules) : []).filter((rule): rule is CSSStyleRule =>
        rule instanceof CSSStyleRule && rule.selectorText.includes('.roleIcon'))
    for (const selector of [`${own} svg`, `${own}::after`, `${below} svg`, `${below}::after`]) {
      const rule = reduced.find(r => r.selectorText.split(', ').includes(selector))!
      expect(rule.style.animation).toBe('none')
      expect(rule.style.transform).toBe('none')
    }
    for (const rule of reduced) {
      expect(rule.style.display).not.toBe('none')
      expect(rule.style.content).not.toBe('none')
      expect(rule.style.opacity).not.toBe('0')
      expect(rule.style.color).toBe('')
    }
  })
})
