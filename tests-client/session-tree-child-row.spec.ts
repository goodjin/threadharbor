/**
 * 子行渲染（RouterChildRow，设计 §4.7 / §8）。
 *
 * 检查标题、角色名提示、自身和后代运行标记、按层缩进及点击打开会话。
 * 有后代的子行用图标按钮展开，叶子行只显示图标。
 *
 * @vitest-environment jsdom
 */

import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement, Fragment } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { expectRoleActivity } from './helpers/role-activity.ts'
// The real `/client` entry self-bootstraps through `window.__ModuleLoader__.load`
// and dies in node — mock it to the null-returning stub (same pattern as
// session-tree-archived-sync.spec.ts), so the import resolves without the
// host bundle.
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', async () => await import('./stubs/ui-primitives-client.ts'))
import { RouterChildRow } from '../src/sidebar-fork/session-tree/browser/RouterChildRow.tsx'
// 复制件浏览器用的是 workspace namespace 的词典（src/sidebar-fork/session-tree/
// browser/locales.ts），不是 src/locales.ts。
import { zh, en } from '../src/sidebar-fork/session-tree/browser/locales.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

/** 本仓源语言的词典读法（缺失的键回显键名，便于发现漏键）。 */
function t(key: string, params?: Record<string, unknown>): string {
  const raw = (zh[key as keyof typeof zh] ?? key) as string
  return raw.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))
}

/** 英文读法（验证同一键双语都在、切语言不渲染残键）。 */
function te(key: string, params?: Record<string, unknown>): string {
  return en[key as keyof typeof en]!.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))
}

/** 按指定词典格式化（用于同一挂载点切换 zh/en 验证）。 */
function fmt(dict: typeof zh, key: string, params?: Record<string, unknown>): string {
  return dict[key as keyof typeof dict].replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))
}

type Mounted = {
  container: HTMLDivElement
  root: Root
}

async function mount(child: {
  childSessionId: string
  title: string
  roleName?: string
  workLabel?: string
  running: boolean
  createdAt: number
}, options: {
  currentId?: string
  depth?: number
  now?: number
  dict?: typeof zh
  hasChildren?: boolean
  descendantRunning?: boolean
  treeChildren?: number
  treeDoneChildren?: number
  treeState?: 'collapsed' | 'active' | 'all'
  onCycleExpand?: () => void
} = {}): Promise<Mounted> {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const dict = options.dict ?? zh
  const localT = (key: string, params?: Record<string, unknown>): string =>
    fmt(dict, key, params)
  await act(async () => {
    root.render(createElement(RouterChildRow, {
      child,
      currentId: options.currentId,
      now: options.now ?? 1_000_000,
      onOpen: vi.fn(),
      depth: options.depth ?? 1,
      t: localT,
      treeT: localT,
      hasChildren: options.hasChildren,
      descendantRunning: options.descendantRunning ?? false,
      ...(options.treeChildren !== undefined ? { treeChildren: options.treeChildren } : {}),
      ...(options.treeDoneChildren !== undefined ? { treeDoneChildren: options.treeDoneChildren } : {}),
      ...(options.treeState !== undefined ? { treeState: options.treeState } : {}),
      ...(options.onCycleExpand !== undefined ? { onCycleExpand: options.onCycleExpand } : {}),
    }))
  })
  return { container, root }
}

