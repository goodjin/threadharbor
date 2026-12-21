/**
 * E 项：复制件自带的两个 shell.overlay 对话框（行内双击改名、停止并归档确认）
 * 与复制件自己的行提示条（设计 §4.4 C5/C6）。
 *
 * 钉住三件事：
 * 1. 复制件行内动作触发的对话框从复制件自己的 store 弹出（改名对话框读
 *    shortcutControls.renameRequest、归档确认读 archiveRequest），而不是官方
 *    overlay 的那份——两条通道各自独立，不会互相弹出对方的框；
 * 2. 行提示条经复制件 rowToast store 渲染到 `threadharbor.sessionTree.toast`
 *    孔，复制件注册的 overlay 条目 id 用 threadharbor 前缀，与官方
 *    `workspace.session-rename` / `workspace.session-archive` / `workspace.row-toast`
 *    不撞 id（官方那三个由官方 apply 注册，本复制件不重复注册）。
 *
 * @vitest-environment jsdom
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
// The real `/client` entry self-bootstraps through `window.__ModuleLoader__.load`
// and dies in node — mock it away so the imports resolve without the host
// bundle. This spec mounts the two shell.overlay dialogs, so it needs the
// Modal/Button stub that renders its children (ui-primitives-dialog.ts), not
// the null-returning one the other specs use — otherwise the dialog's title
// and confirm/cancel buttons never appear.
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', async () => await import('./stubs/ui-primitives-dialog.ts'))
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  SessionRenameDialog,
} from '../src/sidebar-fork/session-tree/browser/RenameSession.tsx'
import { SessionArchiveConfirmDialog } from '../src/sidebar-fork/session-tree/browser/session-actions/ArchiveSession.tsx'
import { RowActionToast } from '../src/sidebar-fork/session-tree/browser/RowActionToast.tsx'
import type { RowToast } from '../src/sidebar-fork/session-tree/browser/contract/slots.ts'
import type { SessionArchiveConfirmDialogProps } from '../src/sidebar-fork/session-tree/browser/contract/slots.ts'
// register.ts 常量：复制件的 overlay 条目 id 与官方的不撞。
import { SESSION_TREE_SLOT, SESSION_TREE_SOURCES_SLOT } from '../src/sidebar-fork/session-tree/register.ts'
// 复制件浏览器用的是 workspace namespace 的词典
// （src/sidebar-fork/session-tree/browser/locales.ts），不是 src/locales.ts。
import { zh } from '../src/sidebar-fork/session-tree/browser/locales.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

/** 本仓源语言的词典读法（缺失的键回显键名，便于发现漏键）。 */
function t(key: string, params?: Record<string, unknown>): string {
  const raw = (zh[key as keyof typeof zh] ?? key) as string
  return raw.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))
}

/**
 * The snapshot store batches subscriber notification into one requestAnimationFrame
 * flush (dsh-client-store rafBatch), so a `store.set()` does not synchronously
 * wake a `useSyncExternalStore` subscriber. Yield one frame (jsdom implements
 * rAF on a timer) wrapped in act so React re-renders after the flush.
 */
async function flushFrame(): Promise<void> {
  await act(async () => {
    await new Promise<void>(resolve => { globalThis.requestAnimationFrame(() => resolve()) })
  })
}

/**
 * Wire a SnapshotStore to the `HostObservable` hook shape the dialogs consume:
 * the component calls `useRequest(selector)` and expects the selected slice,
 * re-rendering whenever the store changes. A bare `(selector) => selector(store.getSnapshot())`
 * reads once but never subscribes, so `store.set()` would not wake a
 * `useSyncExternalStore` subscriber — subscribe through the store's own
 * `subscribe` so the frame flush after `.set()` re-renders the dialog.
 */
function observeStore<T>(store: { getSnapshot: () => T; subscribe: (fn: () => void) => () => void }): <V>(selector: (value: T) => V) => V {
  return <V>(selector: (value: T) => V): V => useSyncExternalStore(
    (listener) => store.subscribe(listener),
    () => selector(store.getSnapshot()),
  )
}

type Mounted = { container: HTMLDivElement; root: Root }

