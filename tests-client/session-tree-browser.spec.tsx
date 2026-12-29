/**
 * Real `WorkspaceBrowser` mount with real-shaped data (design §4.5 / §4.7 / §8).
 *
 * The browser is mounted with the same props the slot renderer hands it in
 * production (store handle, injected actions, hooks, the data-source hole) and
 * real-shaped Workspace / Session snapshots. The data source producer sits in
 * the browser's own `threadharbor.sessionTree.sources` hole and publishes rows
 * through the injected `publish` face, so this also covers the registration →
 * hole → sourcesBridge → browser wiring end to end.
 *
 * Covered:
 * - parent row shows the expand marker only when Router children exist;
 * - default collapsed; clicking the marker renders child rows with a title,
 *   role icon and depth-specific indentation;
 * - clicking a child row calls `open` with the child session id;
 * - own activity (including official subagents) and Router descendant activity
 *   are distinct even if the branch is hidden;
 * - the child-count badge reads "(done/total)" and there is no "+N" hint;
 * - without a data source the whole tree stays flat (no markers/child rows);
 * - the narrow rail renders neither parent nor child rows.
 *
 * @vitest-environment jsdom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement, useEffect, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { expectRoleActivity } from './helpers/role-activity.ts'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', async () => await import('./stubs/ui-primitives-browser.ts'))
import { WorkspaceBrowser } from '../src/sidebar-fork/session-tree/browser/WorkspaceBrowser.tsx'
import { createWorkspaceViewStore } from '../src/sidebar-fork/session-tree/browser/stores.ts'
import { createSessionTreeSourcesStore, SESSION_TREE_SOURCE_ID } from '../src/sidebar-fork/session-tree/sources.ts'
import type { SessionTreeSourceRow } from '../src/sidebar-fork/session-tree/sources.ts'
import { zh } from '../src/sidebar-fork/session-tree/browser/locales.ts'
import { treeZh } from '../src/sidebar-fork/session-tree/browser/tree-locales.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

function t(key: string, params?: Record<string, unknown>): string {
  const raw = (zh[key as keyof typeof zh] ?? key) as string
  return raw.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))
}

// v23: the role-name suffix helper — appended in fullwidth parentheses,
// skipped when the title already contains the role name.
import { withRoleSuffix } from '../src/sidebar-fork/session-tree/browser/WorkspaceBrowser.tsx'

describe('withRoleSuffix (v23)', () => {
  it('appends the role name in fullwidth parentheses', () => {
    expect(withRoleSuffix('实现登录页', '前端程序员')).toBe('实现登录页（前端程序员）')
  })
  it('skips when the title already contains the role name (new auto-title format)', () => {
    expect(withRoleSuffix('实现登录页（前端程序员）', '前端程序员')).toBe('实现登录页（前端程序员）')
    expect(withRoleSuffix('把登录页样式改成暗色（前端程序员）', '前端程序员')).toBe('把登录页样式改成暗色（前端程序员）')
  })
  it('passes through without a role name', () => {
    expect(withRoleSuffix('实现登录页')).toBe('实现登录页')
    expect(withRoleSuffix('实现登录页', '  ')).toBe('实现登录页')
  })
  it('works on the untitled placeholder too', () => {
    expect(withRoleSuffix('未命名', '评审员')).toBe('未命名（评审员）')
  })
})

type Summary = {
  id: string
  title: string
  blank: boolean
  displayTitle?: string
  projectionValues?: { title?: string | null }
  pinned?: boolean
  archived?: boolean
  running: boolean
  completed: boolean
  failed: boolean
  updatedAt: number
  createdAt: number
  origin: 'user' | 'subagent' | 'side'
  parentId?: string
  retainedBy: { mainView: number }
}

function summary(id: string, overrides: Partial<Summary> = {}): Summary {
  return {
    id,
    title: id,
    blank: false,
    running: false,
    completed: false,
    failed: false,
    updatedAt: 1_000,
    createdAt: 500,
    origin: 'user',
    retainedBy: { mainView: 0 },
    ...overrides,
  }
}

/** Real-shaped session list: parent (current), child-1 (titled), child-2 (untitled), solo (ordinary). */
function sessionList(): SessionListState {
  const parent = summary('parent', {
    title: '总任务', updatedAt: 5_000, retainedBy: { mainView: 1 },
  })
  const child1 = summary('child-1', {
    title: '实现登录页', origin: 'subagent', parentId: 'parent', running: true, updatedAt: 4_000,
  })
  // child-2 (v23): the host projected the title after the row was first
  // created without one — no `title` field, only `projectionValues.title` /
  // `displayTitle`.
  const child2 = summary('child-2', {
    title: '', origin: 'subagent', parentId: 'parent', running: true, updatedAt: 3_000,
    projectionValues: { title: '测试登录边界' },
  })
  child2.displayTitle = '测试登录边界'
  const solo = summary('solo', { title: '独立会话', updatedAt: 2_000 })
  return {
    ids: ['parent', 'child-1', 'child-2', 'solo'] as SessionId[],
    byId: {
      parent: parent as never,
      'child-1': child1 as never,
      'child-2': child2 as never,
      solo: solo as never,
    },
    phase: 'ready',
    projectionsBySession: {
      parent: { values: { subagentCatalog: [{ id: 'child-1', running: true }, { id: 'child-2', running: true }] } },
    },
  } as unknown as SessionListState
}

function workspaces(): WorkspaceView[] {
  return [{
    workspaceId: 'ws-1',
    title: '项目A',
    path: '/tmp/ws-1',
    sessionIds: ['parent', 'solo'] as SessionId[],
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  } as unknown as WorkspaceView]
}