function row(container: HTMLElement): HTMLElement {
  return container.querySelector('[data-row-key^="router-child:"]')!
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('子行渲染（设计 §4.7）', () => {
  it('会话标题作主标题，缺省回退到会话 id', async () => {
    const { container, root } = await mount({
      childSessionId: 'child-1', title: '接入支付网关', running: false, createdAt: 1,
    })
    const el = row(container)
    expect(el.querySelector('.sessionRowTitle, [class*="title"]')?.textContent).toContain('接入支付网关')
    await act(async () => { root.unmount() })

    // v19: a child without a title reads the same 「未命名」 placeholder as any
    // other untitled session row (never the role name, never the raw id).
    const blank = await mount({ childSessionId: 'child-2', title: '', running: false, createdAt: 1 })
    expect(row(blank.container).querySelector('[class*="title"]')!.textContent).toBe('未命名')
    await act(async () => { blank.root.unmount() })
  })

  it('v19：缺标题显示「未命名」，不再拿角色名当标题；角色名在图标悬停提示上', async () => {
    const withRole = await mount({
      childSessionId: 'child-3', title: '', roleName: '前端程序员', running: false, createdAt: 1,
    })
    const el = row(withRole.container)
    // The row reads the pre-formatted title; the role-name suffix is applied
    // upstream (WorkspaceBrowser `childTitle`, covered there) — the row still
    // shows 「未命名」 when handed one, and the role name stays on the icon.
    expect(el.querySelector('[class*="title"]')!.textContent).toBe('未命名')
    expect(el.querySelector('[data-role-icon]')!.getAttribute('title')).toBe('前端程序员')
    await act(async () => { withRole.root.unmount() })

    const noRole = await mount({ childSessionId: 'child-4', title: '', running: false, createdAt: 1 })
    expect(row(noRole.container).querySelector('[class*="title"]')!.textContent).toBe('未命名')
    await act(async () => { noRole.root.unmount() })
  })

  it('v23：标题已含角色名（新自动标题格式）时不重复追加', async () => {
    const { withRoleSuffix } = await import('../src/sidebar-fork/session-tree/browser/WorkspaceBrowser.tsx')
    expect(withRoleSuffix('修 #77 的真正根因（执行者）', '执行者')).toBe('修 #77 的真正根因（执行者）')
    expect(withRoleSuffix('只有任务', '执行者')).toBe('只有任务（执行者）')
  })

  it('v19：子行不再显示角色标签与工作状态文案；图标悬停提示角色名；右侧只显示相对时间', async () => {
    const then = 1_000_000 - 5 * 60_000
    const { container, root } = await mount({
      childSessionId: 'child-1', title: '实现登录页', roleName: '前端程序员', workLabel: '待处理', running: false, createdAt: then,
    }, { now: 1_000_000 })
    const el = row(container)
    expect(el.querySelector('[class*="roleTag"]')).toBeNull()
    expect(el.textContent).toContain('实现登录页')
    expect(el.textContent).not.toContain('前端程序员')
    expect(el.textContent).not.toContain('待处理')
    expect(el.querySelector('[data-role-icon]')!.getAttribute('title')).toBe('前端程序员')
    // The trailing readout is the same relative time any session row shows.
    expect(el.querySelector('[class*="rowResting"]')!.textContent).toBe(fmt(zh, 'time.minutes', { n: 5 }))
    await act(async () => { root.unmount() })
  })

  it('角色名缺省时图标无悬停提示', async () => {
    const { container, root } = await mount({
      childSessionId: 'child-1', title: '实现登录页', running: false, createdAt: 1,
    })
    expect(row(container).querySelector('[class*="roleTag"]')).toBeNull()
    expect(row(container).querySelector('[data-role-icon]')!.getAttribute('title')).toBeNull()
    await act(async () => { root.unmount() })
  })

  for (const tag of ['button', 'span']) {
    it.each([[false, false], [true, false], [false, true], [true, true]])(
      `子行 ${tag}：自身运行 %s，后代运行 %s`, async (running, descendantRunning) => {
        const { container, root } = await mount({
          childSessionId: 'child-1', title: '实现登录页', roleName: '前端程序员', running, createdAt: 1,
        }, { hasChildren: tag === 'button', descendantRunning })
        const icon = expectRoleActivity(row(container), running, descendantRunning)
        expect(icon.localName).toBe(tag)
        expect(icon.dataset.roleIcon).toBe('coder')
        expect(icon.title).toBe('前端程序员')
        expect(icon.getAttribute('aria-expanded')).toBe(tag === 'button' ? 'false' : null)
        await act(async () => { root.unmount() })
      },
    )
  }

  it('v19：角色图标按 roleName 渲染，运行中子行图标打 data-icon-running；不再显示工作状态文案', async () => {
    const running = await mount({
      childSessionId: 'child-1', title: '实现登录页', roleName: '前端程序员', workLabel: '进行中', running: true, createdAt: 1,
    })
    const el = row(running.container)
    // workLabel no longer renders in the row; the trailing readout is the time.
    expect(el.textContent).not.toContain('进行中')
    expect(el.querySelector('[class*="rowResting"]')!.textContent).not.toContain('进行中')
    // §4.7 v9: the leading cell is the role icon, not a state dot. A running
    // child marks the icon so the CSS animation applies.
    const icon = el.querySelector('[data-role-icon]')
    expect(icon).not.toBeNull()
    expect(icon!.querySelector('[data-state-dot]')).toBeNull()
    expect(icon!.getAttribute('data-icon-running')).toBe('true')
    expect(icon!.getAttribute('title')).toBe('前端程序员')
    await act(async () => { running.root.unmount() })

    const idle = await mount({
      childSessionId: 'child-1', title: '实现登录页', roleName: '前端程序员', running: false, createdAt: 1,
    })
    const idleEl = row(idle.container)
    expect(idleEl.textContent).not.toContain('进行中')
    expect(idleEl.querySelector('[data-icon-running]')).toBeNull()
    await act(async () => { idle.root.unmount() })
  })

  it('按层缩进：深度经 --dsh-router-child-depth 传给 CSS 类计算', async () => {
    const depth1 = await mount({ childSessionId: 'c1', title: 't', running: false, createdAt: 1 }, { depth: 1 })
    expect(row(depth1.container).getAttribute('style')).toContain('--dsh-router-child-depth: 1')
    await act(async () => { depth1.root.unmount() })

    const depth3 = await mount({ childSessionId: 'c3', title: 't', running: false, createdAt: 1 }, { depth: 3 })
    expect(row(depth3.container).getAttribute('style')).toContain('--dsh-router-child-depth: 3')
    await act(async () => { depth3.root.unmount() })
  })

  it('引导线与缩进规则类挂上（CSS modules 哈希后仍存在 routerChildRow）', async () => {
    const mounted = await mount({ childSessionId: 'c1', title: 't', running: false, createdAt: 1 }, { depth: 2 })
    const el = row(mounted.container)
    // The rule class is applied (CSS modules hashes the name but keeps the
    // local-name fragment in the generated class).
    expect(el.className).toMatch(/routerChildRow/)
    await act(async () => { mounted.root.unmount() })
  })

  it('末位子行带 data-tree-last（└），中间子行不带（主干穿过，├）', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(createElement(Fragment, null,
        createElement(RouterChildRow, {
          child: { childSessionId: 'c1', title: '第一个', running: false, createdAt: 1 },
          currentId: undefined, now: 1_000_000, onOpen: vi.fn(), depth: 1, t,
          isLast: false,
        }),
        createElement(RouterChildRow, {
          child: { childSessionId: 'c2', title: '最后一个', running: false, createdAt: 1 },
          currentId: undefined, now: 1_000_000, onOpen: vi.fn(), depth: 1, t,
          isLast: true,
        }),
      ))
    })
    const rows = container.querySelectorAll('[data-row-key^="router-child:"]')
    expect(rows).toHaveLength(2)
    expect(rows[0]!.getAttribute('data-tree-last')).toBeNull()
    expect(rows[1]!.getAttribute('data-tree-last')).toBe('true')
    await act(async () => { root.unmount() })
  })

  it('点击行调用打开会话（回调收到会话 id）', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const onOpen = vi.fn()
    await act(async () => {
      root.render(createElement(RouterChildRow, {
        child: { childSessionId: 'child-9', title: 't', running: false, createdAt: 1 },
        currentId: undefined,
        now: 1,
        onOpen,
        depth: 1,
        t,
      }))
    })
    await act(async () => { row(container).dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(onOpen).toHaveBeenCalledWith('child-9')
    await act(async () => { root.unmount() })
  })

  it('选中的子会话行高亮', async () => {
    const { container, root } = await mount(
      { childSessionId: 'child-1', title: 't', running: false, createdAt: 1 },
      { currentId: 'child-1' },
    )
    const el = row(container)
    expect(el.getAttribute('aria-selected')).toBe('true')
    expect(el.className).toMatch(/selected/)
    await act(async () => { root.unmount() })
  })

  it('v12/v19：角色图标在框外（.rowBox 之外），标题与时间在框内；无角色标签/工作状态文案', async () => {
    const { container, root } = await mount({
      childSessionId: 'child-1', title: '实现登录页', roleName: '前端程序员', workLabel: '进行中', running: false, createdAt: 1,
    })
    const el = row(container)
    const box = el.querySelector('[class*="rowBox"]')!
    expect(box).not.toBeNull()
    // The icon is a direct child of the row, a sibling of the box — not inside it.
    const icon = el.querySelector('[data-role-icon]')!
    expect(icon).not.toBeNull()
    expect(box.contains(icon)).toBe(false)
    expect(el.firstElementChild?.contains(icon) ?? false).toBe(true)
    // The title and the right-hand time live inside the box; the role name and
    // the work label no longer render as text (role name is the icon's hover title).
    expect(box.contains(el.querySelector('[class*="title"]')!)).toBe(true)
    expect(box.contains(el.querySelector('[class*="rowResting"]')!)).toBe(true)
    expect(el.querySelector('[class*="roleTag"]')).toBeNull()
    expect(box.textContent).not.toContain('前端程序员')
    expect(box.textContent).not.toContain('进行中')
    expect(icon.getAttribute('title')).toBe('前端程序员')
    await act(async () => { root.unmount() })
  })

  it('v21：有子孙会话的子行右侧带 (已完成/总数) 徽标；折叠态是循环展开的按钮，展开态是纯文本，叶子行不显示', async () => {
    const onCycleExpand = vi.fn()
    const collapsed = await mount({
      childSessionId: 'child-1', title: '实现登录页', running: false, createdAt: 1_000_000,
    }, { treeChildren: 3, treeDoneChildren: 2, treeState: 'collapsed', onCycleExpand })
    const btn = collapsed.container.querySelector<HTMLButtonElement>('button[data-child-count]')!
    expect(btn).not.toBeNull()
    expect(btn.textContent).toBe('(2/3)')
    expect(btn.getAttribute('data-child-count')).toBe('3')
    expect(btn.getAttribute('data-child-done')).toBe('2')
    expect(btn.getAttribute('aria-label')).toBe(fmt(zh, 'tree.progressAria', { done: 2, total: 3 }))
    // Lives inside the framed box (in the right-hand readout group, after the time).
    const box = collapsed.container.querySelector('[class*="rowBox"]')!
    expect(box.contains(btn)).toBe(true)
    expect(collapsed.container.querySelector('[class*="rowMeta"]')!.contains(btn)).toBe(true)
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(onCycleExpand).toHaveBeenCalledOnce()
    await act(async () => { collapsed.root.unmount() })

    const expanded = await mount({
      childSessionId: 'child-1', title: '实现登录页', running: false, createdAt: 1_000_000,
    }, { treeChildren: 3, treeDoneChildren: 2, treeState: 'all' })
    const plain = expanded.container.querySelector('[data-child-count]')!
    expect(plain).not.toBeNull()
    expect(plain.tagName).toBe('SPAN')
    expect(plain.textContent).toBe('(2/3)')
    await act(async () => { expanded.root.unmount() })

    // A leaf child (no descendants) carries no badge.
    const leaf = await mount({ childSessionId: 'child-2', title: 't', running: false, createdAt: 1_000_000 })
    expect(leaf.container.querySelector('[data-child-count]')).toBeNull()
    await act(async () => { leaf.root.unmount() })
  })

  it('子行用到的键中英双语齐（时间桶与相对时间）', async () => {
    // 时间桶键：相对时间格式化用到的六个桶（词典键带 time. 前缀）。
    for (const key of ['time.now', 'time.minutes', 'time.hours', 'time.days', 'time.months', 'time.years']) {
      expect(zh[key as keyof typeof zh], `zh 缺 ${key}`).toBeDefined()
      expect(en[key as keyof typeof en], `en 缺 ${key}`).toBeDefined()
    }
    // 挂载时的相对时间格式化在两种语言下都能出文案（5 分钟前）。
    const then = 1_000_000 - 5 * 60_000
    const zhRow = await mount({ childSessionId: 'c', title: 't', running: false, createdAt: then }, { now: 1_000_000 })
    expect(row(zhRow.container).textContent).toContain(fmt(zh, 'time.minutes', { n: 5 }))
    await act(async () => { zhRow.root.unmount() })

    const enRow = await mount({ childSessionId: 'c', title: 't', running: false, createdAt: then }, { now: 1_000_000, dict: en })
    expect(row(enRow.container).textContent).toContain(fmt(en, 'time.minutes', { n: 5 }))
    await act(async () => { enRow.root.unmount() })
  })
})

