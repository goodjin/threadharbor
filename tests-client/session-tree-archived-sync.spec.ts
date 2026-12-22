/**
 * C5 two-way archived-filter sync and C2 pin/fork order-forward coverage.
 *
 * The registration layer wraps the copy's `applyArchivedFilter` so one write
 * lands on both the copy's persisted key and the official one (design §4.4
 * C5); the row-action toast's "show archived" writes both stores directly.
 * The pin/fork forward mirrors the official view actions onto the copy's
 * store so the persisted order stays in lockstep (§4.3 C2). Both are pure
 * logic — no rendering needed. The C2 block exercises the production wrapper
 * from register.ts (wrapped in a function declaration so the mock above is
 * already in place when the module body evaluates).
 *
 * @vitest-environment jsdom
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
// Pulling in register.ts reaches the copied browser chain, which imports the
// `/client` subpath of dsh-client-ui-primitives — a rolldown bundle that
// self-bootstraps through `window.__ModuleLoader__.load` on evaluation. Mock it
// away so the import resolves without running that bootstrap.
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', async () => await import('./stubs/ui-primitives-client.ts'))
import {
  createWorkspaceViewStore,
  type WorkspaceViewStoreActions,
} from '../src/sidebar-fork/session-tree/browser/stores.ts'
import {
  installArchivedFilterMemorySync,
  installArchivedFilterMirror,
  wrapViewOrderForward,
} from '../src/sidebar-fork/session-tree/register.ts'
import { pinOrderSource } from '../src/sidebar-fork/session-tree/browser/pin-order.ts'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'

/** Both persisted keys the two stores write under (register.ts constants). */
const COPY_KEY = 'dsh.workspace.view.v5.threadharbor'
const OFFICIAL_KEY = 'dsh.workspace.view.v5'


/**
 * Read the archived-filter field of a persisted blob. The engine writes the
 * whole state as the JSON value; the registration layer writes the official
 * key as { ...state, archivedFilter } (see register.ts).
 */
function persistedFilter(key: string): unknown {
  const raw = window.localStorage.getItem(key)
  if (raw === null) return undefined
  const parsed = JSON.parse(raw) as { archivedFilter?: unknown, state?: { archivedFilter?: unknown } }
  return parsed.archivedFilter ?? parsed.state?.archivedFilter
}

/** Minimal SessionListState for pinOrderSource (all members known). */
function sessionList(ids: string[]): SessionListState {
  return {
    ids: ids as SessionId[],
    byId: Object.fromEntries(ids.map(id => [id, {
      id, title: id, blank: false, pinned: false, archived: false,
      running: false, completed: false, failed: false, updatedAt: 0, createdAt: 0,
      origin: 'user' as const, retainedBy: { mainView: 1 },
    }])),
  } as unknown as SessionListState
}
function workspace(id: string, sessionIds: string[]): WorkspaceView {
  return {
    workspaceId: id, title: id, path: `/tmp/${id}`,
    sessionIds: sessionIds as SessionId[], createdAt: 0, updatedAt: 0,
  } as unknown as WorkspaceView
}

beforeEach(() => {
  window.localStorage.clear()
})

// ---------------------------------------------------------------------------
// C5: the two-way archived-filter mirror
// ---------------------------------------------------------------------------