const SOURCE_ROWS: SessionTreeSourceRow[] = [
  { childSessionId: 'child-1', parentSessionId: 'parent', roleName: '前端程序员', workLabel: '进行中', createdAt: 100 },
  { childSessionId: 'child-2', parentSessionId: 'parent', roleName: '测试工程师', workLabel: '待处理', createdAt: 200 },
  // Not in the session list: title falls back to the role name; idle (no dot).
  { childSessionId: 'child-3', parentSessionId: 'parent', roleName: '调研员', workLabel: '待处理', createdAt: 300 },
  // Not in the session list: running falls back to workLabel "进行中".
  { childSessionId: 'child-4', parentSessionId: 'parent', roleName: '评审员', workLabel: '进行中', createdAt: 400 },
  // Not in the session list, not running → stopped → counts in the badge
  // numerator (v17: 「已完成」= 已停止运行，不论它记录的 workLabel 是什么).
  { childSessionId: 'child-5', parentSessionId: 'parent', roleName: '测试工程师', workLabel: '已报告', createdAt: 500 },
]

/** A three-level tree: parent → child-1 → grand-1 (plus child-2 leaf). */
const MULTI_LEVEL_ROWS: SessionTreeSourceRow[] = [
  { childSessionId: 'child-1', parentSessionId: 'parent', roleName: '前端程序员', workLabel: '进行中', createdAt: 100 },
  { childSessionId: 'child-2', parentSessionId: 'parent', roleName: '测试工程师', workLabel: '待处理', createdAt: 200 },
  { childSessionId: 'grand-1', parentSessionId: 'child-1', roleName: '架构设计工程师', workLabel: '已完成', createdAt: 50 },
]

type TestStatuses = Map<string, { running: boolean; pendingInteraction?: { kind: string } }>

type Mounted = {
  setStatuses: (next: TestStatuses) => Promise<void>
  container: HTMLDivElement
  root: Root
  open: ReturnType<typeof vi.fn>
  sourceProps: { sourceId: string; publish: (rows: SessionTreeSourceRow[] | null) => void } | undefined
  sourcesBridge: ReturnType<typeof createSessionTreeSourcesStore>
}

/** A tiny hook over a fixed snapshot value (re-renders come from the store/holes). */
function hookOf<T>(value: T): <V>(selector: (snapshot: T) => V) => V {
  return <V,>(selector: (snapshot: T) => V): V => selector(value)
}

async function mountBrowser(options: {
  withSource?: boolean
  wide?: boolean
  sourceRows?: SessionTreeSourceRow[]
  groupBy?: 'workspace' | 'flat' | 'workspace-tree'
  /** Replace the default session list snapshot (e.g. to mark a session running). */
  statuses?: TestStatuses
  listOverride?: SessionListState
} = {}): Promise<Mounted> {
  const withSource = options.withSource ?? true
  const wide = options.wide ?? true
  const sourceRows = options.sourceRows ?? SOURCE_ROWS
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const open = vi.fn()
  const viewStore = createWorkspaceViewStore('test.browser.view').create()
  if (options.groupBy !== undefined) viewStore.actions.setGroupBy(options.groupBy)
  const sourcesBridge = createSessionTreeSourcesStore()
  const list = options.listOverride ?? sessionList()
  const workspacesValue = {
    items: workspaces(),
    phase: 'ready',
    state: 'ready',
    archivedSessionIds: [],
    pinnedSessionIds: [],
  }
  const state = {
    sourceProps: undefined as Mounted['sourceProps'],
  }
  const useStore = <V,>(selector: (snapshot: ReturnType<typeof viewStore.getSnapshot>) => V): V =>
    useSyncExternalStore(viewStore.subscribe, () => selector(viewStore.getSnapshot()))
  const useSessions = hookOf(list)
  const useSessionStatus = hookOf(options.statuses ?? new Map())
  const useWorkspaces = hookOf(workspacesValue)
  const useWorkspaceShortcuts = hookOf({ searchRequest: 0, addRequested: false, directoryBusy: false, renameTarget: null })
  const useHostInfo = hookOf({ home: '/home/test' })
  const useShortcuts = hookOf([] as never[])
  const useContextMenuOpener = hookOf(null as string | null)
  const useWorkspaceActionRequest = hookOf(null)
  const useDirectoryFlow = hookOf(false)
  const usePanelInfo = hookOf({ activePanelId: null })

  function SourceProducer({ publish }: { publish: (rows: SessionTreeSourceRow[] | null) => void }) {
    useEffect(() => { publish(sourceRows) }, [publish])
    return null
  }

  const props = {
    wide,
    expandSidebar: vi.fn(),
    usePanelInfo,
    useSectionScroller: () => ({ bindScrollerRef: () => {} }),
    useSessions,
    useSessionStatus,
    useSessionAccess: () => true,
    useWorkspaceAccess: () => true,
    useWorkspaces,
    useStore,
    actions: viewStore.actions,
    startSession: vi.fn(),
    open,
    requestSessionRename: vi.fn(),
    notifyArchivedNotOpenable: vi.fn(),
    renameWorkspace: vi.fn().mockResolvedValue(undefined),
    deleteWorkspace: vi.fn().mockResolvedValue(undefined),
    insertWorkspaceBefore: vi.fn().mockResolvedValue(undefined),
    unarchiveSession: vi.fn().mockResolvedValue(undefined),
    createWorkspace: vi.fn(),
    searchSessions: vi.fn().mockResolvedValue({ items: [], hasMore: false }),
    searchResultLimit: 50,
    useDirectoryFlow,
    useHostInfo,
    useShortcuts,
    useWorkspaceShortcuts,
    requestSearch: vi.fn(),
    requestAddWorkspace: vi.fn(),
    closeAddWorkspace: vi.fn(),
    setDirectoryBusy: vi.fn(),
    useWorkspaceActionRequest,
    settleWorkspaceAction: vi.fn(),
    useContextMenuOpener,
    useContextMenu: () => ({ getTriggerProps: () => ({}) }),
    renderFactorySlot: () => null,
    renderSlot: (name: string, slotProps: unknown) => {
      if (name === 'threadharbor.sessionTree.sources') {
        const face = slotProps as { sourceId: string; publish: (rows: SessionTreeSourceRow[] | null) => void }
        state.sourceProps = face
        return withSource ? createElement(SourceProducer, { publish: face.publish }) : null
      }
      return null
    },
    sourcesBridge,
    t,
    treeT: ((key: string, params?: Record<string, unknown>): string => {
      const raw = (treeZh[key as keyof typeof treeZh] ?? key) as string
      return raw.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))
    }) as never,
  }
  await act(async () => {
    root.render(createElement(WorkspaceBrowser, props as never))
  })
  // The group expansion effect + data source publish settle in a follow-up act.
  await act(async () => { await Promise.resolve() })
  const setStatuses = async (next: TestStatuses) => {
    await act(async () => {
      root.render(createElement(WorkspaceBrowser, { ...props, useSessionStatus: hookOf(next) } as never))
    })
  }
  return { container, root, open, setStatuses, get sourceProps() { return state.sourceProps }, sourcesBridge }
}