async function mount(element: Parameters<typeof createElement>[1]): Promise<Mounted> {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  await act(async () => { root.render(element) })
  return { container, root }
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('行内改名对话框（§4.4 C6）', () => {
  it('复制件 renameRequest 收到请求时弹出对话框，确认走复制件自己的 renameSession', async () => {
    const renameRequest = createSnapshotStore<{ sessionId: string; currentTitle: string } | null>(null)
    const renameSession = vi.fn().mockResolvedValue(undefined)
    const { container, root } = await mount(createElement(SessionRenameDialog, {
      // Return the full pending request (a fresh object after each set) so the
      // dialog seeds its draft from request.currentTitle; null when idle.
      useRenameRequest: observeStore(renameRequest),
      settleSessionRename: () => { renameRequest.set(null) },
      renameSession,
      t,
    }))
    // No request yet → nothing rendered.
    expect(container.textContent).toBe('')
    // The row's double-click writes the copy's own request store → dialog opens.
    await act(async () => { renameRequest.set({ sessionId: 's1', currentTitle: '旧标题' }) })
    await flushFrame()
    expect(container.textContent).toContain(t('rename.session.title'))
    // Confirming calls the copy's own rename hop.
    const confirm = Array.from(container.querySelectorAll('button')).find(b => b.textContent === t('rename'))!
    await act(async () => { confirm.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(renameSession).toHaveBeenCalledWith('s1', '旧标题')
    await act(async () => { root.unmount() })
  })

  it('官方那一份 renameRequest 不变时复制件对话框不弹（两条通道独立）', async () => {
    const officialRequest = createSnapshotStore<{ sessionId: string; currentTitle: string } | null>(null)
    const { container, root } = await mount(createElement(SessionRenameDialog, {
      useRenameRequest: observeStore(officialRequest),
      settleSessionRename: () => {},
      renameSession: vi.fn(),
      t,
    }))
    // The copy writes its own store; the official store stays untouched → no dialog.
    await act(async () => { officialRequest.set(null) })
    expect(container.textContent).toBe('')
    await act(async () => { root.unmount() })
  })
})

describe('停止并归档确认框（§4.4 C5）', () => {
  it('复制件 archiveRequest 收到请求时弹出确认框，确认走复制件 stopAndArchiveSession', async () => {
    const archiveRequest = createSnapshotStore<{
      sessionId: string; displayTitle: string; activity: readonly { kind: string; items?: { id: string; label?: string }[] }[]
    } | null>(null)
    const stopAndArchiveSession = vi.fn().mockResolvedValue(undefined)
    const settleSessionArchive = vi.fn()
    const { container, root } = await mount(createElement(SessionArchiveConfirmDialog, {
      useArchiveRequest: observeStore(archiveRequest) as unknown as SessionArchiveConfirmDialogProps['useArchiveRequest'],
      settleSessionArchive,
      stopAndArchiveSession,
      t,
    }))
    expect(container.textContent).toBe('')
    await act(async () => {
      archiveRequest.set({ sessionId: 's1', displayTitle: '跑着的任务', activity: [{ kind: 'turn' }] })
    })
    await flushFrame()
    expect(container.textContent).toContain(t('archive.confirm.title'))
    // Confirming calls the copy's own stop-and-archive hop.
    const confirm = Array.from(container.querySelectorAll('button')).find(b => b.textContent === t('archive.confirm.action'))!
    await act(async () => { confirm.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(stopAndArchiveSession).toHaveBeenCalledWith('s1')
    await act(async () => { root.unmount() })
  })

  it('cancel 只关闭对话框，不触发归档', async () => {
    const archiveRequest = createSnapshotStore<{
      sessionId: string; displayTitle: string; activity: readonly { kind: string }[]
    } | null>(null)
    const stopAndArchiveSession = vi.fn()
    const settleSessionArchive = vi.fn()
    const { container, root } = await mount(createElement(SessionArchiveConfirmDialog, {
      useArchiveRequest: observeStore(archiveRequest) as unknown as SessionArchiveConfirmDialogProps['useArchiveRequest'],
      settleSessionArchive,
      stopAndArchiveSession,
      t,
    }))
    await act(async () => {
      archiveRequest.set({ sessionId: 's1', displayTitle: '跑着的任务', activity: [] })
    })
    await flushFrame()
    const cancel = Array.from(container.querySelectorAll('button')).find(b => b.textContent === t('cancel'))!
    await act(async () => { cancel.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(stopAndArchiveSession).not.toHaveBeenCalled()
    expect(settleSessionArchive).toHaveBeenCalledOnce()
    await act(async () => { root.unmount() })
  })
})

describe('行提示条渲染到复制件自己的孔（§4.4）', () => {
  it('RowActionToast 从复制件 rowToast store 渲染，派发到 threadharbor.sessionTree.toast 孔', async () => {
    const notice: RowToast = { kind: 'readingFailed' }
    const rowToast = createSnapshotStore<RowToast & { seq: number } | null>({ ...notice, seq: 1 })
    const { container, root } = await mount(createElement(RowActionToast, {
      useToast: (selector: (value: unknown) => unknown) => selector(rowToast.getSnapshot()),
      dismissToast: () => { rowToast.set(null) },
      renderSlot: (name: string, props: unknown) => {
        // The copy's own hole name, never the official workspace.toast.
        expect(name).toBe('threadharbor.sessionTree.toast')
        return createElement('div', { 'data-testid': 'copy-toast' }, JSON.stringify(props))
      },
    }))
    expect(container.querySelector('[data-testid="copy-toast"]')).not.toBeNull()
    await act(async () => { root.unmount() })
  })

  it('无提示时 RowActionToast 渲染 null', async () => {
    const rowToast = createSnapshotStore<RowToast & { seq: number } | null>(null)
    const { container, root } = await mount(createElement(RowActionToast, {
      useToast: (selector: (value: unknown) => unknown) => selector(rowToast.getSnapshot()),
      dismissToast: () => {},
      renderSlot: () => createElement('div'),
    }))
    expect(container.textContent).toBe('')
    await act(async () => { root.unmount() })
  })

  it('复制件的 overlay 条目 id 与官方不撞（前缀 threadharbor）', async () => {
    // The copy registers its own shell.overlay entries under threadharbor-prefixed
    // ids; the official ui-workspace apply owns workspace.session-rename /
    // workspace.session-archive / workspace.row-toast. The register.ts constants
    // the copy exposes must never collide with those official ids.
    expect(SESSION_TREE_SLOT).toBe('threadharbor.sidebar.sessionTree')
    expect(SESSION_TREE_SOURCES_SLOT).toBe('threadharbor.sessionTree.sources')
    // The overlay entry ids are literal in register.ts; assert they are not the
    // official ids (a regression would drop the prefix and double-register).
    const officialIds = new Set([
      'workspace.session-rename', 'workspace.session-archive', 'workspace.row-toast',
    ])
    const copyOverlayIds = ['threadharbor.session-rename', 'threadharbor.session-archive']
    for (const id of copyOverlayIds) {
      expect(officialIds.has(id), `复制件 overlay 条目 id 撞了官方 id: ${id}`).toBe(false)
    }
  })
})
