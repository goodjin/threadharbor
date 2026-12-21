/**
 * View store and pin-order forwarding coverage (design §4.3 C1/C2, §4.4).
 *
 * The view store persists grouping/ordering/archived-filter under the fork's
 * own key; the pin-order helpers compute account memberships for fork/pin
 * order writes. Both are pure logic — no rendering needed.
 *
 * @vitest-environment jsdom
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createWorkspaceViewStore } from '../src/sidebar-fork/session-tree/browser/stores.ts'
import { seedPersistedKeyFromOfficial } from '../src/sidebar-fork/session-tree/register.ts'
// register.ts reaches the copied browser chain (primitives `/client` self-bootstraps
// through window.__ModuleLoader__); mock it away so the import resolves.
// Use the SAME render stub as session-tree-row.spec.tsx: vitest isolates mocks
// per file but shares the module registry within a worker run, so two specs
// mocking the same specifier with different factories would clobber each other
// when run together — one stub keeps them consistent.
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', async () => await import('./stubs/ui-primitives-render.ts'))
import { pinOrderAccounts, pinOrderSource } from '../src/sidebar-fork/session-tree/browser/pin-order.ts'
import { UNGROUPED_KEY } from '../src/sidebar-fork/session-tree/browser/tree.ts'
import { FLAT_SESSION_ORDER_KEY } from '../src/sidebar-fork/session-tree/browser/stores.ts'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'

// Distinct localStorage keys per test: the store persists under its key,
// and a shared key would cross-pollute state between tests.
let keySeq = 0
function freshKey(): string {
  keySeq += 1
  return `test.view.store.${keySeq}`
}

beforeEach(() => {
  localStorage.clear()
})

// ---------------------------------------------------------------------------
// View store: independent key + first seed
// ---------------------------------------------------------------------------

describe('createWorkspaceViewStore — 独立键与首次种子', () => {
  it('默认状态：workspace 分组、updated 排序、默认归档过滤', () => {
    const store = createWorkspaceViewStore(freshKey()).create()
    const state = store.getSnapshot()
    expect(state.groupBy).toBe('workspace')
    expect(state.orderBy).toBe('updated')
    expect(state.archivedFilter).toBe('default')
    expect(state.groupExpansion).toEqual({})
    expect(state.sessionOrderByAccount).toEqual({})
  })

  it('不同持久化键互不影响', () => {
    const a = createWorkspaceViewStore(freshKey()).create()
    const b = createWorkspaceViewStore(freshKey()).create()
    a.actions.setGroupBy('flat')
    expect(b.getSnapshot().groupBy).toBe('workspace')
  })

  it('首次种子：复制件键为空时从官方键整份复制（§4.4 C1）', () => {
    const officialKey = freshKey()
    const copyKey = freshKey()
    localStorage.setItem(officialKey, JSON.stringify({ groupBy: 'flat', orderBy: 'updated', archivedFilter: 'show' }))
    // 模拟首次启动：复制件键还没有值，从官方键种子后建 store。
    seedPersistedKeyFromOfficial(copyKey, officialKey)
    const store = createWorkspaceViewStore(copyKey).create()
    const state = store.getSnapshot()
    expect(state.groupBy).toBe('flat')
    expect(state.archivedFilter).toBe('show')
  })

  it('首次种子：复制件键已有值时不被官方键覆盖', () => {
    const officialKey = freshKey()
    const copyKey = freshKey()
    localStorage.setItem(officialKey, JSON.stringify({ groupBy: 'flat' }))
    localStorage.setItem(copyKey, JSON.stringify({ groupBy: 'workspace' }))
    seedPersistedKeyFromOfficial(copyKey, officialKey)
    const store = createWorkspaceViewStore(copyKey).create()
    expect(store.getSnapshot().groupBy).toBe('workspace')
  })

  it('首次种子：官方键不存在时不凭空造复制件键', () => {
    const copyKey = freshKey()
    seedPersistedKeyFromOfficial(copyKey, 'dsh.workspace.view.v5.does-not-exist')
    expect(localStorage.getItem(copyKey)).toBeNull()
  })

  it('setGroupBy 写入分组模式', () => {
    const store = createWorkspaceViewStore(freshKey()).create()
    store.actions.setGroupBy('flat')
    expect(store.getSnapshot().groupBy).toBe('flat')
  })

  it('setOrderBy manual 时从 initialOrders 播种', () => {
    const store = createWorkspaceViewStore(freshKey()).create()
    const orders = { 'ws-1': ['s1', 's2'], '': ['s3'] }
    store.actions.setOrderBy('manual', orders)
    const state = store.getSnapshot()
    expect(state.orderBy).toBe('manual')
    expect(state.sessionOrderByAccount).toEqual(orders)
  })

  it('setOrderBy updated 时清空手动排序', () => {
    const store = createWorkspaceViewStore(freshKey()).create()
    store.actions.setOrderBy('manual', { 'ws-1': ['s1'] })
    store.actions.setOrderBy('updated', {})
    const state = store.getSnapshot()
    expect(state.orderBy).toBe('updated')
    expect(state.sessionOrderByAccount).toEqual({})
  })

  it('setArchivedFilter 写入归档过滤', () => {
    const store = createWorkspaceViewStore(freshKey()).create()
    store.actions.setArchivedFilter('show')
    expect(store.getSnapshot().archivedFilter).toBe('show')
    store.actions.setArchivedFilter('only')
    expect(store.getSnapshot().archivedFilter).toBe('only')
  })

  it('setGroupExpanded 写入展开状态', () => {
    const store = createWorkspaceViewStore(freshKey()).create()
    store.actions.setGroupExpanded('ws-1', true)
    expect(store.getSnapshot().groupExpansion['ws-1']).toBe(true)
    store.actions.setGroupExpanded('ws-1', false)
    expect(store.getSnapshot().groupExpansion['ws-1']).toBe(false)
  })

  it('setSessionOrder 写入手动排序并切到 manual', () => {
    const store = createWorkspaceViewStore(freshKey()).create()
    store.actions.setSessionOrder('ws-1', ['s2', 's1'], {})
    const state = store.getSnapshot()
    expect(state.orderBy).toBe('manual')
    expect(state.sessionOrderByAccount['ws-1']).toEqual(['s2', 's1'])
  })

  it('pinSessionOrder 把 pin 的会话提到最前', () => {
    const store = createWorkspaceViewStore(freshKey()).create()
    // Seed manual order first.
    store.actions.setOrderBy('manual', { 'ws-1': ['s1', 's2', 's3'] })
    // Pin s3 — it should move to front.
    const source = {
      members: { 'ws-1': ['s1', 's2', 's3'] },
      summaries: {} as Record<string, { updatedAt: number }>,
      rowState: { pinnedSessionIds: new Set(['s3']), archivedSessionIds: [] as string[] },
    }
    store.actions.pinSessionOrder('s3', ['ws-1'], source)
    const order = store.getSnapshot().sessionOrderByAccount['ws-1']
    expect(order[0]).toBe('s3')
    expect(order).toContain('s1')
    expect(order).toContain('s2')
  })

  it('placeForkOrder 把分叉子会话插到源会话下方', () => {
    const store = createWorkspaceViewStore(freshKey()).create()
    store.actions.setOrderBy('manual', { 'ws-1': ['s1', 's3'] })
    const source = {
      members: { 'ws-1': ['s1', 's3'] },
      summaries: {} as Record<string, { updatedAt: number }>,
      rowState: { pinnedSessionIds: [] as string[], archivedSessionIds: [] as string[] },
    }
    // Fork s2 from s1 — should insert s2 right after s1 (relative order is the
    // contract; the fork child joins the end of the account first).
    store.actions.placeForkOrder('s2', 's1', ['ws-1'], source)
    const order = store.getSnapshot().sessionOrderByAccount['ws-1']
    expect(order).toEqual(['s2', 's1', 's3'])
  })

  it('placeForkOrder 在 non-manual 模式下不写入', () => {
    const store = createWorkspaceViewStore(freshKey()).create()
    // Default is 'updated' (non-manual).
    const source = {
      members: { 'ws-1': ['s1'] },
      summaries: {} as Record<string, { updatedAt: number }>,
      rowState: { pinnedSessionIds: [] as string[], archivedSessionIds: [] as string[] },
    }
    store.actions.placeForkOrder('s2', 's1', ['ws-1'], source)
    // No manual order written.
    expect(store.getSnapshot().sessionOrderByAccount['ws-1']).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// Pin-order: account membership computation
// ---------------------------------------------------------------------------

/** Minimal WorkspaceView for tests. */
function workspace(id: string, sessionIds: string[]): WorkspaceView {
  return {
    workspaceId: id,
    title: id,
    path: `/tmp/${id}`,
    sessionIds: sessionIds as SessionId[],
    createdAt: 0,
    updatedAt: 0,
  } as unknown as WorkspaceView
}

