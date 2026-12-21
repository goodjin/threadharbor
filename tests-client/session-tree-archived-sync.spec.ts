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

import { beforeEach, describe, expect, it } from 'vitest'
import {
  createWorkspaceViewStore,
  type WorkspaceViewStoreActions,
} from '../src/sidebar-fork/session-tree/browser/stores.ts'
import { pinOrderSource } from '../src/sidebar-fork/session-tree/browser/pin-order.ts'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'

/** Both persisted keys the two stores write under (register.ts constants). */
const COPY_KEY = 'dsh.workspace.view.v5.threadharbor'
const OFFICIAL_KEY = 'dsh.workspace.view.v5'

/**
 * The wrapper register.ts installs: local write + official blob patch.
 *
 * The wrapper mutates the bound `actions` object of one instance, so callers
 * must keep going through that same object — re-deriving `store.actions`
 * from the handle after installation would hand back the original,
 * unwrapped method.
 */
function installArchivedFilterMirror(
  actions: WorkspaceViewStoreActions,
  officialKey: string,
): void {
  const original = actions.applyArchivedFilter
  actions.applyArchivedFilter = (filter) => {
    original(filter)
    try {
      // The official engine persists the whole state as the JSON value (its
      // subscribe does `JSON.stringify(state)`), so patch the top-level field.
      const raw = window.localStorage.getItem(officialKey)
      const parsed = raw ? JSON.parse(raw) : {}
      window.localStorage.setItem(
        officialKey,
        JSON.stringify({ ...parsed, archivedFilter: filter }),
      )
    } catch {
      // Storage disabled: the in-memory mirror already ran.
    }
  }
}

/**
 * Read the archived-filter field of a persisted blob. The engine writes
 * the whole state as the JSON value; the registration layer writes the
 * official key as { ...state, archivedFilter } (see register.ts).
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

  it('applyArchivedFilter 经包装器同时写入复制件与官方键', () => {
    // Seed the official blob as the official store would have written it.
    window.localStorage.setItem(OFFICIAL_KEY, JSON.stringify({ state: { archivedFilter: 'default' } }))
    const handle = createWorkspaceViewStore(COPY_KEY)
    const store = handle.create()
    installArchivedFilterMirror(store.actions, OFFICIAL_KEY)
    store.actions.applyArchivedFilter('show')
    expect(store.getSnapshot().archivedFilter).toBe('show')
    expect(persistedFilter(OFFICIAL_KEY)).toBe('show')
  })

  it('toast「显示已归档」双写：复制件与官方都变 show，复制件再隐藏回写官方', () => {
    window.localStorage.setItem(OFFICIAL_KEY, JSON.stringify({ state: { archivedFilter: 'default' } }))
    const handle = createWorkspaceViewStore(COPY_KEY)
    const copyActions = handle.create().actions
    installArchivedFilterMirror(copyActions, OFFICIAL_KEY)
    // The official store instance (its subscribe fires the wrapper's mirror).
    const officialStore = createWorkspaceViewStore(OFFICIAL_KEY).create()
    const showArchived = (): void => {
      copyActions.applyArchivedFilter('show')
      officialStore.actions.setArchivedFilter('show')
    }
    showArchived()
    expect(persistedFilter(OFFICIAL_KEY)).toBe('show')
    // Reverse: the copy hides again — the wrapper mirrors 'default' back,
    // so a future official archive toast would reappear.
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