function row(container: HTMLElement, key: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-row-key="${key}"]`)
}

beforeEach(() => {
  window.localStorage.clear()
  document.body.innerHTML = ''
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('真实 WorkspaceBrowser 挂载（真实形状数据 + 数据源孔）', () => {
  it.each(['workspace', 'flat'] as const)('%s：待处理提示优先于运行时间，确认后清除', async groupBy => {
    const mounted = await mountBrowser({ groupBy })
    for (const [kind, label] of [['approval', '待审批'], ['plan-review', '计划待审'], ['question', '待回答']] as const) {
      await mounted.setStatuses(new Map([['solo', { running: true, pendingInteraction: { kind } }]]))
      const session = row(mounted.container, 'session:solo')!
      expect(session.dataset.pending).toBe('true')
      expect(session.textContent).toContain(label)
    }
    await mounted.setStatuses(new Map([['solo', { running: true }]]))
    const session = row(mounted.container, 'session:solo')!
    expect(session.hasAttribute('data-pending')).toBe(false)
    expect(session.textContent).not.toContain('待回答')
    await act(async () => { mounted.root.unmount() })
  })

  it.each(['workspace', 'flat'] as const)('%s：折叠、过滤、展开都按完整子树反映实时启停', async groupBy => {
    // No official subagent catalog: only Router activity should propagate.
    const listOverride = { ...sessionList(), projectionsBySession: {} }
    const statuses = (parent: boolean, child: boolean, grandchild: boolean): TestStatuses => new Map([
      ['parent', { running: parent }], ['child-1', { running: child }],
      ['child-2', { running: false }], ['grand-1', { running: grandchild }],
    ])
    const mounted = await mountBrowser({
      groupBy, listOverride, sourceRows: MULTI_LEVEL_ROWS, statuses: statuses(false, true, false),
    })
    const parent = () => row(mounted.container, 'session:parent')!
    const child = () => row(mounted.container, 'router-child:child-1')!
    const grandchild = () => row(mounted.container, 'router-child:grand-1')
    const toggle = async (el: Element) => {
      await act(async () => { el.querySelector<HTMLButtonElement>('button[data-tree-toggle]')!.click() })
    }
    try {
      expectRoleActivity(row(mounted.container, 'session:solo')!, false, false)
      expect(expectRoleActivity(parent(), false, true).dataset.treeState).toBe('collapsed')
      expect(child()).toBeNull()
      // The live false overrides both a running summary and a stale 进行中 label.
      await mounted.setStatuses(statuses(false, false, false))
      expectRoleActivity(parent(), false, false)
      await mounted.setStatuses(statuses(false, false, true))
      expectRoleActivity(parent(), false, true)
      // A new, idle sibling under the selected parent triggers active mode.
      // The stopped intermediate child is filtered out; its running child still counts.
      await act(async () => {
        mounted.sourceProps!.publish([
          { childSessionId: 'new', parentSessionId: 'parent', createdAt: 500, running: false },
        ])
      })
      expect(expectRoleActivity(parent(), false, true).dataset.treeState).toBe('active')
      expect(child()).toBeNull()
      expectRoleActivity(row(mounted.container, 'router-child:new')!, false, false)
      await toggle(parent())
      expect(expectRoleActivity(parent(), false, true).dataset.treeState).toBe('all')
      expectRoleActivity(child(), false, true)
      expectRoleActivity(row(mounted.container, 'router-child:child-2')!, false, false)
      expect(grandchild()).toBeNull()
      await toggle(child())
      expectRoleActivity(grandchild()!, true, false)
      await mounted.setStatuses(statuses(true, true, true))
      expectRoleActivity(parent(), true, true)
      expectRoleActivity(child(), true, true)
      await mounted.setStatuses(statuses(false, false, true))
      expectRoleActivity(parent(), false, true)
      expectRoleActivity(child(), false, true)
      await mounted.setStatuses(statuses(false, true, false))
      expectRoleActivity(parent(), false, true)
      expectRoleActivity(child(), true, false)
      expectRoleActivity(grandchild()!, false, false)
      await mounted.setStatuses(statuses(true, false, false))
      expectRoleActivity(parent(), true, false)
      expectRoleActivity(child(), false, false)
      await mounted.setStatuses(statuses(false, false, false))
      expectRoleActivity(parent(), false, false)
      expect(mounted.container.querySelector('[data-icon-running], [data-icon-descendant-running], [data-row-running]')).toBeNull()
    } finally {
      await act(async () => { mounted.root.unmount() })
    }
  })

  it('折叠时在父行提示，展开后能找到等待回答的子行，处理完同时清除', async () => {
    const mounted = await mountBrowser({ statuses: new Map([['child-2', { running: false, pendingInteraction: { kind: 'question' } }]]) })
    const parent = row(mounted.container, 'session:parent')!
    expect(parent.textContent).toContain('子会话待确认')
    expect(row(mounted.container, 'router-child:child-2')).toBeNull()
    await act(async () => { parent.querySelector<HTMLButtonElement>('button[data-tree-toggle]')!.click() })
    expect(row(mounted.container, 'router-child:child-2')?.textContent).toContain('待回答')
    await mounted.setStatuses(new Map())
    expect(mounted.container.querySelector('[data-pending]')).toBeNull()
    await act(async () => { mounted.root.unmount() })
  })

  it('v25：等待用户处理的子会话仍排在最前（不被运行中的挤下去）', async () => {
    // child-1 runs; child-2 waits for the user. The waiting one keeps the
    // very front — the v25 reordering must not regress that.
    const mounted = await mountBrowser({
      statuses: new Map([['child-2', { running: false, pendingInteraction: { kind: 'question' } }]]),
    })
    const parentRow = row(mounted.container, 'session:parent')!
    await act(async () => {
      parentRow.querySelector<HTMLButtonElement>('button[data-child-count]')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await act(async () => { await Promise.resolve() })
    const rendered = [...mounted.container.querySelectorAll('[data-row-key^="router-child:"]')]
      .map(el => el.getAttribute('data-row-key')!)
    expect(rendered[0]).toBe('router-child:child-2')
    await act(async () => { mounted.root.unmount() })
  })

  it('父行出现展开标记、默认收起不渲染子行；展开后子行渲染且点击子行调用 open', async () => {
    const mounted = await mountBrowser()
    // The data-source hole received the { sourceId, publish } face.
    expect(mounted.sourceProps?.sourceId).toBe(SESSION_TREE_SOURCE_ID)
    // Workspace group expanded for the current session; parent + solo rows render.
    const parentRow = row(mounted.container, 'session:parent')
    expect(parentRow).not.toBeNull()
    expect(row(mounted.container, 'session:solo')).not.toBeNull()
    // Parent has Router children → the row carries the subagent progress badge
    // "(done/total)" AND the expand marker (the marker is the only entry into
    // the block, so it renders even in the collapsed default). The badge is a
    // shortcut button here; neither has been clicked yet so no child rows
    // render. v17: 「已完成」 counts the direct children that have STOPPED
    // running (success or failure alike), read from the same running state as
    // the rows — not from the record's workLabel. Here 5 direct children:
    //   child-1 running (list summary)      → not done
    //   child-2 running (list summary; workLabel 待处理) → not done
    //   child-3 idle, not in the list       → done
    //   child-4 workLabel 进行中, not in the list → running fallback → not done
    //   child-5 idle (workLabel 已报告)      → done
    // → stopped 2 of 5 → "(2/5)".
    const badge = parentRow!.querySelector('button[data-child-count]')
    expect(badge).not.toBeNull()
    expect(badge!.textContent).toContain('(2/5)')
    expect(badge!.getAttribute('data-child-count')).toBe('5')
    expect(badge!.getAttribute('data-child-done')).toBe('2')
    expect(badge!.getAttribute('aria-label')).toBe('子会话：已完成 2，共 5 个')
    const collapsedToggle = parentRow!.querySelector<HTMLButtonElement>('button[data-tree-toggle]')
    expect(collapsedToggle).not.toBeNull()
    expect(collapsedToggle!.getAttribute('aria-expanded')).toBe('false')
    expect(mounted.container.querySelector('[data-row-key^="router-child:"]')).toBeNull()
    // No "+N inactive" hint anywhere in the tree (dropped with the v8 readout).
    expect(mounted.container.querySelector('[data-tree-more]')).toBeNull()
    expect(mounted.container.textContent).not.toContain('不活跃')
    // v9: the single role icon replaced the old status dot and its projection
    // label on the row — exactly one icon per session, no status text remains.
    expect(parentRow!.querySelectorAll('[data-role-icon]').length).toBe(1)
    expect(parentRow!.textContent).not.toContain(t('status.subagentsRunning.other', { n: 2 }))
    // v12/v19: the role icon sits OUTSIDE the framed box (a sibling of
    // `.rowBox`); the box spans the whole remaining width (uniform, right
    // aligned) and wraps the title, the badge and the hover actions. The badge
    // stays a pure "(done/total)" readout with no active dot.
    const parentBox = parentRow!.querySelector('[class*="rowBox"]')!
    expect(parentBox).not.toBeNull()
    expect(parentBox.contains(parentRow!.querySelector('[data-role-icon]')!)).toBe(false)
    expect(parentBox.contains(badge!)).toBe(true)
    expect(parentRow!.contains(badge!)).toBe(true)
    expect(parentBox.querySelector('.childBadgeDot, [data-child-active]')).toBeNull()

    // Expand via the count badge (shortcut) → the marker flips to expanded and
    // child rows render.
    await act(async () => { badge!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    const toggle = parentRow!.querySelector<HTMLButtonElement>('button[data-tree-toggle]')
    expect(toggle).not.toBeNull()
    expect(toggle!.getAttribute('aria-expanded')).toBe('true')
    const child1 = row(mounted.container, 'router-child:child-1')
    const child2 = row(mounted.container, 'router-child:child-2')
    const child3 = row(mounted.container, 'router-child:child-3')
    const child4 = row(mounted.container, 'router-child:child-4')
    expect(child1).not.toBeNull()
    expect(child2).not.toBeNull()
    expect(child3).not.toBeNull()
    expect(child4).not.toBeNull()
    // child-1: the session title as the main title, suffixed with the role
    // name in fullwidth parentheses (v23); the work label no longer renders —
    // the trailing readout is the time, like any session row.
    expect(child1!.querySelector('[class*="title"]')!.textContent).toBe('实现登录页（前端程序员）')
    expect(child1!.textContent).not.toContain('进行中')
    const child1Icon = child1!.querySelector('[data-role-icon]')
    expect(child1Icon).not.toBeNull()
    expect(child1Icon!.getAttribute('data-role-icon')).toBe('coder')
    expect(child1Icon!.getAttribute('title')).toBe('前端程序员')
    expect(child1Icon!.getAttribute('data-icon-running')).toBe('true')
    // child-2 (v23): `title` is absent but `projectionValues.title` has the
    // projected one → the projected title shows (not 「未命名」), suffixed with
    // the role name; the work label stays off the row.
    expect(child2!.querySelector('[class*="title"]')!.textContent).toBe('测试登录边界（测试工程师）')
    expect(child2!.textContent).not.toContain('待处理')
    expect(child2!.querySelector('[data-role-icon]')!.getAttribute('title')).toBe('测试工程师')
    expect(child2!.querySelector('[data-icon-running="true"]')).not.toBeNull()
    // child-3: absent from the session list → the title falls back to its
    // session id; idle (no running mark); role name on the icon's hover text.
    expect(child3!.querySelector('[class*="title"]')!.textContent).toBe('child-3')
    expect(child3!.querySelector('[data-role-icon]')!.getAttribute('title')).toBe('调研员')
    expect(child3!.querySelector('[data-icon-running]')).toBeNull()
    // child-4: absent from the session list → workLabel "进行中" drives running.
    expect(child4!.querySelector('[class*="title"]')!.textContent).toBe('child-4')
    expect(child4!.querySelector('[data-role-icon]')!.getAttribute('title')).toBe('评审员')
    expect(child4!.querySelector('[data-icon-running]')).not.toBeNull()

    // Clicking the child row opens that child session.
    await act(async () => { child1!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(mounted.open).toHaveBeenCalledWith('child-1')
    await act(async () => { mounted.root.unmount() })
  })

  it('树形连接线（§4.7 v7）：中间子行不带 data-tree-last，末位子行带（├ / └），孙辈同样接线', async () => {
    const rows: SessionTreeSourceRow[] = [
      // Sibling order is createdAt ascending (router-children derivation), so
      // these timestamps make child-1 / child-2 the middle children and
      // child-3 the last one.
      { childSessionId: 'child-1', parentSessionId: 'parent', roleName: '前端程序员', workLabel: '进行中', createdAt: 100 },
      { childSessionId: 'child-2', parentSessionId: 'parent', roleName: '测试工程师', workLabel: '待处理', createdAt: 200 },
      { childSessionId: 'child-3', parentSessionId: 'parent', roleName: '评审员', workLabel: '待处理', createdAt: 300 },
      // child-1's own child → grandchild row must render with the same wiring.
      { childSessionId: 'grand-1', parentSessionId: 'child-1', roleName: '架构设计工程师', workLabel: '已完成', createdAt: 50 },
    ]
    const mounted = await mountBrowser({ sourceRows: rows })
    const parentRow = row(mounted.container, 'session:parent')!
    // Expand the parent into `all` mode so every child renders.
    await act(async () => {
      parentRow.querySelector<HTMLButtonElement>('button[data-child-count]')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await act(async () => { await Promise.resolve() })
    const child1 = row(mounted.container, 'router-child:child-1')!
    const child2 = row(mounted.container, 'router-child:child-2')!
    const child3 = row(mounted.container, 'router-child:child-3')!
    expect(child1).not.toBeNull()
    expect(child2).not.toBeNull()
    expect(child3).not.toBeNull()
    // ├ for the middle children, └ for the last one — the elbow shapes that
    // make the tree readable at a glance.
    expect(child1.getAttribute('data-tree-last')).toBeNull()
    expect(child2.getAttribute('data-tree-last')).toBeNull()
    expect(child3.getAttribute('data-tree-last')).toBe('true')
    // Expand child-1: its grandchild renders with the same last-sibling
    // wiring (a lone grandchild is the last of its level).
    await act(async () => {
      child1.querySelector<HTMLButtonElement>('button[data-tree-toggle]')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    const grand = row(mounted.container, 'router-child:grand-1')!
    expect(grand).not.toBeNull()
    expect(grand.getAttribute('data-depth')).toBe('2')
    expect(grand.getAttribute('data-tree-last')).toBe('true')
    await act(async () => { mounted.root.unmount() })
  })

  for (const groupBy of ['workspace', 'flat'] as const) {
    it(`v21：有子会话的行都带 (已完成/总数) 徽标，数字涵盖整棵子树（${groupBy}）`, async () => {
      // MULTI_LEVEL_ROWS: parent → child-1 (running) + child-2 (running);
      // child-1 → grand-1 (stopped: absent from the list, workLabel 已完成).
      // Subtree counts: parent = 3 total / 1 stopped → "(1/3)";
      // child-1 = its own subtree: grand-1 → "(1/1)"; leaf rows carry none.
      const mounted = await mountBrowser({ sourceRows: MULTI_LEVEL_ROWS, groupBy })
      const parentRow = row(mounted.container, 'session:parent')!
      const parentBadge = parentRow.querySelector('[data-child-count]')!
      expect(parentBadge).not.toBeNull()
      expect(parentBadge.textContent).toBe('(1/3)')
      expect(parentBadge.getAttribute('data-child-count')).toBe('3')
      expect(parentBadge.getAttribute('data-child-done')).toBe('1')

      await act(async () => {
        parentRow.querySelector<HTMLButtonElement>('button[data-child-count]')!
          .dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
      await act(async () => { await Promise.resolve() })
      const child1 = row(mounted.container, 'router-child:child-1')!
      const child2 = row(mounted.container, 'router-child:child-2')!
      // child-1 owns grand-1 → its badge counts its own subtree, not the parent's.
      const child1Badge = child1.querySelector('[data-child-count]')!
      expect(child1Badge).not.toBeNull()
      expect(child1Badge.textContent).toBe('(1/1)')
      expect(child1Badge.getAttribute('data-child-count')).toBe('1')
      expect(child1Badge.getAttribute('data-child-done')).toBe('1')
      expect(child1.querySelector('[class*="rowBox"]')!.contains(child1Badge)).toBe(true)
      // child-2 is a leaf → no badge.
      expect(child2.querySelector('[data-child-count]')).toBeNull()

      // Expand child-1 → grandchild renders; it is a leaf → no badge.
      await act(async () => {
        child1.querySelector<HTMLButtonElement>('button[data-tree-toggle]')!
          .dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
      await act(async () => { await Promise.resolve() })
      const grand = row(mounted.container, 'router-child:grand-1')!
      expect(grand).not.toBeNull()
      expect(grand.querySelector('[data-child-count]')).toBeNull()
      await act(async () => { mounted.root.unmount() })
    })
  }

  it('数据源缺席：整树平铺（父行无展开标记、无子行）', async () => {
    const mounted = await mountBrowser({ withSource: false })
    const parentRow = row(mounted.container, 'session:parent')
    expect(parentRow).not.toBeNull()
    expect(row(mounted.container, 'session:solo')).not.toBeNull()
    expect(parentRow!.querySelector('button[data-tree-toggle]')).toBeNull()
    expect(mounted.container.querySelector('[data-row-key^="router-child:"]')).toBeNull()
    await act(async () => { mounted.root.unmount() })
  })

  it('v9：父行角色图标=主管（有子会话）并随运行状态打 data-icon-running；子行按角色映射', async () => {
    const mounted = await mountBrowser()
    const parentRow = row(mounted.container, 'session:parent')!
    // parent row's own running state is the official subagent projection
    // (ongoing, 2 subagents) → the supervisor role icon is running. The
    // running state derives from the official live projection (subagent
    // catalog count), not the parent session's own `running` flag.
    const parentIcon = parentRow.querySelector('[data-role-icon]')
    expect(parentIcon).not.toBeNull()
    expect(parentIcon!.getAttribute('data-role-icon')).toBe('supervisor')
    expect(parentIcon!.matches('button[data-tree-toggle]')).toBe(true)
    expect(parentIcon!.querySelectorAll('svg[fill="currentColor"] > circle[fill-opacity]')).toHaveLength(16)
    expect(parentRow.querySelector('[data-icon-running="true"]')).not.toBeNull()
    // Expand the parent so child rows render.
    await act(async () => {
      parentRow.querySelector<HTMLButtonElement>('button[data-child-count]')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await act(async () => { await Promise.resolve() })
    const child1 = row(mounted.container, 'router-child:child-1')!
    // 前端程序员 → coder icon, running.
    expect(child1.querySelector('[data-role-icon="coder"]')).not.toBeNull()
    expect(child1.querySelectorAll('span[data-role-icon="coder"] > svg > circle[fill-opacity]')).toHaveLength(15)
    expect(child1.querySelector('[data-icon-running]')).not.toBeNull()
    // A plain (childless) session row renders the default preset icon.
    const solo = row(mounted.container, 'session:solo')!
    const soloIcon = solo.querySelector('[data-role-icon]')
    expect(soloIcon).not.toBeNull()
    expect(soloIcon!.getAttribute('data-role-icon')).toBe('default')
    await act(async () => { mounted.root.unmount() })
  })

  it('搜索结果里父行不显展开标记、不渲染子行', async () => {
    const mounted = await mountBrowser()
    // Expand first so the tree had child rows before searching.
    const badge = mounted.container.querySelector<HTMLButtonElement>('button[data-child-count]')!
    await act(async () => { badge.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(mounted.container.querySelector('[data-row-key^="router-child:"]')).not.toBeNull()
    // Type a query into the browser's search input (React controlled input).
    const input = mounted.container.querySelector<HTMLInputElement>(`input[placeholder="${t('search.placeholder')}"]`)!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(input, '总任务')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    // Search results replace the tree; the debounce settles the remote search.
    await act(async () => { await new Promise(resolve => { setTimeout(resolve, 300) }) })
    expect(mounted.container.querySelector('[class*="searchResultRow"]')).not.toBeNull()
    expect(mounted.container.querySelector('button[data-tree-toggle]')).toBeNull()
    expect(mounted.container.querySelector('[data-row-key^="router-child:"]')).toBeNull()
    await act(async () => { mounted.root.unmount() })
  })

  for (const groupBy of ['workspace', 'flat'] as const) {
    it(`B5 三层子会话递归渲染（${groupBy}）：孙辈渲染、缩进递增、孙辈标记与点击打开`, async () => {
      const mounted = await mountBrowser({ sourceRows: MULTI_LEVEL_ROWS, groupBy })
      const parentRow = row(mounted.container, 'session:parent')
      expect(parentRow).not.toBeNull()
      // The count badge is the collapsed-mode entry point: clicking it shows
      // every child (all mode), so the child rows render without a separate
      // expand toggle.
      const parentBadge = parentRow!.querySelector<HTMLButtonElement>('button[data-child-count]')!
      await act(async () => { parentBadge.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
      await act(async () => { await Promise.resolve() })
      const child1 = row(mounted.container, 'router-child:child-1')!
      expect(child1).not.toBeNull()
      expect(child1.getAttribute('data-depth')).toBe('1')
      // Grandchild stays hidden until child-1 itself is expanded.
      expect(row(mounted.container, 'router-child:grand-1')).toBeNull()
      const childToggle = child1.querySelector<HTMLButtonElement>('button[data-tree-toggle]')
      expect(childToggle).not.toBeNull()
      expect(childToggle!.getAttribute('aria-expanded')).toBe('false')
      await act(async () => { childToggle!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
      // Clicking the toggle must not open the child session.
      expect(mounted.open).not.toHaveBeenCalled()
      const grand = row(mounted.container, 'router-child:grand-1')!
      expect(grand).not.toBeNull()
      expect(grand.getAttribute('data-depth')).toBe('2')
      // Depth is carried on --dsh-router-child-depth; the CSS rule class
      // turns it into the per-level indent.
      expect(child1.style.getPropertyValue('--dsh-router-child-depth')).toBe('1')
      expect(grand.style.getPropertyValue('--dsh-router-child-depth')).toBe('2')
      // v19: grand-1 is absent from the session list → its title falls back to
      // the session id; the role name is the icon's hover text only.
      expect(grand.querySelector('[class*="title"]')!.textContent).toBe('grand-1')
      expect(grand.querySelector('[data-role-icon]')!.getAttribute('title')).toBe('架构设计工程师')
      // Grandchild is a leaf: no expand marker of its own.
      expect(grand.querySelector('button[data-tree-toggle]')).toBeNull()
      // Clicking the grandchild opens it.
      await act(async () => { grand.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
      expect(mounted.open).toHaveBeenCalledWith('grand-1')
      await act(async () => { mounted.root.unmount() })
    })
  }

  it('v20：运行中的会话自动排到所在列表的前面，其余顺序不变', async () => {
    // Default workspace order is [parent, solo]; mark the last one running →
    // it sorts itself to the front of the group without touching the others.
    // The parent's own subagent catalog is cleared here so only `solo` counts
    // as running (the parent-has-running-children case has its own test).
    const base = sessionList()
    const soloRunning = { ...(base.byId.solo as object), running: true } as never
    const listOverride = {
      ...base,
      byId: { ...base.byId, solo: soloRunning },
      projectionsBySession: {},
    } as unknown as SessionListState
    const mounted = await mountBrowser({ listOverride })
    const keys = [...mounted.container.querySelectorAll('[data-row-key^="session:"]')]
      .map(el => el.getAttribute('data-row-key'))
    expect(keys).toEqual(['session:solo', 'session:parent'])
    await act(async () => { mounted.root.unmount() })

    // Same rule in flat mode and for a live status running flag.
    const flat = await mountBrowser({ listOverride, groupBy: 'flat' })
    const flatKeys = [...flat.container.querySelectorAll('[data-row-key^="session:"]')]
      .map(el => el.getAttribute('data-row-key'))
    expect(flatKeys[0]).toBe('session:solo')
    expect(flatKeys).toContain('session:parent')
    await act(async () => { flat.root.unmount() })
  })

  it('v25：父会话有运行中的子代理时，父会话也算运行中并排到前面', async () => {
    // The base list gives `parent` a subagent catalog with two running
    // children, so the parent row shows the running state — it therefore
    // sorts to the front of its group even though `solo` is more recently
    // updated (the recency order alone would put solo first).
    const base = sessionList()
    const listOverride = {
      ...base,
      byId: {
        ...base.byId,
        solo: { ...(base.byId.solo as object), updatedAt: 9_000 } as never,
      },
    } as unknown as SessionListState
    const mounted = await mountBrowser({ listOverride })
    const keys = [...mounted.container.querySelectorAll('[data-row-key^="session:"]')]
      .map(el => el.getAttribute('data-row-key'))
    expect(keys).toEqual(['session:parent', 'session:solo'])
    await act(async () => { mounted.root.unmount() })
  })

  it('v25：同为运行中的会话按最近更新（最近活跃）排前面', async () => {
    const base = sessionList()
    const both = {
      ...base,
      byId: {
        ...base.byId,
        parent: { ...(base.byId.parent as object), running: true } as never,
        solo: { ...(base.byId.solo as object), running: true } as never,
      },
    } as unknown as SessionListState
    // parent.updatedAt (5000) > solo.updatedAt (2000) → parent leads.
    const first = await mountBrowser({ listOverride: both })
    const firstKeys = [...first.container.querySelectorAll('[data-row-key^="session:"]')]
      .map(el => el.getAttribute('data-row-key'))
    expect(firstKeys).toEqual(['session:parent', 'session:solo'])
    await act(async () => { first.root.unmount() })

    // Flip the update times → the more recently active one leads.
    const flipped = {
      ...base,
      byId: {
        ...base.byId,
        parent: { ...(base.byId.parent as object), running: true, updatedAt: 1_000 } as never,
        solo: { ...(base.byId.solo as object), running: true, updatedAt: 9_000 } as never,
      },
    } as unknown as SessionListState
    const second = await mountBrowser({ listOverride: flipped })
    const secondKeys = [...second.container.querySelectorAll('[data-row-key^="session:"]')]
      .map(el => el.getAttribute('data-row-key'))
    expect(secondKeys).toEqual(['session:solo', 'session:parent'])
    await act(async () => { second.root.unmount() })
  })

  it('v25：都不运行的会话保持原有顺序（按更新时间倒序）', async () => {
    const base = sessionList()
    const listOverride = {
      ...base,
      projectionsBySession: {},
    } as unknown as SessionListState
    const mounted = await mountBrowser({ listOverride })
    const keys = [...mounted.container.querySelectorAll('[data-row-key^="session:"]')]
      .map(el => el.getAttribute('data-row-key'))
    // parent.updatedAt 5000 > solo.updatedAt 2000 → recency order.
    expect(keys).toEqual(['session:parent', 'session:solo'])
    await act(async () => { mounted.root.unmount() })
  })

  it('v20：子会话多时默认只显示第一批，点「展开其余 N 个会话」再加载一批，不做一次性全展示', async () => {
    const rows: SessionTreeSourceRow[] = Array.from({ length: 12 }, (_, i) => ({
      childSessionId: `kid-${String(i + 1).padStart(2, '0')}`,
      parentSessionId: 'parent',
      roleName: '执行者',
      workLabel: '待处理',
      createdAt: 100 + i,
    }))
    const mounted = await mountBrowser({ sourceRows: rows })
    const parentRow = row(mounted.container, 'session:parent')!
    await act(async () => {
      parentRow.querySelector<HTMLButtonElement>('button[data-child-count]')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await act(async () => { await Promise.resolve() })
    const childRows = (): Element[] => [...mounted.container.querySelectorAll('[data-row-key^="router-child:"]')]
    // First batch: the official page size (5) — the remaining 7 wait behind the button.
    expect(childRows().length).toBe(5)
    let overflow = mounted.container.querySelector<HTMLButtonElement>('button[data-child-overflow]')
    expect(overflow).not.toBeNull()
    expect(overflow!.textContent).toContain('展开其余 7 个会话')
    // First click: one more batch of 5 → 10 rows, 2 still hidden.
    await act(async () => { overflow!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(childRows().length).toBe(10)
    overflow = mounted.container.querySelector<HTMLButtonElement>('button[data-child-overflow]')
    expect(overflow).not.toBeNull()
    expect(overflow!.textContent).toContain('展开其余 2 个会话')
    // Second click: the rest arrive and the button disappears.
    await act(async () => { overflow!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(childRows().length).toBe(12)
    expect(mounted.container.querySelector('button[data-child-overflow]')).toBeNull()
    await act(async () => { mounted.root.unmount() })
  })

  it('窄轨（wide=false）：不渲染父行与子行', async () => {
    const mounted = await mountBrowser({ wide: false })
    expect(mounted.container.querySelector('[data-row-key]')).toBeNull()
    expect(mounted.container.querySelector('button[data-tree-toggle]')).toBeNull()
    await act(async () => { mounted.root.unmount() })
  })

  for (const groupBy of ['workspace', 'flat'] as const) {
    it(`v13/v25 展示顺序：展开 all 后运行中的子行排前面，其余按最近活跃倒序（${groupBy}）`, async () => {
      // Two running children (kid-busy-new / kid-busy-old) and two idle ones
      // (kid-idle-recent / kid-idle-old). The idle trio's most recent
      // activity (900) is newer than the running pair's oldest (300), so the
      // running group still leads — but inside each group the most recently
      // active child comes first.
      const rows: SessionTreeSourceRow[] = [
        { childSessionId: 'kid-idle-recent', parentSessionId: 'parent', roleName: '调研员', workLabel: '待处理', createdAt: 100, updatedAt: 900, running: false },
        { childSessionId: 'kid-busy-old', parentSessionId: 'parent', roleName: '前端程序员', workLabel: '进行中', createdAt: 200, updatedAt: 300, running: true },
        { childSessionId: 'kid-busy-new', parentSessionId: 'parent', roleName: '测试工程师', workLabel: '进行中', createdAt: 300, updatedAt: 800, running: true },
        { childSessionId: 'kid-idle-old', parentSessionId: 'parent', roleName: '评审员', workLabel: '已报告', createdAt: 400, updatedAt: 500, running: false },
      ]
      const mounted = await mountBrowser({ sourceRows: rows, groupBy })
      const parentRow = row(mounted.container, 'session:parent')!
      await act(async () => {
        parentRow.querySelector<HTMLButtonElement>('button[data-child-count]')!
          .dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
      await act(async () => { await Promise.resolve() })
      const rendered = [...mounted.container.querySelectorAll('[data-row-key^="router-child:"]')]
        .map(el => el.getAttribute('data-row-key')!)
      // Running first (kid-busy-new 800 before kid-busy-old 300), then the idle
      // ones by last activity (kid-idle-recent 900 before kid-idle-old 500).
      expect(rendered).toEqual([
        'router-child:kid-busy-new',
        'router-child:kid-busy-old',
        'router-child:kid-idle-recent',
        'router-child:kid-idle-old',
      ])
      await act(async () => { mounted.root.unmount() })
    })

    it(`v25 多层：孙辈同样运行中优先、组内最近活跃在前（${groupBy}）`, async () => {
      // child-1 has two grandchildren: g-busy (running, lastActivity 300) and
      // g-idle (idle, lastActivity 100). With parent + child-1 expanded, the
      // grandchild rows must still put the running one first.
      const rows: SessionTreeSourceRow[] = [
        { childSessionId: 'child-1', parentSessionId: 'parent', roleName: '前端程序员', workLabel: '进行中', createdAt: 100 },
        { childSessionId: 'g-idle', parentSessionId: 'child-1', roleName: '架构设计工程师', workLabel: '已完成', createdAt: 50, updatedAt: 100, running: false },
        { childSessionId: 'g-busy', parentSessionId: 'child-1', roleName: '架构设计工程师', workLabel: '进行中', running: true, createdAt: 300 },
      ]
      const mounted = await mountBrowser({ sourceRows: rows, groupBy })
      const parentRow = row(mounted.container, 'session:parent')!
      expect(parentRow).not.toBeNull()
      await act(async () => {
        parentRow!.querySelector<HTMLButtonElement>('button[data-child-count]')!
          .dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
      await act(async () => { await Promise.resolve() })
      const child1 = row(mounted.container, 'router-child:child-1')
      expect(child1).not.toBeNull()
      await act(async () => {
        child1!.querySelector<HTMLButtonElement>('button[data-tree-toggle]')!
          .dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
      await act(async () => { await Promise.resolve() })
      const grandKeys = [...mounted.container.querySelectorAll('[data-row-key^="router-child:g-"]')]
        .map(el => el.getAttribute('data-row-key')!)
      expect(grandKeys).toEqual(['router-child:g-busy', 'router-child:g-idle'])
      // The active grandchild opens normally.
      const gBusy = row(mounted.container, 'router-child:g-busy')!
      await act(async () => { gBusy.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
      expect(mounted.open).toHaveBeenCalledWith('g-busy')
      await act(async () => { mounted.root.unmount() })
    })
  }
})
