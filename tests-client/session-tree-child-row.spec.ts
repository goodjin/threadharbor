/**
 * 子行渲染（RouterChildRow，设计 §4.7 / §8）。
 *
 * 钉住用户已定的子行展示口径：会话标题为主标题、角色名小标签、工作状态标签、
 * 运行点（running 时出现，idle 不画）、按层缩进（--dsh-workspace-indent，每
 * 层 12px）、点击行调用打开会话。子行不挂拖拽/菜单/置顶/归档——是叶子展示。
 *
 * @vitest-environment jsdom
 */

import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement, Fragment } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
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
}, options: { currentId?: string; depth?: number; now?: number; dict?: typeof zh } = {}): Promise<Mounted> {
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

    const blank = await mount({ childSessionId: 'child-2', title: '', running: false, createdAt: 1 })
    expect(row(blank.container).textContent).toContain('child-2')
    await act(async () => { blank.root.unmount() })
  })

  it('标题取不到时回退角色名，再回退会话 id（N4/N5）', async () => {
    const withRole = await mount({
      childSessionId: 'child-3', title: '', roleName: '前端程序员', running: false, createdAt: 1,
    })
    const el = row(withRole.container)
    // 主标题位显示角色名（同时角色标签也在），不显示会话 id。
    const titleEl = el.querySelector('[class*="title"]')!
    expect(titleEl.textContent).toBe('前端程序员')
    await act(async () => { withRole.root.unmount() })

    const noRole = await mount({ childSessionId: 'child-4', title: '', running: false, createdAt: 1 })
    expect(row(noRole.container).querySelector('[class*="title"]')!.textContent).toBe('child-4')
    await act(async () => { noRole.root.unmount() })
  })

  it('角色名作小标签显示在标题旁', async () => {
    const { container, root } = await mount({
      childSessionId: 'child-1', title: '实现登录页', roleName: '前端程序员', running: false, createdAt: 1,
    })
    const el = row(container)
    const tag = el.querySelector('[class*="roleTag"]')
    expect(tag).not.toBeNull()
    expect(tag!.textContent).toBe('前端程序员')
    // 标签出现在标题之后。
    expect(el.textContent!.indexOf('实现登录页')).toBeLessThan(el.textContent!.indexOf('前端程序员'))
    await act(async () => { root.unmount() })
  })

  it('角色名缺省时不画标签', async () => {
    const { container, root } = await mount({
      childSessionId: 'child-1', title: '实现登录页', running: false, createdAt: 1,
    })
    expect(row(container).querySelector('[class*="roleTag"]')).toBeNull()
    await act(async () => { root.unmount() })
  })

  it('工作状态标签照常显示；运行中与空闲都不崩（状态点由原语渲染，stub 为空）', async () => {
    const running = await mount({
      childSessionId: 'child-1', title: '实现登录页', workLabel: '进行中', running: true, createdAt: 1,
    })
    const el = row(running.container)
    expect(el.textContent).toContain('进行中')
    // v7: the running dot is enlarged (16px ongoing spinner) to match the
    // parent rows.
    const dot = el.querySelector('[data-state-dot="ongoing"]')
    expect(dot).not.toBeNull()
    expect(dot!.getAttribute('data-state-dot-size')).toBe('16')
    await act(async () => { running.root.unmount() })

    const idle = await mount({
      childSessionId: 'child-1', title: '实现登录页', running: false, createdAt: 1,
    })
    // 空闲无工作状态标签，回退到相对时间（createdAt 很旧 → 年桶）。
    expect(row(idle.container).textContent).not.toContain('进行中')
    expect(row(idle.container).querySelector('[data-state-dot]')).toBeNull()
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

  it('引导线规则类存在且按深度画线（depth 1 也画）', () => {
    // 专用规则类（不是 [class*=…] 子串匹配，CSS modules 哈希后照样命中）
    expect(css).toMatch(/\.routerChildRow\s*\{[\s\S]*?--dsh-workspace-indent[\s\S]*?\}/)
    // 引导线伪元素按 --dsh-router-child-depth 铺满整列，depth 1 也有一条线
    expect(css).toMatch(/\.routerChildRow::before\s*\{/)
    expect(css).toMatch(/--dsh-router-child-depth/)
    // v7：引导线换用更深一档的 border token（用户要求「稍微深一点颜色」）。
    expect(css).toMatch(/--dsw-alias-border-l3/)
  })

  it('树形连接线：肘线伪元素、主干列变量、末位子行收住主干（├/└）', () => {
    // The elbow layer: ::after draws one rounded-corner elbow per child row.
    expect(css).toMatch(/\.routerChildRow::after\s*\{/)
    // The trunk column is computed from the sidebar variables (the parent's
    // arrow column), not hard-coded pixels.
    expect(css).toMatch(/--dsh-router-trunk-x/)
    expect(css).toMatch(/--dsh-sidebar-row-padding/)
    // Middle siblings let the trunk run through; the last sibling (rendered
    // with data-tree-last) stops it at the elbow.
    expect(css).toMatch(/\.routerChildRow\[data-tree-last='true'\]::after\s*\{/)
    // Connectors never intercept clicks or tint row backgrounds.
    expect(css).toMatch(/\.routerChildRow::after\s*\{[\s\S]*?pointer-events:\s*none/)
    // Depth 1 has no ancestor trunks (its own elbow only).
    expect(css).toMatch(/\.routerChildRow\[data-depth='1'\]::before\s*\{[\s\S]*?background-image:\s*none/)
  })

  it('不再用 [class*=\'routerChild\'] 子串匹配（哈希后会失效）', () => {
    expect(css).not.toMatch(/\[class\*=['"]routerChild['"]\]/)
  })

  it('v7：主干是干净的 2px 竖线（repeating-linear-gradient，非对角渐变楔）', () => {
    // The old diagonal wedge is gone; the trunk is a repeating gradient
    // whose stripe is 2px and whose period is one indent step.
    expect(css).not.toMatch(/to bottom right/)
    expect(css).toContain('repeating-linear-gradient')
    expect(css).toContain('var(--dsw-alias-border-l3) 2px')
    // The trunk bleeds past the row edges so it stays continuous across the
    // row gap introduced by the frame.
    expect(css).toContain('inset-block: -2px')
  })

  it('v7：肘线是圆角 └（--dsh-router-elbow-radius 硬停带），不是斜楔', () => {
    expect(css).toContain('--dsh-router-elbow-radius')
    expect(css).toContain('var(--dsw-alias-border-l3) calc(100% - var(--dsh-router-elbow-radius))')
  })

  it('v7：每行一个框 + 行间距（inset 1px 边框 + margin-block）', () => {
    expect(css).toContain('margin-block: 2px')
    expect(css).toContain('inset 0 0 0 1px')
    expect(css).toContain('border-radius: var(--dsw-radius-md)')
    expect(css).toContain('overflow: hidden')
    // The selected frame steps up one border token; the drag preview opts out.
    expect(css).toContain('.sessionRow.selected,')
    expect(css).toContain('.routerChildRow.selected')
    expect(css).toContain('.dragPreview')
  })
})