describe('Rows.module.css — 子行引导线与缩进（§4.7 v7）', () => {
  // Resolved against the repo root (process.cwd() under vitest) with a
  // file:// URL so readFileSync accepts it under jsdom, where
  // import.meta.url is not a file: URL.
  const css = readFileSync(
    new URL('./src/sidebar-fork/session-tree/browser/Rows.module.css', `file://${process.cwd()}/`),
    'utf8',
  )

  it('引导线规则类存在且按深度画线（专用规则类，不用 [class*] 子串）', () => {
    expect(css).toMatch(/\.routerChildRow\s*\{[\s\S]*?--dsh-workspace-indent[\s\S]*?\}/)
    expect(css).not.toMatch(/\[class\*=['"]routerChild[^'"]*['"]\]/)
    expect(css).toMatch(/\.routerChildRow::before\s*\{/)
    expect(css).toMatch(/--dsh-router-child-depth/)
  })

  it('树形连接线（§4.7 v10）：只留「父→直接子」连接线，去跨层长树线，缩进 2em', () => {
    // v10: the old cross-level ancestor trunk (repeating gradient spanning
    // (depth-1) columns) is GONE — only each row's own parent-icon-column
    // connector remains.
    expect(css).not.toMatch(/repeating-linear-gradient/)
    // Own trunk: a plain 2px vertical rule in the parent's icon column
    // (`--dsh-router-trunk-x`), bleeding 2px past the row edges so the line
    // stays continuous across the row gap.
    expect(css).toMatch(/\.routerChildRow::before\s*\{[\s\S]*?width:\s*2px[\s\S]*?var\(--dsw-alias-label-caption\)/)
    expect(css).toMatch(/\.routerChildRow::before\s*\{[\s\S]*?top:\s*-2px[\s\S]*?bottom:\s*-2px/)
    // Last sibling stops the trunk at the elbow (└ instead of ├).
    expect(css).toMatch(/\.routerChildRow\[data-tree-last='true'\]::before\s*\{[\s\S]*?bottom:\s*auto/)
    // Elbow arm: the row paints a 2px horizontal rule from the trunk column
    // into the row content, so trunk + arm read as ├ / └.
    expect(css).toContain('--dsh-router-arm-len')
    // Indent: two characters per depth level (2em, ≈28px at 14px font), and
    // every level (depth 1 included) sits one step in from its parent.
    expect(css).toContain('--dsh-router-indent-step: 2em')
    expect(css).toContain('--dsh-router-depth-offset')
    expect(css).toContain('--dsh-workspace-indent: calc(var(--dsh-router-indent-step) * var(--dsh-router-child-depth, 1))')
    // The arm runs from the parent icon column to just short of this row's
    // icon box: one indent step (to the icon centre) minus half the 24px icon
    // box (12px) minus a 2px gap — it stops beside the glyph, never runs into
    // the icon.
    expect(css).toContain('--dsh-router-arm-len: calc(var(--dsh-router-indent-step) - 12px - 2px)')
    // The trunk column is derived from the same variables (padding − paint
    // inset + the icon cell's margin and half the icon), never a bare pixel.
    expect(css).toMatch(/--dsh-router-trunk-x:[\s\S]*?--dsh-sidebar-row-padding/)
    // The old diagonal wedge is gone.
    expect(css).not.toMatch(/to bottom right/)
  })

  it('v7/v11：每行框在 .rowBox 上（单层 0.5px 发丝线 inset 边框 + margin-block）；角色图标在框外', () => {
    // The hairline frame rides on the inner `.rowBox` (§4.7 v12), not the row.
    const frameMatch = css.match(/\.rowBox\s*\{([^}]*)\}/)
    expect(frameMatch).not.toBeNull()
    const shadowDecl = frameMatch![1].match(/box-shadow:[^;]*/)![0]
    expect(shadowDecl).toContain('inset 0 0 0 0.5px')
    expect(shadowDecl.includes(',')).toBe(false)
    expect(shadowDecl).not.toContain('paint-inset')
    expect(css).toContain('border-radius: var(--dsw-radius-md)')
    // The selection frame steps up one border token.
    expect(css).toContain('.rowBox.selected')
    // The row is a flex line [icon cell][box]; v15: the box is content-sized
    // (flex: 0 1 auto) so it hugs the title instead of filling the row, and it
    // carries horizontal padding.
    // v19: the box stretches (flex: 1) so every row's frame is the same width
    // and right-aligned — it no longer sizes to the title.
    expect(css).toMatch(/\.rowBox\s*\{[^}]*flex:\s*1\s*;/)
    expect(css).toMatch(/\.rowBox\s*\{[^}]*padding-inline:\s*8px/)
    // The childBadge resets the UA button box — no border, no background fill.
    expect(css).toMatch(/\.childBadge\s*\{[^}]*border:\s*0/)
    expect(css).toMatch(/\.childBadge\s*\{[^}]*background:\s*none/)
    expect(css).toMatch(/\.childBadge\s*\{[^}]*padding:\s*0/)
  })

  it('v11：活跃子行加 data-row-running，CSS 有低对比背景规则', async () => {
    const running = await mount({
      childSessionId: 'child-run', title: '子会话', running: true, createdAt: 1,
    })
    expect(row(running.container).getAttribute('data-row-running')).toBe('true')
    await act(async () => { running.root.unmount() })

    const idle = await mount({ childSessionId: 'child-idle', title: '子会话', running: false, createdAt: 1 })
    expect(row(idle.container).getAttribute('data-row-running')).toBeNull()
    await act(async () => { idle.root.unmount() })

    expect(css).toContain("[data-row-running='true']")
    expect(css).toContain('--dsw-alias-state-business-primary')
  })
})
