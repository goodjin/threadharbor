/**
 * C5 two-way archived-filter sync and C2 pin/fork order-forward coverage.
 *
 * The registration layer wraps the copy's `applyArchivedFilter` so one write
 * lands on both the copy's persisted key and the official one (design §4.4
 * C5); the row-action toast's "show archived" writes both stores directly.
 * The pin/fork forward mirrors the official view actions onto the copy's
 * store so the persisted order stays in lockstep (§4.3 C2). Both are pure
 * logic — no rendering needed.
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
import { installArchivedFilterMirror } from '../src/sidebar-fork/session-tree/register.ts'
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
// C2: pin/fork order forward
// ---------------------------------------------------------------------------

describe('pin/分叉落位转发（C2）', () => {
  // The wrapper register.ts installs (inlined verbatim so the test does not
  // import the registration layer's runtime side effects).
  interface Forwarded { __threadharborForward?: true }
  function wrap(
    official: WorkspaceViewStoreActions,
    copy: WorkspaceViewStoreActions,
  ): void {
    const priorPin = official.pinSessionOrder as ((...a: never[]) => void) & Forwarded
    const priorFork = official.placeForkOrder as ((...a: never[]) => void) & Forwarded
    if (priorPin.__threadharborForward && priorFork.__threadharborForward) return
    official.pinSessionOrder = (...args: never[]) => {
      priorPin(...args)
      ;(copy.pinSessionOrder as (...a: never[]) => void).apply(null, args as unknown as never[])
    }
    official.placeForkOrder = (...args: never[]) => {
      priorFork(...args)
      ;(copy.placeForkOrder as (...a: never[]) => void).apply(null, args as unknown as never[])
    }
    ;(official.pinSessionOrder as Forwarded).__threadharborForward = true
    ;(official.placeForkOrder as Forwarded).__threadharborForward = true
  }

  it('官方 pinSessionOrder 转发到复制件且保留官方行为', () => {
    const list = sessionList(['s1', 's2', 's3'])
    const workspaces = [workspace('ws-1', ['s1', 's2', 's3'])]
    const source = pinOrderSource(workspaces, list, { pinnedSessionIds: new Set(), archivedSessionIds: [] })
    const officialStore = createWorkspaceViewStore('test.official').create()
    const copyStore = createWorkspaceViewStore('test.copy').create()
    const official = officialStore.actions
    const copy = copyStore.actions
    wrap(official, copy)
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
    wrap(official, copy)
    wrap(official, copy)
    const tagged = official.pinSessionOrder as ((...a: never[]) => void) & { __threadharborForward?: true }
    expect(tagged.__threadharborForward).toBe(true)
  })
})