/** Minimal SessionListState for tests (enough for sessionMemberIds). */
function sessionList(ids: string[]): { ids: SessionId[]; byId: Record<string, unknown> } {
  return {
    ids: ids as SessionId[],
    byId: Object.fromEntries(ids.map(id => [id, {
      id,
      title: id,
      blank: false,
      pinned: false,
      archived: false,
      running: false,
      completed: false,
      failed: false,
      updatedAt: 0,
      createdAt: 0,
      retainedBy: { mainView: 0 },
    }])),
  } as unknown as { ids: SessionId[]; byId: Record<string, unknown> }
}

describe('pinOrderSource — 账户成员计算', () => {
  it('包含每个工作区、未分组和扁平列表', () => {
    const workspaces = [workspace('ws-1', ['s1', 's2']), workspace('ws-2', ['s3'])]
    const list = sessionList(['s1', 's2', 's3', 's4'])
    const source = pinOrderSource(workspaces, list as never, { pinnedSessionIds: new Set(), archivedSessionIds: [] })
    expect(source.members['ws-1']).toEqual(['s1', 's2'])
    expect(source.members['ws-2']).toEqual(['s3'])
    // s4 is not in any workspace → Ungrouped.
    expect(source.members[UNGROUPED_KEY]).toEqual(['s4'])
    // Flat list has all.
    expect(source.members[FLAT_SESSION_ORDER_KEY]).toEqual(['s1', 's2', 's3', 's4'])
  })

  it('空工作区列表时所有会话归 Ungrouped', () => {
    const list = sessionList(['s1', 's2'])
    const source = pinOrderSource([], list as never, { pinnedSessionIds: new Set(), archivedSessionIds: [] })
    expect(source.members[UNGROUPED_KEY]).toEqual(['s1', 's2'])
    expect(source.members[FLAT_SESSION_ORDER_KEY]).toEqual(['s1', 's2'])
  })
})

describe('pinOrderAccounts — pin/fork 涉及的账户', () => {
  it('会话在工作区 ws-1 下 → 返回 [ws-1, FLAT]', () => {
    const workspaces = [workspace('ws-1', ['s1'])]
    const accounts = pinOrderAccounts(workspaces, 's1' as SessionId)
    expect(accounts).toEqual(['ws-1', FLAT_SESSION_ORDER_KEY])
  })

  it('会话不在任何工作区 → 返回 [UNGROUPED, FLAT]', () => {
    const accounts = pinOrderAccounts([], 's-orphan' as SessionId)
    expect(accounts).toEqual([UNGROUPED_KEY, FLAT_SESSION_ORDER_KEY])
  })
})