describe('归档过滤双向镜像（C5）', () => {
  it('复制件 setArchivedFilter 持久化到独立键', () => {
    const store = createWorkspaceViewStore(COPY_KEY).create()
    store.actions.setArchivedFilter('show')
    expect(store.getSnapshot().archivedFilter).toBe('show')
    // The store persists the whole state under its key.
    expect(persistedFilter(COPY_KEY)).toBe('show')
    // Nothing lands on the official key through a plain local write.
    expect(window.localStorage.getItem(OFFICIAL_KEY)).toBeNull()
  })

  it('applyArchivedFilter 经镜像同时写入复制件与官方键（保留官方其它字段）', () => {
    // The official engine persists the whole state as the JSON value; the
    // official blob carries fields beyond archivedFilter that must survive.
    window.localStorage.setItem(OFFICIAL_KEY, JSON.stringify({
      groupBy: 'flat', orderBy: 'manual', archivedFilter: 'default',
    }))
    const handle = createWorkspaceViewStore(COPY_KEY)
    const store = handle.create()
    installArchivedFilterMirror(store.actions, OFFICIAL_KEY)
    store.actions.applyArchivedFilter('show')
    expect(store.getSnapshot().archivedFilter).toBe('show')
    const official = JSON.parse(window.localStorage.getItem(OFFICIAL_KEY) ?? '{}')
    expect(official.archivedFilter).toBe('show')
    expect(official.groupBy).toBe('flat')
    expect(official.orderBy).toBe('manual')
  })

  it('官方键从未写入时不凭空创建，只写复制件自己的状态', () => {
    // Official list never mounted: raw is null, the mirror must return
    // without fabricating an official blob (register.ts contract).
    const store = createWorkspaceViewStore(COPY_KEY).create()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    installArchivedFilterMirror(store.actions, OFFICIAL_KEY)
    store.actions.applyArchivedFilter('show')
    expect(store.getSnapshot().archivedFilter).toBe('show')
    expect(window.localStorage.getItem(OFFICIAL_KEY)).toBeNull()
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('官方键内容不可解析时跳过镜像并告警，不覆盖官方键', () => {
    window.localStorage.setItem(OFFICIAL_KEY, '{not json')
    const store = createWorkspaceViewStore(COPY_KEY).create()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    installArchivedFilterMirror(store.actions, OFFICIAL_KEY)
    store.actions.applyArchivedFilter('show')
    expect(store.getSnapshot().archivedFilter).toBe('show')
    // The corrupt blob is left as-is (never clobbered with a guess).
    expect(window.localStorage.getItem(OFFICIAL_KEY)).toBe('{not json')
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })

  it('toast「显示已归档」反向：复制件先 show 经镜像写官方，再经视图菜单入口隐藏时回写官方', () => {
    window.localStorage.setItem(OFFICIAL_KEY, JSON.stringify({
      groupBy: 'workspace', orderBy: 'updated', archivedFilter: 'default',
    }))
    const handle = createWorkspaceViewStore(COPY_KEY)
    const copyActions = handle.create().actions
    installArchivedFilterMirror(copyActions, OFFICIAL_KEY)
    // Row-action toast "show archived": copy write (mirrored) + official
    // write, in either order the two keys converge on 'show'.
    copyActions.applyArchivedFilter('show')
    createWorkspaceViewStore(OFFICIAL_KEY).create().actions.setArchivedFilter('show')
    expect(persistedFilter(OFFICIAL_KEY)).toBe('show')
    // Reverse via the copy's view-menu entry (the second write path the
    // design routes through applyArchivedFilter): the mirror writes
    // 'default' back so a future official archive toast reappears.
    copyActions.applyArchivedFilter('default')
    expect(persistedFilter(OFFICIAL_KEY)).toBe('default')
  })
})

// ---------------------------------------------------------------------------
// C5: in-memory two-way sync with two real stores (official store reachable)
// ---------------------------------------------------------------------------

describe('归档过滤内存态双向同步（C5，真实官方 store）', () => {
  it('复制件写入 → 复制件与官方内存态同时更新，官方持久化保留其它字段', () => {
    const copyStore = createWorkspaceViewStore(COPY_KEY).create()
    const officialStore = createWorkspaceViewStore(OFFICIAL_KEY).create()
    installArchivedFilterMemorySync(copyStore.actions, officialStore.actions)
    // Official store carries other fields that must survive the mirrored write.
    officialStore.actions.setGroupBy('flat')
    copyStore.actions.applyArchivedFilter('show')
    expect(copyStore.getSnapshot().archivedFilter).toBe('show')
    expect(officialStore.getSnapshot().archivedFilter).toBe('show')
    expect(officialStore.getSnapshot().groupBy).toBe('flat')
    expect(persistedFilter(OFFICIAL_KEY)).toBe('show')
    expect(persistedFilter(COPY_KEY)).toBe('show')
  })

  it('官方写入（提示条「显示已归档」）→ 复制件内存态同步；反向再写也同步，不递归', () => {
    const copyStore = createWorkspaceViewStore(COPY_KEY).create()
    const officialStore = createWorkspaceViewStore(OFFICIAL_KEY).create()
    installArchivedFilterMemorySync(copyStore.actions, officialStore.actions)
    // Official toast's "show archived" calls the official setArchivedFilter.
    officialStore.actions.setArchivedFilter('show')
    expect(copyStore.getSnapshot().archivedFilter).toBe('show')
    expect(officialStore.getSnapshot().archivedFilter).toBe('show')
    // Copy view menu switches to "only archived": official follows in memory.
    copyStore.actions.applyArchivedFilter('only')
    expect(copyStore.getSnapshot().archivedFilter).toBe('only')
    expect(officialStore.getSnapshot().archivedFilter).toBe('only')
    // Back to default from the copy's leave-archived-only entry.
    copyStore.actions.applyArchivedFilter('default')
    expect(officialStore.getSnapshot().archivedFilter).toBe('default')
    expect(persistedFilter(OFFICIAL_KEY)).toBe('default')
  })

  it('每次写入各自调用一次底层写入器（不递归、不重复）', () => {
    const copyStore = createWorkspaceViewStore(COPY_KEY).create()
    const officialStore = createWorkspaceViewStore(OFFICIAL_KEY).create()
    const copyPure = copyStore.actions.applyArchivedFilter
    const officialPure = officialStore.actions.setArchivedFilter
    let copyCalls = 0
    let officialCalls = 0
    copyStore.actions.applyArchivedFilter = (filter) => { copyCalls += 1; copyPure(filter) }
    officialStore.actions.setArchivedFilter = (filter) => { officialCalls += 1; officialPure(filter) }
    installArchivedFilterMemorySync(copyStore.actions, officialStore.actions)
    copyStore.actions.applyArchivedFilter('show')
    expect(copyCalls).toBe(1)
    expect(officialCalls).toBe(1)
    copyCalls = 0
    officialCalls = 0
    officialStore.actions.setArchivedFilter('only')
    expect(copyCalls).toBe(1)
    expect(officialCalls).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// C2: pin/fork order forward
// ---------------------------------------------------------------------------

describe('pin/分叉落位转发（C2）', () => {
  it('官方 pinSessionOrder 转发到复制件且保留官方行为', () => {
    const list = sessionList(['s1', 's2', 's3'])
    const workspaces = [workspace('ws-1', ['s1', 's2', 's3'])]
    const source = pinOrderSource(workspaces, list, { pinnedSessionIds: new Set(), archivedSessionIds: [] })
    const officialStore = createWorkspaceViewStore('test.official').create()
    const copyStore = createWorkspaceViewStore('test.copy').create()
    const official = officialStore.actions
    const copy = copyStore.actions
    wrapViewOrderForward(official, copy)
    // Seed the official account first so its reconcile produces an order.
    official.setOrderBy('manual', { 'ws-1': ['s1', 's2', 's3'] })
    copy.setOrderBy('manual', { 'ws-1': ['s1', 's2', 's3'] })
    // Pin s3 — the forward mirrors the write onto the copy's store.
    official.pinSessionOrder('s3', ['ws-1'], source)
    expect(copyStore.getSnapshot().sessionOrderByAccount['ws-1']?.[0]).toBe('s3')
    // The official write itself still ran.
    expect(officialStore.getSnapshot().sessionOrderByAccount['ws-1']?.[0]).toBe('s3')
  })

  it('wrapViewOrderForward 幂等：重复包装不叠加转发', () => {
    const official = createWorkspaceViewStore('test.official2').create().actions as unknown as WorkspaceViewStoreActions
    const copy = createWorkspaceViewStore('test.copy2').create().actions as unknown as WorkspaceViewStoreActions
    wrapViewOrderForward(official, copy)
    wrapViewOrderForward(official, copy)
    const tagged = official.pinSessionOrder as ((...a: never[]) => void) & { __threadharborForward?: true }
    expect(tagged.__threadharborForward).toBe(true)
  })

  it('C2 路径 A：官方 placeForkOrder 转发到复制件 store，原函数被调用一次、实参一致、不递归', () => {
    const list = sessionList(['s1', 's2', 's3'])
    const workspaces = [workspace('ws-1', ['s1', 's2', 's3'])]
    const source = pinOrderSource(workspaces, list, { pinnedSessionIds: new Set(), archivedSessionIds: [] })
    const officialStore = createWorkspaceViewStore('test.official2').create()
    const copyStore = createWorkspaceViewStore('test.copy2').create()
    const official = officialStore.actions
    const copy = copyStore.actions
    // Spy on the original official action (records its args and call count).
    const originalPlaceFork = official.placeForkOrder.bind(official)
    const officialCalls: unknown[][] = []
    official.placeForkOrder = (...args: Parameters<typeof originalPlaceFork>) => {
      officialCalls.push(args)
      originalPlaceFork(...args)
    }
    const copyCalls: unknown[][] = []
    const originalCopyFork = copy.placeForkOrder.bind(copy)
    copy.placeForkOrder = (...args: Parameters<typeof originalCopyFork>) => {
      copyCalls.push(args)
      originalCopyFork(...args)
    }
    wrapViewOrderForward(official, copy)
    official.setOrderBy('manual', { 'ws-1': ['s1', 's2', 's3'] })
    copy.setOrderBy('manual', { 'ws-1': ['s1', 's2', 's3'] })
    official.placeForkOrder('child', 's2', ['ws-1'], source)
    // Original official function ran exactly once with identical args.
    expect(officialCalls).toHaveLength(1)
    expect(officialCalls[0]!.slice(0, 3)).toEqual(['child', 's2', ['ws-1']])
    // Copy store was written once with the same placement (child directly before source).
    expect(copyCalls).toHaveLength(1)
    expect(copyStore.getSnapshot().sessionOrderByAccount['ws-1']).toEqual(['s1', 'child', 's2', 's3'])
    // Official behavior preserved (its own store also placed the child).
    expect(officialStore.getSnapshot().sessionOrderByAccount['ws-1']).toEqual(['s1', 'child', 's2', 's3'])
  })

  it('C2 路径 B：复制件 placeForkOrder 写入官方持久化键（只改 sessionOrderByAccount，其余保留，不递归）', () => {
    const list = sessionList(['s1', 's2', 's3'])
    const workspaces = [workspace('ws-1', ['s1', 's2', 's3'])]
    const source = pinOrderSource(workspaces, list, { pinnedSessionIds: new Set(), archivedSessionIds: [] })
    const OFFICIAL_KEY = 'dsh.workspace.view.v5'
    window.localStorage.setItem(OFFICIAL_KEY, JSON.stringify({
      groupBy: 'flat', orderBy: 'manual', groupExpansion: { 'ws-1': true },
      sessionOrderByAccount: { 'ws-1': ['s1', 's2', 's3'] }, archivedFilter: 'only',
    }))
    const copyStore = createWorkspaceViewStore('test.copyB').create()
    const copy = copyStore.actions
    const originalCopyFork = copy.placeForkOrder.bind(copy)
    const copyCalls: unknown[][] = []
    const spyFork: typeof copy.placeForkOrder = (...args: Parameters<typeof originalCopyFork>) => {
      copyCalls.push(args)
      originalCopyFork(...args)
    }
    copy.placeForkOrder = spyFork
    const restore = wrapViewOrderForward(copy, null, OFFICIAL_KEY)
    copy.setOrderBy('manual', { 'ws-1': ['s1', 's2', 's3'] })
    copy.placeForkOrder('child', 's2', ['ws-1'], source)
    // Copy's own action ran once and updated the copy store.
    expect(copyCalls).toHaveLength(1)
    expect(copyStore.getSnapshot().sessionOrderByAccount['ws-1']).toEqual(['s1', 'child', 's2', 's3'])
    // Official persisted blob received the real placement; other fields preserved.
    const persisted = JSON.parse(window.localStorage.getItem(OFFICIAL_KEY)!) as Record<string, unknown>
    expect((persisted.sessionOrderByAccount as Record<string, string[]>)['ws-1']).toEqual(['s1', 'child', 's2', 's3'])
    expect(persisted.groupBy).toBe('flat')
    expect(persisted.orderBy).toBe('manual')
    expect(persisted.groupExpansion).toEqual({ 'ws-1': true })
    expect(persisted.archivedFilter).toBe('only')
    // Restore puts the original functions back.
    restore()
    expect(copy.placeForkOrder).toBe(spyFork)
  })

  it('C2 路径 B：复制件 pinSessionOrder 写入官方持久化键（新会话置顶）', () => {
    const list = sessionList(['s1', 's2', 's3'])
    const workspaces = [workspace('ws-1', ['s1', 's2', 's3'])]
    const source = pinOrderSource(workspaces, list, { pinnedSessionIds: new Set(), archivedSessionIds: [] })
    const OFFICIAL_KEY = 'dsh.workspace.view.v5'
    window.localStorage.setItem(OFFICIAL_KEY, JSON.stringify({
      groupBy: 'workspace', orderBy: 'updated', groupExpansion: {},
      sessionOrderByAccount: { 'ws-1': ['s1', 's2', 's3'] }, archivedFilter: 'show',
    }))
    const copyStore = createWorkspaceViewStore('test.copyPinB').create()
    const copy = copyStore.actions
    wrapViewOrderForward(copy, null, OFFICIAL_KEY)
    copy.pinSessionOrder('s3', ['ws-1'], source)
    expect(copyStore.getSnapshot().sessionOrderByAccount['ws-1']?.[0]).toBe('s3')
    const persisted = JSON.parse(window.localStorage.getItem(OFFICIAL_KEY)!) as Record<string, unknown>
    expect((persisted.sessionOrderByAccount as Record<string, string[]>)['ws-1']?.[0]).toBe('s3')
    expect(persisted.groupBy).toBe('workspace')
    expect(persisted.archivedFilter).toBe('show')
  })

  it('C2 路径 B：官方键从未写过时不凭空创建（保持缺席）', () => {
    const list = sessionList(['s1', 's2'])
    const workspaces = [workspace('ws-1', ['s1', 's2'])]
    const source = pinOrderSource(workspaces, list, { pinnedSessionIds: new Set(), archivedSessionIds: [] })
    const OFFICIAL_KEY = 'dsh.workspace.view.v5.never'
    const copyStore = createWorkspaceViewStore('test.copyNever').create()
    wrapViewOrderForward(copyStore.actions, null, OFFICIAL_KEY)
    copyStore.actions.setOrderBy('manual', { 'ws-1': ['s1', 's2'] })
    copyStore.actions.pinSessionOrder('s2', ['ws-1'], source)
    expect(window.localStorage.getItem(OFFICIAL_KEY)).toBeNull()
  })
})
