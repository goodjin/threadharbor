import { botSessions } from '../../botSessions.ts'
/**
 * LOCAL MODIFICATIONS (threadharbor fork, based on @deepseek-ai/ui-workspace
 * 0.3.0-rc.2): independent view-state key with first-seed from official,
 * fork-order forwarding via wrapViewOrderForward, workspace menu rename/delete
 * routed to copy-owned dialogs, ⌘K/⌘O shortcut compensation, row action toast
 * on threadharbor.sessionTree.toast slot, archived-filter bidirectional sync
 * with the official store (memory state when reachable, persisted-key
 * fallback), Router subagent tree nesting: the browser renders the data-source
 * hole `threadharbor.sessionTree.sources` with `{ sourceId, publish }`,
 * subscribes the registration layer's merged `sourcesBridge` store, and
 * derives a parent → children index keyed by the parent SESSION id. Child rows
 * render under their parent session rows (default collapsed; the selected
 * session's new members auto-expand by membership change, not timestamps);
 * clicking a child opens it. The child title falls back to the role name and
 * then the session id; the running dot follows the session list's running
 * state, falling back to the record's work state "进行中". Unrelated parts
 * stay official-original.
 *
 * The workspace/session browsing region filling the sidebar shell's
 * `threadharbor.sidebar.sessionTree` hole: section header (title + view
 * options + add workspace), search, the grouped tree or flat list, and the
 * workspace dialogs. Wide state renders the full browser; rail state renders
 * the two region icons (search / add workspace) as 36px controls on the
 * shell's shared rail entry path, each requesting expansion through the
 * owner share. Adding is the header button's one action, so it raises the
 * directory flow with no menu in between; the flow and its error dialog
 * live in WorkspacePicker (same package — direct composition, no slot
 * between them). A Session row's
 * "..." menu and hover buttons are the `sidebar.workspaces.session.menu.item`
 * and `sidebar.workspaces.session.row.action` lists rendered through this
 * entry's `renderSlot`; the actions in them, this package's own included,
 * are slot entries with their own behavior, so this component threads no
 * action callbacks and hosts no action surface.
 */
import {
  type ComponentProps, type CSSProperties, type ReactNode, Fragment, useCallback, useEffect, useMemo, useRef, useState,
  useSyncExternalStore,
} from 'react'
import clsx from 'clsx'
import { WorkspaceDialogs } from './WorkspaceDialogs.tsx'
import {
  AnimatedRows, HoverCardGroup, IconArchiveCheckOutlineRegular, IconArchiveOffOutlineRegular, IconArchiveOutlineRegular,
  IconChevronsUpDownOutlineRegular, IconClockOutlineRegular, IconCloseFillRegular,
  IconFlatListOutlineRegular, IconFolderCloseRegular, IconProjectAddOutlineRegular,
  IconQueueOutlineRegular, IconSearchOutlineRegular, IconSlidersTwoOutlineRegular,
  IconWorkspaceTreeOutlineRegular, Menu, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  SessionListState, SessionSearchResultItem, SessionSummary,
} from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
// Vendored copy of a non-client subpath (see ../vendor/README.md).
import { workspaceDisplayTitle } from '../vendor/default-workspace.ts'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { DirectoryFlowOwnerProps, WorkspaceBrowserProps } from './contract/slots.ts'
import type { ArchivedFilter, GroupNode, SessionNode, SessionOrderBy, SessionRowState } from './tree.ts'
import {
  currentRowSessionId, deriveFlat, deriveGroups, deriveSearchResults, orderByRecency, sessionSearchIndex, owningGroupKey,
  owningParentFolder, pinCurrentBlank, reconcileManualOrder, sessionMemberIds, UNGROUPED_KEY, visiblePendingKind,
} from './tree.ts'
import { pendingStatus, ProjectRowItem, SearchResultItem, SessionNodeItem } from './Rows.tsx'
import { RouterChildRow } from './RouterChildRow.tsx'
import { FLAT_SESSION_ORDER_KEY, type SessionGroupBy } from './stores.ts'
import { WorkspacePickFlow } from './WorkspacePicker.tsx'
import { createTreeExpansionStore, type ChildActivity, type ChildEntry } from './expansion-store.ts'
import { useRouterChildIndex, type RouterChildIndex } from './useRouterChildSources.ts'
import { sortChildNodesByActivity, type RouterChildNode } from './router-children.ts'
import { SESSION_TREE_SOURCE_ID, type SessionTreeSourceRow } from '../sources.ts'
import css from './WorkspaceBrowser.module.css'

/**
 * Column slide length (--ds-transition-duration-slow): rail-search focus waits it out —
 * focus() forces a synchronous layout and would jank the slide.
 */
const EXPAND_SLIDE_MS = 300
/** Pause between the latest keystroke and a Host content-search request. */
const SEARCH_DEBOUNCE_MS = 250
/** `session.search` wire bound, measured in JavaScript UTF-16 code units. */
const SEARCH_QUERY_MAX_CODE_UNITS = 500
/** Non-blank Session rows visible per Workspace while no Session raises its watermark. */
const SESSION_WATERMARK_BASE = 5
/** Highest watermark that attention-bearing Sessions raise automatically; Show more and search reveals may exceed it. */
const SESSION_WATERMARK_AUTO_MAX = 50

/** Show the blank row plus the first `watermark` non-blank rows, in list order. */
function watermarkRows(sessions: readonly SessionNode[], watermark: number): {
  rows: readonly SessionNode[]
  hiddenCount: number
} {
  let count = 0
  const rows = sessions.filter((session) => {
    if (session.blank) return true
    count += 1
    return count <= watermark
  })
  return { rows, hiddenCount: sessions.length - rows.length }
}

/**
 * Smallest watermark that covers every non-blank row within the automatic maximum that is running, has a running
 * child, awaits the user, carries an unread completion, or is current, and the reveal target at any position.
 */
function requiredWatermark(
  sessions: readonly SessionNode[],
  current: SessionId | undefined,
  revealSessionId: SessionId | undefined,
): number {
  let index = 0
  let required = 0
  for (const session of sessions) {
    if (session.blank) continue
    index += 1
    const attention = index <= SESSION_WATERMARK_AUTO_MAX && (
      session.running || session.runningSubagentCount > 0 || session.pendingInteraction !== undefined
      || session.completed || session.id === current
    )
    if (attention || session.id === revealSessionId) required = index
  }
  return required
}

/** Raise each listed group's watermark to its requirement; returns `marks` itself when nothing rises. */
function raiseWatermarks(
  marks: Readonly<Record<string, number>>,
  required: ReadonlyMap<string, number>,
): Readonly<Record<string, number>> {
  let raised = marks
  for (const [key, watermark] of required) {
    if (watermark > (raised[key] ?? SESSION_WATERMARK_BASE)) raised = { ...raised, [key]: watermark }
  }
  return raised
}

/**
 * Recursive progress for every parent in the Router child tree (§4.7 v21):
 * how many descendants sit below it (direct children, grandchildren, …) and
 * how many of those have STOPPED running (finished or failed alike). A row
 * with any descendant shows the badge, and the numbers cover the whole
 * subtree — not only the direct children. `isRunning` reads the same running
 * state the rows' running icons use.
 */
export function descendantProgress(
  childrenByParent: ReadonlyMap<string, readonly RouterChildNode[]>,
  isRunning: (node: RouterChildNode) => boolean,
): Map<string, { total: number; done: number }> {
  const out = new Map<string, { total: number; done: number }>()
  const visiting = new Set<string>()
  const visit = (parentId: string): { total: number; done: number } => {
    const cached = out.get(parentId)
    if (cached !== undefined) return cached
    if (visiting.has(parentId)) return { total: 0, done: 0 } // defensive: the derivation is acyclic
    visiting.add(parentId)
    let total = 0
    let done = 0
    for (const child of childrenByParent.get(parentId) ?? []) {
      total += 1
      if (!isRunning(child)) done += 1
      const below = visit(child.childSessionId)
      total += below.total
      done += below.done
    }
    visiting.delete(parentId)
    const result = { total, done }
    out.set(parentId, result)
    return result
  }
  for (const parentId of childrenByParent.keys()) visit(parentId)
  return out
}

/** Keep controlled input and RPC payload inside the session.search wire contract. */
function sanitizeSearchQuery(value: string): string {
  const withoutNul = value.replaceAll('\0', '')
  if (withoutNul.length <= SEARCH_QUERY_MAX_CODE_UNITS) return withoutNul
  let end = SEARCH_QUERY_MAX_CODE_UNITS
  const last = withoutNul.charCodeAt(end - 1)
  const next = withoutNul.charCodeAt(end)
  if (last >= 0xD800 && last <= 0xDBFF && next >= 0xDC00 && next <= 0xDFFF) end--
  return withoutNul.slice(0, end)
}

/**
 * Accept the native drag at document level while a row drag is active: row
 * hover still owns the insertion marker, and releasing outside the list must
 * not be rendered as a rejected drop before dragend commits that last marker.
 */
function useNativeDragAcceptance(active: boolean): void {
  useEffect(() => {
    if (!active) return
    const acceptDrag = (event: DragEvent): void => {
      event.preventDefault()
      if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'move'
    }
    const acceptDrop = (event: DragEvent): void => { event.preventDefault() }
    document.addEventListener('dragover', acceptDrag)
    document.addEventListener('drop', acceptDrop)
    return () => {
      document.removeEventListener('dragover', acceptDrag)
      document.removeEventListener('drop', acceptDrop)
    }
  }, [active])
}

/**
 * One archived-filter write through the copy's store, mirrored to the official
 * view store (design §4.4 C5). The registration layer wraps the official
 * action in the opposite direction (official → copy), so calling the wrapper
 * here would recurse; both copy-side write entries go through this function.
 */
function useArchivedFilterWriter(actions: WorkspaceBrowserProps['actions']) {
  return useCallback((filter: ArchivedFilter): void => {
    // The registration layer wraps `applyArchivedFilter` so this one write also
    // lands on the official persisted key (design §4.4 C5); no separate
    // official write here, which would recurse.
    actions.applyArchivedFilter(filter)
  }, [actions])
}

/** Grouping, ordering, and archived-filter menu; own open state so it resets with the wide chrome. */
function ViewOptionsMenu({ groupBy, orderBy, archivedFilter, onGroupPick, onOrderPick, onArchivedFilterPick, t }: {
  groupBy: SessionGroupBy
  orderBy: SessionOrderBy
  archivedFilter: ArchivedFilter
  onGroupPick: (mode: SessionGroupBy) => void
  onOrderPick: (mode: SessionOrderBy) => void
  onArchivedFilterPick: (filter: ArchivedFilter) => void
  t: WorkspaceBrowserProps['t']
}) {
  const [open, setOpen] = useState(false)
  const closeOptions = useCallback((): void => { setOpen(false) }, [])
  const selectOption = useCallback((id: string): void => {
    if (id === 'workspace' || id === 'workspace-tree' || id === 'flat') onGroupPick(id)
    else if (id === 'manual' || id === 'updated') onOrderPick(id)
    else if (id === 'hide-archived') onArchivedFilterPick('default')
    else if (id === 'show-archived') onArchivedFilterPick('show')
    else if (id === 'only-archived') onArchivedFilterPick('only')
    setOpen(false)
  }, [onArchivedFilterPick, onGroupPick, onOrderPick])
  return (
    <Menu
      open={open}
      onClose={closeOptions}
      items={[
        { type: 'label' as const, id: 'group-by', text: t('groupBy.label') },
        { id: 'workspace', label: t('groupBy.workspace'), icon: <IconFolderCloseRegular /> },
        { id: 'workspace-tree', label: t('groupBy.workspaceTree'), icon: <IconWorkspaceTreeOutlineRegular /> },
        { id: 'flat', label: t('groupBy.flat'), icon: <IconFlatListOutlineRegular /> },
        { type: 'separator' as const, id: 'order-by-separator' },
        { type: 'label' as const, id: 'order-by', text: t('orderBy.label') },
        { id: 'manual', label: t('orderBy.manual'), icon: <IconChevronsUpDownOutlineRegular /> },
        { id: 'updated', label: t('orderBy.updated'), icon: <IconClockOutlineRegular /> },
        { type: 'separator' as const, id: 'archived-filter-separator' },
        { type: 'label' as const, id: 'filter-by', text: t('filterBy.label') },
        { id: 'hide-archived', label: t('viewOptions.hideArchived'), icon: <IconArchiveOffOutlineRegular /> },
        { id: 'show-archived', label: t('viewOptions.showArchived'), icon: <IconQueueOutlineRegular /> },
        { id: 'only-archived', label: t('viewOptions.onlyArchived'), icon: <IconArchiveCheckOutlineRegular /> },
      ]}
      selectedIds={[
        groupBy,
        orderBy,
        { default: 'hide-archived', show: 'show-archived', only: 'only-archived' }[archivedFilter],
      ]}
      onSelect={selectOption}
      align="end"
      dense
      listClassName={css.viewOptionsMenu}
      // Portal: the section header clips overflow, so an in-place list would
      // be cut off at the header's bounds.
      portal
      anchor={(
        <Tooltip label={t('viewOptions.label')} side="bottom" delayMs={500} portal>
          <button
            type="button"
            className={clsx(css.iconButton, css.wide)}
            aria-label={t('viewOptions.label')}
            onClick={() => { setOpen(v => !v) }}
          >
            <IconSlidersTwoOutlineRegular />
          </button>
        </Tooltip>
      )}
    />
  )
}

/** In-flight root-row drag: source identity plus the current insert marker. */
interface DragState {
  /** Workspace id, or {@link UNGROUPED_KEY} for the browser-local loose-session account. */
  accountKey: string
  sessionId: SessionNode['id']
  /** Source row was pinned at drag start; drop targets share the pinned block. */
  pinned: boolean
  /** Row the marker sits on and which half (insert above/below it). */
  over: { id: SessionNode['id']; half: 'before' | 'after' } | null
}

/** Apply a visible drop to the complete account without removing hidden members. */
function sessionDragOrder(
  order: readonly SessionId[],
  rows: readonly SessionNode[],
  drag: DragState,
  over: NonNullable<DragState['over']>,
): SessionId[] | undefined {
  const source = rows.find(row => row.id === drag.sessionId)
  const target = rows.find(row => row.id === over.id)
  if (source === undefined || target === undefined || source.blank
    || source.pinned !== drag.pinned || target.pinned !== drag.pinned
    || source.id === target.id || !order.includes(source.id)) return
  const section = rows.filter(row => row.pinned === drag.pinned)
  const sourceIndex = section.findIndex(row => row.id === source.id)
  const withoutSource = section.filter(row => row.id !== source.id)
  const insertAt = withoutSource.findIndex(row => row.id === target.id) + (over.half === 'after' ? 1 : 0)
  if (insertAt === sourceIndex) return
  const next = order.filter(id => id !== source.id)
  const targetIndex = next.indexOf(target.id)
  if (targetIndex === -1) return
  next.splice(targetIndex + (over.half === 'after' ? 1 : 0), 0, source.id)
  return pinCurrentBlank(next, rows.find(row => row.blank)?.id)
}

/** In-flight Workspace-row drag: source identity plus the current marker. */
interface WorkspaceDragState {
  workspaceId: WorkspaceId
  over: { id: WorkspaceId; half: 'before' | 'after' } | null
}

/** Resolve an insertion side across the Workspace header, descendants, and Sessions. */
function workspaceGroupHalf(e: { clientY: number; currentTarget: HTMLElement }): 'before' | 'after' {
  const rect = e.currentTarget.getBoundingClientRect()
  return e.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
}

// `sourcesBridge` / `routerChildEntries` / `expansionStore` / `childTitle` /
// `shortcuts` are browser-local handles declared in the inline shape below (not
// Pick-ed from WorkspaceBrowserProps, whose `shortcuts` is a HostObservable).
type SessionTreeProps = Pick<
  WorkspaceBrowserProps,
  'useSessionStatus' | 'startSession' | 'open' | 'renderFactorySlot' | 'useContextMenuOpener' | 'useContextMenu'
  | 'insertWorkspaceBefore' | 't' | 'treeT' | 'usePanelInfo'
  | 'useSessionAccess' | 'useWorkspaceAccess'
  | 'renderSlot'
> & PropsRenderSlots<
  | 'sidebar.workspaces.session.row.action'
  | 'sidebar.session.row.trailing'
  | 'sidebar.session.row.leading'
  | 'sidebar.session.row.hover'
  | 'threadharbor.sessionTree.sources'
> & {
  shortcuts: readonly import('@deepseek-ai/dsh-client-shortcuts/client').ShortcutCatalogEntry[]
  /** The merged Router-subagent snapshot store (registration-layer singleton). */
  sourcesBridge: ReturnType<typeof import('../sources.ts').createSessionTreeSourcesStore>
  /** Always-mounted Session list snapshot. */
  list: SessionListState
  /** Host account home for POSIX hover-path abbreviation. */
  home?: string | undefined
  /** Workspaces in Host group order with browser-projected Session order. */
  workspaces: readonly WorkspaceView[]
  /** Browser-projected order for Sessions outside every Workspace. */
  ungroupedSessionIds: readonly SessionId[]
  /** Whether the current Workspace stream has a complete Host baseline. */
  workspaceReady: boolean
  /** Grouping, ordering, and filter changes replace the view without row motion. */
  animationResetKey: string
  /** Nest Workspaces under their nearest registered ancestors. */
  nestWorkspaces: boolean
  /** Explicit persisted group expansion, including descendants in tree mode. */
  groupExpansion: Readonly<Record<string, boolean>>
  /** Persist one Workspace group's expansion. */
  setGroupExpanded: (key: string, expanded: boolean) => void
  /** Save a drag order and select Manual. */
  setSessionOrder: (accountKey: string, order: readonly string[]) => void
  /** Registry-global pin and archive sets plus the archived-visibility choice. */
  rowState: SessionRowState
  /** Switch the archived filter back to the default hide-archived view. */
  onLeaveArchivedOnly: () => void
  /** Open the rename dialog from a row title double-click. */
  onSessionRenameRequest: (sessionId: SessionNode['id'], currentTitle: string) => void
  /** One Session chosen from search that must be exposed and scrolled into view. */
  revealSessionId?: SessionId | undefined
  /** Acknowledge that the chosen Session row has been revealed. */
  onSessionRevealed: (sessionId: SessionId) => void
}

/**
 * Append the role name in fullwidth parentheses to a child-row title (§4.7
 * v23): `标题（角色名）`. Skipped when the role name is absent/blank or already
 * contained in the title text (the new Router auto-title format already ends
 * with `（角色名）`).
 */
export function withRoleSuffix(title: string, roleName?: string): string {
  const role = roleName?.trim() ?? ''
  if (role === '' || title.includes(role)) return title
  return `${title}（${role}）`
}

/** The list-empty placeholder — a glyph over the text; the archived-only view names its filter and offers the way back. */
function EmptySessions({ rowState, onLeaveArchivedOnly, t }: Pick<SessionTreeProps, 'rowState' | 'onLeaveArchivedOnly' | 't'>) {
  const archivedOnly = rowState.archivedFilter === 'only'
  return (
    <div className={css.emptyState} data-row-key="empty">
      {archivedOnly ? <IconArchiveOutlineRegular size={24} /> : <IconQueueOutlineRegular size={24} />}
      <div>{archivedOnly ? t('empty.noneArchived') : t('empty.none')}</div>
      {archivedOnly && (
        <button type="button" className={css.emptyAction} onClick={onLeaveArchivedOnly}>
          {t('empty.viewOthers')}
        </button>
      )}
    </div>
  )
}

/**
 * Whether one Workspace key sits inside a group root, following the nesting map.
 * @param parents - parent Workspace of each key; an absent entry ends the chain.
 * @param key - Workspace key to test.
 * @param root - group key the chain must reach.
 * @returns true when `key` is `root` or nested below it.
 */
function withinGroupOf(parents: ReadonlyMap<string, WorkspaceId | undefined>, key: string, root: string): boolean {
  for (let owner: string | undefined = key; owner !== undefined; owner = parents.get(owner)) {
    if (owner === root) return true
  }
  return false
}

/** One project row of the tree, bound to the group it expands and creates Sessions in. */
function GroupProjectRow({ group, parents, dropWatermarks, setGroupExpanded, startSession, newShortcut, ...rest }:
Omit<ComponentProps<typeof ProjectRowItem>, 'group' | 'onToggle' | 'onCreate'> & {
  readonly group: GroupNode
  readonly parents: ReadonlyMap<string, WorkspaceId | undefined>
  readonly dropWatermarks: (drop: (key: string) => boolean) => void
  readonly setGroupExpanded: (key: string, expanded: boolean) => void
  readonly startSession: (workspaceId: WorkspaceId) => void
  readonly newShortcut?: import('@deepseek-ai/dsh-client-shortcuts/client').ShortcutCatalogEntry | undefined
}) {
  const toggle = useCallback((): void => {
    if (group.expanded) dropWatermarks(key => withinGroupOf(parents, key, group.key))
    setGroupExpanded(group.key, !group.expanded)
  }, [dropWatermarks, group.expanded, group.key, parents, setGroupExpanded])
  const create = useCallback((workspaceId: WorkspaceId): void => {
    setGroupExpanded(group.key, true)
    startSession(workspaceId)
  }, [group.key, setGroupExpanded, startSession])
  return <ProjectRowItem {...rest} group={group} onToggle={toggle} onCreate={create} />
}

/** The scrolling session tree; unmounting drops the sessions subscription and the session watermarks. */
// Use the unfiltered tree so a collapsed branch still signals a waiting child.
function usePendingBranches(
  parentOf: RouterChildIndex['parentOf'], statuses: SessionStatusSnapshot,
  t: WorkspaceBrowserProps['t'], treeT: WorkspaceBrowserProps['treeT'],
) {
  return useMemo(() => {
    const labels = new Map<string, string>()
    for (const id of parentOf.keys()) {
      const kind = visiblePendingKind(statuses.get(id as SessionId)?.pendingInteraction?.kind)
      const label = pendingStatus(kind, t)?.trailingLabel
      if (!label) continue
      labels.set(id, label)
      // An already marked branch has already propagated to its ancestors.
      let parent = parentOf.get(id)
      while (parent !== undefined && !labels.has(parent)) {
        labels.set(parent, treeT('tree.pendingChild'))
        parent = parentOf.get(parent)
      }
    }
    return labels
  }, [parentOf, statuses, t, treeT])
}

/**
 * Recursively render one parent's Router-subagent descendants (multi-level
 * tree, design §4.7). Each child row carries its own expand toggle when it has
 * children of its own, uses the derivation's depth for indentation, and opens
 * its session through the browser's own `open` callback.
 */
function RouterChildBranch({
  parentId,
  childrenByParent,
  allChildrenByParent,
  expansionStore,
  currentId,
  now,
  open,
  childTitle,
  t,
  treeT,
  rowFilter,
  childIsActive,
  progressOf,
  pendingBranches,
}: {
  pendingBranches: ReadonlyMap<string, string>
  parentId: string
  childrenByParent: ReadonlyMap<string, readonly RouterChildNode[]>
  /** Unfiltered derivation — decides whether a child row shows its own toggle. */
  allChildrenByParent: ReadonlyMap<string, readonly RouterChildNode[]>
  expansionStore: ReturnType<typeof createTreeExpansionStore>
  currentId: string | undefined
  now: number
  open: WorkspaceBrowserProps['open']
  childTitle: (childSessionId: string, roleName?: string) => string
  t: WorkspaceBrowserProps['t']
  /** Fork-owned tree locale translate. */
  treeT: WorkspaceBrowserProps['treeT']
  /** Per-parent activity predicate used by `active` mode filtering. */
  rowFilter?: ((node: RouterChildNode) => boolean) | undefined
  /** Activity predicate for the display sort (§4.7 v13). */
  childIsActive: (node: RouterChildNode) => boolean
  /** Recursive subtree progress for a session (§4.7 v21): badge `(done/total)`. */
  progressOf: (sessionId: string) => { total: number; done: number }
}) {
  // Child-row page size (§4.7 v20): like the official session list, a parent
  // shows a first batch of its children by default and the rest arrive through
  // the "show more" button one batch at a time — never all at once. The state
  // lives with this branch instance (per parent); collapsing the parent
  // unmounts it, so the next expand starts at the first batch again.
  const [limit, setLimit] = useState(SESSION_WATERMARK_BASE)
  const rawEntries = childrenByParent.get(parentId) ?? []
  if (rawEntries.length === 0) return null
  const entries = rowFilter === undefined ? rawEntries : rawEntries.filter(rowFilter)
  if (entries.length === 0) return null
  // Display order (§4.7 v13): active first, inactive after, each group
  // keeping the derivation's createdAt/id order — same rule as the top-level
  // rows. In `active` mode the filter already kept only active rows plus the
  // selected one, so this stays a no-op there.
  const ordered = sortChildNodesByActivity(entries, childIsActive)
    .sort((a, b) => Number(pendingBranches.has(b.childSessionId)) - Number(pendingBranches.has(a.childSessionId)))
  // Never hide the selected child behind the page limit.
  const selectedIndex = currentId === undefined ? -1 : ordered.findIndex(node => node.childSessionId === currentId)
  const visibleCount = Math.min(ordered.length, Math.max(limit, selectedIndex + 1))
  const visible = ordered.slice(0, visibleCount)
  const hiddenChildren = ordered.length - visible.length
  return (
    <>
      {visible.map((child, index) => {
        const kids = allChildrenByParent.get(child.childSessionId) ?? []
        const hasChildren = kids.length > 0
        const expanded = hasChildren && expansionStore.isExpanded(child.childSessionId)
        return (
          <Fragment key={`router-child:${child.childSessionId}`}>
            <RouterChildRow
              child={{
                childSessionId: child.childSessionId,
                running: child.running,
                pendingLabel: pendingBranches.get(child.childSessionId),
                title: childTitle(child.childSessionId, child.roleName),
                createdAt: child.createdAt,
                ...(child.lastActivity !== undefined ? { lastActivity: child.lastActivity } : {}),
                ...(child.roleName !== undefined ? { roleName: child.roleName } : {}),
                ...(child.workLabel !== undefined ? { workLabel: child.workLabel } : {}),
              }}
              currentId={currentId}
              now={now}
              onOpen={(id) => open(id as SessionId)}
              depth={child.depth}
              t={t}
              treeT={treeT}
              hasChildren={hasChildren}
              expanded={expanded}
              treeState={expansionStore.modeOf(child.childSessionId)}
              treeChildren={progressOf(child.childSessionId).total}
              treeDoneChildren={progressOf(child.childSessionId).done}
              onCycleExpand={hasChildren ? () => { expansionStore.cycle(child.childSessionId) } : undefined}
              isLast={index === ordered.length - 1}
            />
            {expanded && (
              <div role="group">
                <RouterChildBranch
                  parentId={child.childSessionId}
                  childrenByParent={childrenByParent}
                  allChildrenByParent={allChildrenByParent}
                  expansionStore={expansionStore}
                  currentId={currentId}
                  now={now}
                  open={open}
                  pendingBranches={pendingBranches}
                  childTitle={childTitle}
                  t={t}
                  treeT={treeT}
                  rowFilter={rowFilter}
                  childIsActive={childIsActive}
                  progressOf={progressOf}
                />
              </div>
            )}
          </Fragment>
        )
      })}
      {hiddenChildren > 0 && (
        <button
          type="button"
          className={clsx(css.sessionOverflowButton, css.childOverflowButton)}
          data-child-overflow={parentId}
          style={{ '--dsh-router-child-depth': `${ordered[0]?.depth ?? 1}` } as React.CSSProperties}
          onClick={(e) => {
            e.stopPropagation()
            setLimit(visibleCount + SESSION_WATERMARK_BASE)
          }}
        >
          {t('sessions.expand', { n: hiddenChildren })}
        </button>
      )}
    </>
  )
}

function SessionTree({
  list, useSessionStatus, startSession, open, workspaces, ungroupedSessionIds,
  rowState, onLeaveArchivedOnly,
  workspaceReady, animationResetKey, usePanelInfo, useSessionAccess, useWorkspaceAccess,
  onSessionRenameRequest,
  renderSlot, renderFactorySlot, useContextMenuOpener, useContextMenu,
  insertWorkspaceBefore,
  nestWorkspaces, groupExpansion, setGroupExpanded,
  setSessionOrder, home, t, treeT, shortcuts,
  revealSessionId, onSessionRevealed, sourcesBridge,
}: SessionTreeProps) {
  const panelActive = usePanelInfo(info => info.activePanelId !== null)
  const statuses = useSessionStatus(s => s)
  const current = panelActive
    ? undefined
    : currentRowSessionId(list)
  // Subscribe to the registration-layer snapshot store: the data source
  // producer publishes asynchronously after mount, so reading `.rows` once
  // without subscribing would never re-render the tree (design §4.5).
  const sourceRows = useSyncExternalStore(sourcesBridge.subscribe, () => sourcesBridge.rows)
  const routerChildIndex = useRouterChildIndex(list, sourceRows, statuses)
  const [expansionStore] = useState(createTreeExpansionStore)
  const routerChildrenByParent = routerChildIndex.childrenByParent
  const parentOf = routerChildIndex.parentOf
  const pendingBranches = usePendingBranches(parentOf, statuses, t, treeT)
  const selectedSessionId: string | undefined = current ?? revealSessionId
  // The state machine compares member identity only (N3), so hand it the
  // slim ChildEntry shape rather than the render node.
  const childEntries = useMemo(
    () => new Map([...routerChildrenByParent].map(([parentId, nodes]) =>
      [parentId, nodes.map(node => ({ id: node.childSessionId }))])),
    [routerChildrenByParent],
  )
  // Reconcile after render so a data arrival and a selection change apply in
  // the same pass (a new child on the selected parent expands it; a hidden
  // selection opens its non-manually-collapsed ancestors).
  const [, forceExpand] = useState(0)
  const [expandVersion, setExpandVersion] = useState(0)
  // Re-render whenever the expansion store changes (manual toggle, R1/R2);
  // the version counter also drives the filtered-entry memos so they recompute
  // when a parent's mode flips.
  useEffect(() => expansionStore.subscribe(() => {
    forceExpand(v => v + 1)
    setExpandVersion(v => v + 1)
  }), [expansionStore])
  // A 30s tick drives the inactive rule: a child that crosses the 10-minute
  // boundary disappears on its own, and a freshly active one reappears, while
  // any Router-subagent row exists. Cleared on unmount / when no children.
  const hasRouterChildren = routerChildrenByParent.size > 0
  const [, setNow] = useState(() => Date.now())
  void hasRouterChildren
  useEffect(() => {
    if (!hasRouterChildren) return
    const timer = window.setInterval(() => { setNow(Date.now()) }, 30_000)
    return () => { window.clearInterval(timer) }
  }, [hasRouterChildren])
  const now = Date.now()
  // Per-child activity facts (running / last activity) for the inactive rule;
  // shared by the reconcile and the active-mode filter.
  const nodeActivityFor = useCallback((node: RouterChildNode): ChildActivity => {
    const status = statuses.get(node.childSessionId as SessionId)
    return {
      running: status?.running ?? node.running,
      pending: pendingBranches.has(node.childSessionId),
      ...(node.lastActivity === undefined ? {} : { lastActivity: node.lastActivity }),
    }
  }, [statuses, pendingBranches])
  useEffect(() => {
    expansionStore.reconcile({
      selectedSessionId,
      childrenByParent: childEntries,
      parentOf,
      now,
      childActivity: new Map([...routerChildrenByParent].flatMap(([parentId, nodes]) =>
        nodes.map(node => [node.childSessionId, nodeActivityFor(node)] as const))),
    })
    forceExpand(v => v + 1)
  }, [expansionStore, childEntries, parentOf, selectedSessionId, now, routerChildrenByParent, nodeActivityFor])
  // Child row title (N4/N5, v19; v23): shown like any other session row — the
  // session's own title, with a v23 addition: when `title` is absent (the host
  // projects a subagent's title only into `displayTitle` /
  // `projectionValues.title` after the row was first created without one), the
  // projected title is used instead — read from `projectionValues.title`, not
  // `displayTitle`, because the latter also carries the subagent-catalog
  // `child.label` / session-id fallbacks which are not a title. A blank session
  // still reads the localized
  // New Session label and a truly untitled one 「未命名」; a child absent from
  // the list falls back to its session id. When the row's role name is known
  // and not already contained in the title text, it is appended in fullwidth
  // parentheses — `标题（角色名）`.
  const childTitle = useCallback((childSessionId: string, roleName?: string): string => {
    const node: SessionSummary | undefined = list.byId[childSessionId as SessionId]
    if (node === undefined) return childSessionId
    if (node.blank === true) return t('session.new')
    const projected = node.projectionValues?.title
    const title = ((node.title !== undefined && node.title.trim() !== '' ? node.title : '') ||
      (typeof projected === 'string' ? projected : '')).trim()
    return withRoleSuffix(title !== '' ? title : t('session.untitled'), roleName)
  }, [list, t])
  const revealGroup = revealSessionId === undefined || !workspaceReady
    ? undefined
    : owningGroupKey(workspaces, revealSessionId)
  const revealSession = useCallback((node: SessionNode): void => { onSessionRevealed(node.id) }, [onSessionRevealed])
  // Per-group raised watermarks; an absent key means the base watermark.
  const [storedWatermarks, setStoredWatermarks] = useState<Readonly<Record<string, number>>>({})
  // Advances on user-driven watermark changes so AnimatedRows settles them; automatic raises animate.
  const [watermarkMotionKey, setWatermarkMotionKey] = useState(0)
  // Transient drag marker state; the selected mode owns the resulting order.
  const [drag, setDrag] = useState<DragState | null>(null)
  const sessionDropCommitted = useRef(false)
  const [workspaceDrag, setWorkspaceDrag] = useState<WorkspaceDragState | null>(null)
  const workspaceDropCommitted = useRef(false)
  const nativeDragActive = drag !== null || workspaceDrag !== null
  useNativeDragAcceptance(nativeDragActive)
  const currentGroup = current === undefined || !workspaceReady
    ? undefined
    : owningGroupKey(workspaces, current)
  useEffect(() => {
    if (current === undefined || currentGroup === undefined || Object.hasOwn(groupExpansion, currentGroup)) return
    setGroupExpanded(currentGroup, true)
  }, [current, currentGroup, setGroupExpanded, groupExpansion])
  const parents = useMemo(() => {
    if (!nestWorkspaces) return new Map<string, WorkspaceId | undefined>()
    const keysByPath = new Map(workspaces.map(workspace => [workspace.path, workspace.workspaceId]))
    const paths = [...keysByPath.keys()]
    return new Map<string, WorkspaceId | undefined>(workspaces.map((workspace) => {
      const path = owningParentFolder(workspace.path, paths)
      return [workspace.workspaceId, path === undefined ? undefined : keysByPath.get(path)]
    }))
  }, [nestWorkspaces, workspaces])
  const currentAncestors = useMemo(() => {
    const keys = new Set<string>()
    for (let key = currentGroup === undefined ? undefined : parents.get(currentGroup); key !== undefined; key = parents.get(key)) {
      keys.add(key)
    }
    return keys
  }, [currentGroup, parents])
  const expandedGroups = useMemo(() => {
    const ancestorKeys = new Set<string | undefined>(parents.values())
    return [...workspaces.map(workspace => workspace.workspaceId), UNGROUPED_KEY]
      .filter(key => groupExpansion[key] ?? ancestorKeys.has(key))
  }, [groupExpansion, parents, workspaces])
  const groups = useMemo(
    () => deriveGroups(list, workspaces, rowState, statuses, {
      expandedGroups,
      ungroupedOrder: ungroupedSessionIds,
    }),
    [list, workspaces, rowState, statuses, expandedGroups, ungroupedSessionIds],
  )
  useEffect(() => {
    for (let key = revealGroup; key !== undefined; key = parents.get(key)) {
      if (groupExpansion[key] === false || (key === revealGroup && groupExpansion[key] !== true)) {
        setGroupExpanded(key, true)
      }
    }
  }, [groupExpansion, parents, revealGroup, setGroupExpanded])
  const baselines = new Map(groups.map(group => [group.key, Math.max(SESSION_WATERMARK_BASE, requiredWatermark(
    group.sessions,
    current,
    group.key === revealGroup ? revealSessionId : undefined,
  ))]))
  const foldedKeys = new Set(groups.filter(group => !group.expanded).map(group => group.key))
  const underFoldedAncestor = (key: string): boolean => {
    for (let owner = parents.get(key); owner !== undefined; owner = parents.get(owner)) {
      if (foldedKeys.has(owner)) return true
    }
    return false
  }
  // A group hidden by a folded ancestor keeps its own expansion and rows but must not raise its watermark.
  const requiredWatermarks = new Map([...baselines].filter(([key]) => !underFoldedAncestor(key)))
  const sessionWatermarks = raiseWatermarks(storedWatermarks, requiredWatermarks)
  // Raising during render keeps the watermark monotonic without committing a lower frame first.
  if (sessionWatermarks !== storedWatermarks) setStoredWatermarks(marks => raiseWatermarks(marks, requiredWatermarks))
  const dropWatermarks = useCallback((drop: (key: string) => boolean): void => {
    if (!Object.keys(storedWatermarks).some(drop)) return
    setStoredWatermarks(marks => Object.fromEntries(Object.entries(marks).filter(([key]) => !drop(key))))
    setWatermarkMotionKey(key => key + 1)
  }, [storedWatermarks])
  const commitSessionDrag = (activeDrag: DragState, over: NonNullable<DragState['over']>): void => {
    if (sessionDropCommitted.current) return
    sessionDropCommitted.current = true
    setDrag(null)
    const group = groups.find(candidate => candidate.key === activeDrag.accountKey)
    if (group === undefined) return
    if (over.id === activeDrag.sessionId) return
    const accountSessionIds = activeDrag.accountKey === UNGROUPED_KEY
      ? ungroupedSessionIds
      : workspaces.find(workspace => workspace.workspaceId === activeDrag.accountKey)?.sessionIds
    if (accountSessionIds === undefined) return
    const renderedSessions = watermarkRows(group.sessions, sessionWatermarks[group.key] ?? SESSION_WATERMARK_BASE).rows
    const nextOrder = sessionDragOrder(accountSessionIds, renderedSessions, activeDrag, over)
    if (nextOrder !== undefined) setSessionOrder(activeDrag.accountKey, nextOrder)
  }
  const commitWorkspaceDrag = (
    activeDrag: WorkspaceDragState,
    over: NonNullable<WorkspaceDragState['over']>,
  ): void => {
    if (workspaceDropCommitted.current) return
    workspaceDropCommitted.current = true
    setWorkspaceDrag(null)
    const owner = parents.get(activeDrag.workspaceId)
    const siblings = workspaces.filter(workspace => parents.get(workspace.workspaceId) === owner)
    const rowIndex = siblings.findIndex(workspace => workspace.workspaceId === over.id)
    if (rowIndex === -1) return
    const anchor = over.half === 'before' ? over.id : siblings[rowIndex + 1]?.workspaceId
    if (anchor === activeDrag.workspaceId) return
    const sourceIndex = siblings.findIndex(workspace => workspace.workspaceId === activeDrag.workspaceId)
    const anchorIndex = anchor === undefined
      ? siblings.length
      : siblings.findIndex(workspace => workspace.workspaceId === anchor)
    if (sourceIndex !== -1 && (anchorIndex === sourceIndex || anchorIndex === sourceIndex + 1)) return
    insertWorkspaceBefore(activeDrag.workspaceId, anchor).catch((reason: unknown) => {
      console.warn('workspace reorder rejected:', reason)
    })
  }
  const childrenByParent = useMemo(() => {
    const rendered = new Set(groups.map(group => group.key))
    const children = new Map<string | undefined, GroupNode[]>()
    for (const group of groups) {
      // The archived-only view drops empty groups, so an ancestor may be
      // absent; nest under the nearest rendered one.
      let parent = parents.get(group.key)
      while (parent !== undefined && !rendered.has(parent)) parent = parents.get(parent)
      const siblings = children.get(parent)
      if (siblings === undefined) children.set(parent, [group])
      else siblings.push(group)
    }
    return children
  }, [groups, parents])
  // Router-subagent children attached to each rendered parent session id, in
  // sibling order (already sorted by createdAt then id in the derivation),
  // filtered by the parent's own expand mode (design §4.6 v5): `collapsed`
  // hides the block, `active` renders only active children plus the selected
  // one, `all` renders everything.
  const routerChildEntries = useMemo(() => {
    const byParent = new Map<string, RouterChildNode[]>()
    for (const [parentId, nodes] of routerChildrenByParent) {
      if (nodes.length === 0) continue
      const mode = expansionStore.modeOf(parentId)
      if (mode === 'collapsed') continue
      const visible = mode === 'all'
        ? nodes
        : nodes.filter(node => {
          if (node.childSessionId === selectedSessionId) return true
          return expansionStore.childActiveAt(nodeActivityFor(node), now)
        })
      if (visible.length === 0) continue
      byParent.set(parentId, sortChildNodesByActivity(visible, node =>
        node.childSessionId === selectedSessionId
        || expansionStore.childActiveAt(nodeActivityFor(node), now)))
    }
    return byParent
  }, [expansionStore, expandVersion, now, routerChildrenByParent, selectedSessionId, nodeActivityFor])
  // Per-child activity facts (running / last activity) for the inactive rule.
  // Total children per parent (unfiltered) for the count badge and the +N hint.
  const routerChildTotals = useMemo(() => {
    const totals = new Map<string, number>()
    for (const [parentId, nodes] of routerChildrenByParent) {
      if (nodes.length > 0) totals.set(parentId, nodes.length)
    }
    return totals
  }, [routerChildrenByParent])
  // Recursive progress per parent (§4.7 v21): total descendants (children,
  // grandchildren, …) and how many of them have STOPPED running — finished or
  // failed alike; the badge's "(done/total)" covers the whole subtree, not just
  // the direct children. "Stopped" reads the same effective running state as
  // the rows' running icons (live status → session list → source row → the
  // workLabel 「进行中」 fallback).
  const descendantCounts = useMemo(
    () => descendantProgress(routerChildrenByParent, node => nodeActivityFor(node).running),
    [routerChildrenByParent, nodeActivityFor],
  )
  const rootGroups = childrenByParent.get(undefined) ?? []
  const workspaceDropAtListStart = rootGroups[0]?.workspaceId !== undefined
    && workspaceDrag?.over?.id === rootGroups[0].workspaceId
    && workspaceDrag.over.half === 'before'

  const rowKeys: string[] = groups.length === 0 ? ['empty'] : []
  const renderGroup = (group: GroupNode, depth: number): ReactNode => {
    const workspaceId = group.workspaceId
    const children = childrenByParent.get(group.key) ?? []
    const compatibleDrag = workspaceDrag !== null && parents.get(workspaceDrag.workspaceId) === parents.get(group.key)
    const watermark = sessionWatermarks[group.key] ?? SESSION_WATERMARK_BASE
    const collapsed = watermarkRows(group.sessions, baselines.get(group.key) ?? SESSION_WATERMARK_BASE)
    const visible = watermarkRows(group.sessions, watermark)
    const sessionsExpanded = visible.hiddenCount === 0
    rowKeys.push(`workspace:${group.key}`)
    const childRows = group.expanded ? children.map(child => renderGroup(child, depth + 1)) : []
    const sessions = visible.rows
    for (const node of sessions) rowKeys.push(`session:${node.id}`)
    if (collapsed.hiddenCount > 0) rowKeys.push(`overflow:${group.key}`)

    const parentExpanded = expansionStore.isExpanded(group.key)
    const workspaceMarker = workspaceId !== undefined && workspaceDrag?.over?.id === workspaceId
      ? workspaceDrag.over.half
      : null
    const workspaceDragProps = workspaceId === undefined ? undefined : {
      start: () => {
        workspaceDropCommitted.current = false
        setWorkspaceDrag({ workspaceId, over: null })
      },
      end: () => {
        if (workspaceDrag?.over !== null && workspaceDrag?.over !== undefined) {
          commitWorkspaceDrag(workspaceDrag, workspaceDrag.over)
        } else {
          setWorkspaceDrag(null)
        }
        workspaceDropCommitted.current = false
      },
    }
    const hoverWorkspace = workspaceId === undefined || !compatibleDrag
      ? undefined
      : (half: 'before' | 'after') => {
        setWorkspaceDrag(active => active === null
          ? active
          : { ...active, over: { id: workspaceId, half } })
      }
    const dropWorkspace = workspaceId === undefined || !compatibleDrag
      ? undefined
      : (half: 'before' | 'after') => {
        commitWorkspaceDrag(workspaceDrag, { id: workspaceId, half })
      }
    // Group section: header, descendant Workspaces, and own Session rows. The
    // inter-group breathing room is the section's own margin
    // (WorkspaceBrowser.module.css).
    return (
      <div
        key={group.key}
        style={{
          '--dsh-workspace-indent': `${depth * 12}px`,
        } as CSSProperties}
        className={clsx(
          css.groupSection,
          workspaceMarker === 'before' && css.workspaceDropBefore,
          workspaceMarker === 'after' && css.workspaceDropAfter,
        )}
        onDragOver={workspaceDrag === null
          ? undefined
          : (e) => {
            e.preventDefault()
            if (hoverWorkspace === undefined && parents.get(group.key) !== undefined) return
            e.stopPropagation()
            if (hoverWorkspace === undefined) {
              e.dataTransfer.dropEffect = 'none'
              if (workspaceDrag.over !== null) setWorkspaceDrag({ ...workspaceDrag, over: null })
            } else {
              e.dataTransfer.dropEffect = 'move'
              hoverWorkspace(workspaceGroupHalf(e))
            }
          }}
        onDrop={workspaceDrag === null
          ? undefined
          : (e) => {
            e.preventDefault()
            if (dropWorkspace === undefined && parents.get(group.key) !== undefined) return
            e.stopPropagation()
            if (dropWorkspace === undefined) {
              workspaceDropCommitted.current = true
              setWorkspaceDrag(null)
            } else {
              dropWorkspace(workspaceGroupHalf(e))
            }
          }}
      >
        <GroupProjectRow
          newShortcut={shortcuts.find(row => row.id === 'session.new')}
          group={group}
          renderFactorySlot={renderFactorySlot} useContextMenu={useContextMenu} useContextMenuOpener={useContextMenuOpener}
          useWorkspaceAccess={useWorkspaceAccess}
          containsCurrentDescendant={currentAncestors.has(group.key)}
          home={home}
          t={t}
          parents={parents}
          dropWatermarks={dropWatermarks}
          setGroupExpanded={setGroupExpanded}
          startSession={startSession}
          drag={workspaceDragProps}
        />
        {childRows.length > 0 && (
          <div role="group">
            {childRows}
          </div>
        )}
        {sessions.map((node) => {
        // Session drag never leaves its browser-local account, and pinned
        // rows reorder only within their leading pinned block.
          const sameGroupDrag = drag !== null && drag.accountKey === group.key
          const compatibleTarget = sameGroupDrag && drag.pinned === node.pinned
          const normalizeHalf = (half: 'before' | 'after'): 'before' | 'after' =>
            node.blank ? 'after' : half
          const dragProps = {
            start: () => {
              sessionDropCommitted.current = false
              setDrag({ accountKey: group.key, sessionId: node.id, pinned: node.pinned, over: null })
            },
            active: compatibleTarget,
            marker: sameGroupDrag && drag.over?.id === node.id ? drag.over.half : null,
            hover: (half: 'before' | 'after') => {
            /* v8 ignore next -- narrowing guard: Rows gates hover on `active`, which is false while the drag state is null. */
              setDrag(d => (d === null ? d : {
                ...d, over: { id: node.id, half: normalizeHalf(half) },
              }))
            },
            drop: (half: 'before' | 'after') => {
            /* v8 ignore next -- narrowing guard: Rows gates drop on `active`, which is false while the drag state is null. */
              if (drag === null) return
              commitSessionDrag(drag, { id: node.id, half: normalizeHalf(half) })
            },
            end: (claimed: boolean) => {
              if (!claimed && drag?.over !== null && drag?.over !== undefined) commitSessionDrag(drag, drag.over)
              else setDrag(null)
              sessionDropCommitted.current = false
            },
          }
          // Router-subagent children nest under their parent SESSION row,
          // keyed by the session id `node.id` (a child session id is never
          // itself a tree parent in this design). The expand button cycles the
          // parent's mode (collapsed → all → collapsed); FlatList has the same
          // wiring keyed off `row.id`.
          const rawChildren = routerChildrenByParent.get(node.id) ?? []
          const hasChildren = rawChildren.length > 0
          const parentMode = expansionStore.modeOf(node.id)
          const childEntries = routerChildEntries.get(node.id) ?? []
          const childExpanded = hasChildren && expansionStore.isExpanded(node.id)
          return (
            <Fragment key={node.id}>
            <SessionNodeItem
              node={node}
              currentId={current}
              now={now}
              onOpen={open}
              onRenameRequest={onSessionRenameRequest}
              renderSlot={renderSlot}
              renderFactorySlot={renderFactorySlot} useContextMenu={useContextMenu}
              useContextMenuOpener={useContextMenuOpener}
              onReveal={node.id === revealSessionId && group.key === revealGroup ? revealSession : undefined}
              drag={dragProps}
              home={home}
              useSessionAccess={useSessionAccess}
              t={t}
              treeT={treeT}
              expanded={childExpanded}
              treeState={parentMode}
              descendantPending={pendingBranches.has(node.id)}
              treeChildren={descendantCounts.get(node.id)?.total ?? 0}
              onCycleExpand={hasChildren ? () => { expansionStore.cycle(node.id) } : undefined}
              treeDoneChildren={descendantCounts.get(node.id)?.done ?? 0}
            />
            {childExpanded && (
              <div role="group">
                <RouterChildBranch
                  parentId={node.id}
                  childrenByParent={routerChildrenByParent}
                  allChildrenByParent={routerChildrenByParent}
                  expansionStore={expansionStore}
                  currentId={current ?? undefined}
                  now={now}
                  open={open}
                  pendingBranches={pendingBranches}
                  childTitle={childTitle}
                  t={t}
                  treeT={treeT}
                  rowFilter={parentMode === 'all'
                    ? undefined
                    : (node: RouterChildNode) =>
                        node.childSessionId === selectedSessionId
                        || expansionStore.childActiveAt(nodeActivityFor(node), now)}
                  childIsActive={(node: RouterChildNode) =>
                    node.childSessionId === selectedSessionId
                    || expansionStore.childActiveAt(nodeActivityFor(node), now)}
                  progressOf={(sessionId: string) => descendantCounts.get(sessionId) ?? { total: 0, done: 0 }}
                />
              </div>
            )}
            </Fragment>
          )
        })}
        {collapsed.hiddenCount > 0 && (
          <button
            type="button"
            className={css.sessionOverflowButton}
            data-row-key={`overflow:${group.key}`}
            aria-expanded={sessionsExpanded}
            onClick={() => {
              if (sessionsExpanded) {
                dropWatermarks(key => key === group.key)
                return
              }
              setStoredWatermarks(marks => ({
                ...marks,
                [group.key]: visible.hiddenCount <= SESSION_WATERMARK_BASE ? Infinity : watermark + SESSION_WATERMARK_BASE,
              }))
              setWatermarkMotionKey(key => key + 1)
            }}
          >
            {sessionsExpanded
              ? t('sessions.collapse')
              : t('sessions.expand', { n: visible.hiddenCount })}
          </button>
        )}
      </div>
    )
  }

  const groupRows = rootGroups.map(group => renderGroup(group, 0))
  return (
    <HoverCardGroup className={clsx(css.treeBody, css.wide)}>
      {workspaceDropAtListStart && <span className={css.listTopDropIndicator} aria-hidden="true" />}
      <AnimatedRows
        className={clsx(css.list, workspaceDropAtListStart && css.listTopDropActive)}
        role="tree"
        label={t('section.sessions')}
        rowKeys={rowKeys}
        ready={list.phase === 'ready' && workspaceReady && !nativeDragActive}
        resetKey={JSON.stringify([animationResetKey, watermarkMotionKey])}
      >
        {groups.length === 0 && (
          <EmptySessions rowState={rowState} onLeaveArchivedOnly={onLeaveArchivedOnly} t={t} />
        )}
        {groupRows}
      </AnimatedRows>
    </HoverCardGroup>
  )
}

/** The flat "In one list" body: every session is one draggable top-level row. */
function FlatList({
  list, sessionIds, rowState, onLeaveArchivedOnly, useSessionStatus, useSessionAccess, open, onSessionRenameRequest,
  usePanelInfo, setSessionOrder, workspaceReady, animationResetKey,
  revealSessionId, onSessionRevealed, renderSlot, renderFactorySlot, useContextMenuOpener, useContextMenu, home, t, treeT,
  sourcesBridge,
}: Pick<
  SessionTreeProps,
  | 'useSessionStatus'
  | 'useSessionAccess'
  | 'open'
  | 'onSessionRenameRequest'
  | 'renderSlot'
  | 'renderFactorySlot' | 'useContextMenuOpener' | 'useContextMenu'
  | 'usePanelInfo'
  | 'setSessionOrder'
  | 'workspaceReady'
  | 'animationResetKey'
  | 'revealSessionId'
  | 'onSessionRevealed'
  | 'rowState'
  | 'onLeaveArchivedOnly'
  | 'home'
  | 't'
  | 'treeT'
  | 'list'
  | 'sourcesBridge'
> & { sessionIds: readonly SessionId[] }) {
  const revealSession = useCallback((node: SessionNode): void => { onSessionRevealed(node.id) }, [onSessionRevealed])
  const panelActive = usePanelInfo(info => info.activePanelId !== null)
  const statuses = useSessionStatus(s => s)
  const rows = useMemo(
    () => deriveFlat(list, sessionIds, rowState, statuses),
    [list, sessionIds, rowState, statuses],
  )
  // Flat mode nests Router subagents the same way grouped mode does, keyed by
  // the parent SESSION id. Derived from the registration-layer singleton;
  // subscribing re-renders when the producer publishes after mount.
  const sourceRows = useSyncExternalStore(sourcesBridge.subscribe, () => sourcesBridge.rows)
  const routerChildIndex = useRouterChildIndex(list, sourceRows, statuses)
  const routerChildrenByParent = routerChildIndex.childrenByParent
  const parentOf = routerChildIndex.parentOf
  const pendingBranches = usePendingBranches(parentOf, statuses, t, treeT)
  const [expansionStore] = useState(createTreeExpansionStore)
  // Child row title (N4/N5, v19; v23): the session's own title — blank → 「新会话」,
  // untitled → 「未命名」, absent from the list → the session id; a missing
  // `title` field reads the projected one (`projectionValues.title`, v23 —
  // `displayTitle` would also carry the catalog `child.label` fallback, which
  // is not a title). The role name is appended in parentheses when not already
  // in the title text.
  const childTitle = useCallback((childSessionId: string, roleName?: string): string => {
    const node: SessionSummary | undefined = list.byId[childSessionId as SessionId]
    if (node === undefined) return childSessionId
    if (node.blank === true) return t('session.new')
    const projected = node.projectionValues?.title
    const title = ((node.title !== undefined && node.title.trim() !== '' ? node.title : '') ||
      (typeof projected === 'string' ? projected : '')).trim()
    return withRoleSuffix(title !== '' ? title : t('session.untitled'), roleName)
  }, [list, t])
  const [, forceExpand] = useState(0)
  const [expandVersion, setExpandVersion] = useState(0)
  const currentId = panelActive
    ? undefined
    : currentRowSessionId(list)
  const selectedSessionId: string | undefined = currentId ?? revealSessionId
  const childEntries = useMemo(
    () => new Map([...routerChildrenByParent].map(([parentId, nodes]) =>
      [parentId, nodes.map(node => ({ id: node.childSessionId }))])),
    [routerChildrenByParent],
  )
  // Per-child activity facts (running / last activity) for the inactive rule;
  // shared by the reconcile and the active-mode filter.
  const nodeActivityFor = useCallback((node: RouterChildNode): ChildActivity => {
    const status = statuses.get(node.childSessionId as SessionId)
    return {
      running: status?.running ?? node.running,
      pending: pendingBranches.has(node.childSessionId),
      ...(node.lastActivity === undefined ? {} : { lastActivity: node.lastActivity }),
    }
  }, [statuses, pendingBranches])
  // 30s tick drives the inactive rule (see SessionTree); cleared when no
  // Router-subagent children exist.
  const hasRouterChildren = routerChildrenByParent.size > 0
  const [nowTick, setNowTick] = useState(() => Date.now())
  const now = nowTick
  useEffect(() => {
    if (!hasRouterChildren) return
    const timer = window.setInterval(() => { setNowTick(Date.now()) }, 30_000)
    return () => { window.clearInterval(timer) }
  }, [hasRouterChildren])
  useEffect(() => expansionStore.subscribe(() => {
    forceExpand(v => v + 1)
    setExpandVersion(v => v + 1)
  }), [expansionStore])
  useEffect(() => {
    expansionStore.reconcile({
      selectedSessionId,
      childrenByParent: childEntries,
      parentOf,
      now,
      childActivity: new Map([...routerChildrenByParent].flatMap(([parentId, nodes]) =>
        nodes.map(node => [node.childSessionId, nodeActivityFor(node)] as const))),
    })
    forceExpand(v => v + 1)
  }, [expansionStore, childEntries, parentOf, selectedSessionId, now, routerChildrenByParent, nodeActivityFor])
  // Filtered entries + per-parent hidden-inactive counts for the flat rows.
  const routerChildEntries = useMemo(() => {
    const byParent = new Map<string, RouterChildNode[]>()
    for (const [parentId, nodes] of routerChildrenByParent) {
      const mode = expansionStore.modeOf(parentId)
      if (mode === 'collapsed') continue
      const visible = mode === 'all'
        ? nodes
        : nodes.filter(node => node.childSessionId === selectedSessionId
          || expansionStore.childActiveAt(nodeActivityFor(node), now))
      if (visible.length === 0) continue
      byParent.set(parentId, sortChildNodesByActivity(visible, node =>
        node.childSessionId === selectedSessionId
        || expansionStore.childActiveAt(nodeActivityFor(node), now)))
    }
    return byParent
  }, [expansionStore, expandVersion, now, routerChildrenByParent, selectedSessionId, nodeActivityFor])
  // Recursive progress per parent (§4.7 v21): total descendants (children,
  // grandchildren, …) and how many of them have STOPPED running — finished or
  // failed alike; the badge's "(done/total)" covers the whole subtree, not just
  // the direct children. "Stopped" reads the same effective running state as
  // the rows' running icons (live status → session list → source row → the
  // workLabel 「进行中」 fallback).
  const descendantCounts = useMemo(
    () => descendantProgress(routerChildrenByParent, node => nodeActivityFor(node).running),
    [routerChildrenByParent, nodeActivityFor],
  )
  const [drag, setDrag] = useState<DragState | null>(null)
  const dropCommitted = useRef(false)
  useNativeDragAcceptance(drag !== null)
  const commitDrag = (activeDrag: DragState, over: NonNullable<DragState['over']>): void => {
    if (dropCommitted.current) return
    dropCommitted.current = true
    setDrag(null)
    const nextOrder = sessionDragOrder(sessionIds, rows, activeDrag, over)
    if (nextOrder !== undefined) setSessionOrder(FLAT_SESSION_ORDER_KEY, nextOrder)
  }
  return (
    <HoverCardGroup className={clsx(css.treeBody, css.wide)}>
      <AnimatedRows
        className={clsx(css.list, css.flatList)}
        role="tree"
        label={t('section.sessions')}
        rowKeys={rows.length === 0 ? ['empty'] : rows.flatMap(row => {
          const kids = routerChildEntries.get(row.id) ?? []
          const keys = [`session:${row.id}`]
          if (kids.length > 0 && expansionStore.isExpanded(row.id)) {
            for (const child of kids) keys.push(`router-child:${child.childSessionId}`)
          }
          return keys
        })}
        ready={list.phase === 'ready' && workspaceReady && drag === null}
        resetKey={animationResetKey}
      >
        {rows.length === 0 && (
          <EmptySessions rowState={rowState} onLeaveArchivedOnly={onLeaveArchivedOnly} t={t} />
        )}
        {rows.map((node) => {
          const active = drag !== null && drag.pinned === node.pinned
          const normalizeHalf = (half: 'before' | 'after'): 'before' | 'after' =>
            node.blank ? 'after' : half
          // Flat mode nests Router subagents the same way grouped mode does,
          // keyed by the parent SESSION id.
          const rawChildren = routerChildrenByParent.get(node.id) ?? []
          const hasChildren = rawChildren.length > 0
          const childEntries = routerChildEntries.get(node.id) ?? []
          const childExpanded = hasChildren && expansionStore.isExpanded(node.id)
          return (
            <Fragment key={node.id}>
            <SessionNodeItem
              node={node}
              currentId={currentId}
              now={now}
              onOpen={open}
              onRenameRequest={onSessionRenameRequest}
              renderSlot={renderSlot}
              renderFactorySlot={renderFactorySlot} useContextMenu={useContextMenu}
              useContextMenuOpener={useContextMenuOpener}
              onReveal={node.id === revealSessionId ? revealSession : undefined}
              useSessionAccess={useSessionAccess}
              drag={{
                start: () => {
                  dropCommitted.current = false
                  setDrag({ accountKey: FLAT_SESSION_ORDER_KEY, sessionId: node.id, pinned: node.pinned, over: null })
                },
                active,
                marker: active && drag.over?.id === node.id ? drag.over.half : null,
                hover: (half) => {
                  setDrag(current => current === null ? current : {
                    ...current, over: { id: node.id, half: normalizeHalf(half) },
                  })
                },
                drop: (half) => {
                  if (drag !== null) commitDrag(drag, { id: node.id, half: normalizeHalf(half) })
                },
                end: (claimed) => {
                  if (!claimed && drag?.over !== null && drag?.over !== undefined) commitDrag(drag, drag.over)
                  else setDrag(null)
                  dropCommitted.current = false
                },
              }}
              home={home}
              t={t}
              treeT={treeT}
              expanded={childExpanded}
              treeState={expansionStore.modeOf(node.id)}
              descendantPending={pendingBranches.has(node.id)}
              treeChildren={descendantCounts.get(node.id)?.total ?? 0}
              onCycleExpand={hasChildren ? () => { expansionStore.cycle(node.id) } : undefined}
              treeDoneChildren={descendantCounts.get(node.id)?.done ?? 0}
            />
            {childExpanded && (
              <div role="group">
                <RouterChildBranch
                  parentId={node.id}
                  childrenByParent={routerChildEntries}
                  allChildrenByParent={routerChildrenByParent}
                  expansionStore={expansionStore}
                  currentId={currentId ?? undefined}
                  now={now}
                  open={open}
                  pendingBranches={pendingBranches}
                  childTitle={childTitle}
                  t={t}
                  treeT={treeT}
                  childIsActive={(node: RouterChildNode) =>
                    node.childSessionId === selectedSessionId
                    || expansionStore.childActiveAt(nodeActivityFor(node), now)}
                  progressOf={(sessionId: string) => descendantCounts.get(sessionId) ?? { total: 0, done: 0 }}
                />
              </div>
            )}
            </Fragment>
          )
        })}
      </AnimatedRows>
    </HoverCardGroup>
  )
}

interface RemoteSearchState {
  query: string
  status: 'idle' | 'loading' | 'ready' | 'error'
  items: readonly SessionSearchResultItem[]
  hasMore: boolean
}

/** Flat search body: local metadata matches plus the current Host result page. */
function SearchResults({
  useSessions,
  useSessionStatus,
  open,
  onUnarchive,
  workspaces,
  archivedSessionIds,
  archivedFilter,
  query,
  remote,
  resultLimit,
  usePanelInfo,
  useSessionAccess,
  t,
}: Pick<WorkspaceBrowserProps, 'useSessions' | 'useSessionStatus' | 'open' | 't' | 'usePanelInfo' | 'useSessionAccess'> & {
  workspaces: readonly WorkspaceView[]
  archivedSessionIds: readonly SessionNode['id'][]
  /** Search matches follow the archived filter selected for the list. */
  archivedFilter: ArchivedFilter
  /** Unarchive an archived result row in place. */
  onUnarchive: (id: SessionNode['id']) => void
  query: string
  remote: RemoteSearchState
  resultLimit: number
}) {
  const panelActive = usePanelInfo(info => info.activePanelId !== null)
  const list = useSessions(s => s)
  const statuses = useSessionStatus(s => s)
  const currentRemote = remote.query === query
    ? remote
    : { query, status: 'loading' as const, items: [], hasMore: false }
  // The Session list republishes while replies run; each republish updates the
  // previous index so unchanged titles, labels, and ids keep their preparation.
  const [built, setBuilt] = useState(() => ({
    list, workspaces, archivedSessionIds, archivedFilter,
    index: sessionSearchIndex(list, workspaces, archivedSessionIds, archivedFilter),
  }))
  let index = built.index
  if (built.list !== list || built.workspaces !== workspaces
    || built.archivedSessionIds !== archivedSessionIds || built.archivedFilter !== archivedFilter) {
    index = sessionSearchIndex(list, workspaces, archivedSessionIds, archivedFilter, built.index)
    setBuilt({ list, workspaces, archivedSessionIds, archivedFilter, index })
  }
  const results = useMemo(
    () => deriveSearchResults(
      list,
      workspaces,
      query,
      archivedSessionIds,
      archivedFilter,
      statuses,
      currentRemote,
      resultLimit,
      index,
    ),
    [list, workspaces, query, archivedSessionIds, archivedFilter, statuses, currentRemote, resultLimit, index],
  )
  const pending = currentRemote.status === 'loading'
  const currentId = panelActive
    ? undefined
    : currentRowSessionId(list)

  return (
    <div className={clsx(css.treeBody, css.wide)}>
      <div className={css.list}>
        <div className={css.searchTree} role="tree" aria-label={t('search.results.aria')}>
          {results.items.map(result => (
            <SearchResultItem
              key={result.id}
              result={result}
              currentId={currentId}
              onOpen={open}
              onUnarchive={onUnarchive}
              useSessionAccess={useSessionAccess}
              t={t}
            />
          ))}
        </div>
        {pending && (
          /* Two skeleton rows on an empty list, one when local matches already
             show and only the content hits are outstanding. */
          <div role="status" aria-label={t('search.pending')}>
            {(results.items.length === 0 ? [0, 1] : [0]).map(i => (
              <div key={i} className={css.skeletonRow} aria-hidden="true">
                <span className={css.skeletonDot} />
                <span className={css.skeletonBars}>
                  <span className={css.skeletonBar} />
                  <span className={clsx(css.skeletonBar, css.skeletonBarWide)} />
                </span>
              </div>
            ))}
          </div>
        )}
        {!pending && results.items.length === 0 && (
          <div className={css.empty}>{t('search.noMatches')}</div>
        )}
        {results.hasMore && (
          <div className={css.searchStatus}>
            {t('search.hasMore', { n: resultLimit })}
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * Render the browsing region.
 * @param props - composed slot props (shell owner share + store + injected actions).
 * @returns the region element tree.
 */
export function WorkspaceBrowser({
  wide,
  usePanelInfo,
  expandSidebar,
  useSectionScroller,
  useSessions,
  useSessionStatus,
  useSessionAccess,
  useWorkspaceAccess,
  useWorkspaces,
  useStore,
  actions,
  startSession,
  open,
  requestSessionRename,
  notifyArchivedNotOpenable,
  renameWorkspace, useWorkspaceActionRequest, settleWorkspaceAction,
  deleteWorkspace,
  insertWorkspaceBefore,
  unarchiveSession,
  createWorkspace,
  searchSessions,
  searchResultLimit,
  useDirectoryFlow,
  useHostInfo,
  useShortcuts,
  useWorkspaceShortcuts,
  requestSearch,
  requestAddWorkspace,
  closeAddWorkspace,
  setDirectoryBusy,
  renderSlot, renderFactorySlot, useContextMenuOpener, useContextMenu,
  sourcesBridge,
  t,
  treeT,
}: WorkspaceBrowserProps) {
  const home = useHostInfo(info => info.home)
  const shortcuts = useShortcuts(rows => rows)
  const searchShortcut = shortcuts.find(row => row.id === 'session.search')
  const addShortcut = shortcuts.find(row => row.id === 'workspace.add')
  const shortcutState = useWorkspaceShortcuts(state => state)
  // Ordering remains live while the rail or search replaces the list body.
  const originalList = useSessions(state => state)
  const bots = useSyncExternalStore(botSessions.subscribe, botSessions.snapshot)
  const list = useMemo(() => bots.size ? { ...originalList, ids: originalList.ids.filter(id => !bots.has(id)) } : originalList, [bots, originalList])
  // Router-subagent tree: the registration layer renders the
  // `threadharbor.sessionTree.sources` hole and hands each registered source
  // entry (e.g. dsh-router) the `{ sourceId, publish }` face; `publish` writes
  // into the registration layer's merged snapshot store (`sourcesBridge`, the
  // same singleton the browser's publish writes into) and the rows arrive here
  // through `sourcesBridge.rows`. The browser reconciles the tree from that
  // snapshot (design §4.5–§4.7). With no producer registered the snapshot
  // stays null and the browser renders the flat official list unchanged.
  //
  // Data-source hole (design §4.5): render one occurrence per registered
  // entry so each entry mounts, receives the shared `{ sourceId, publish }`
  // face, and calls `publish(rows)` with the rows it fetched — writing into
  // this registration-layer singleton (`sourcesBridge`) the browser reads via
  // `sourceRows` above. With no producer registered the hole renders nothing
  // and the snapshot stays null: the flat official list, the degraded path.
  // The occurrence key is the entry id (not the rows): a list occurrence
  // renders once per registered entry, so keying by `sourceId` keeps the
  // entry stable across row changes and remounts only when the producer set
  // changes.
  // The data-source hole hands each registered producer this `publish` face;
  // it writes into the registration-layer singleton (`sourcesBridge`) the
  // browser reads via `sourcesBridge.rows` to reconcile the tree.
  const publishSourceRows = useCallback(
    (rows: import('../sources.ts').SessionTreeSourceRow[] | null) => { sourcesBridge.publish(rows) },
    [sourcesBridge],
  )
  const renderSessionTreeSources = useCallback(() => (
    <Fragment key="session-tree-sources">
      {renderSlot('threadharbor.sessionTree.sources', { sourceId: SESSION_TREE_SOURCE_ID, publish: publishSourceRows })}
    </Fragment>
  ), [renderSlot, publishSourceRows])
  const storedWorkspaces = useWorkspaces(state => state.items)
  // The resolved name, not `t`, is the memo dependency: the bound seat keeps
  // its identity across a language switch.
  const defaultWorkspaceName = t('workspace.defaultName')
  const workspaces = useMemo(
    () => storedWorkspaces.map(workspace => ({
      ...workspace,
      title: workspaceDisplayTitle(workspace.title, defaultWorkspaceName),
    })),
    [storedWorkspaces, defaultWorkspaceName],
  )
  const workspacePhase = useWorkspaces(state => state.phase)
  const workspaceStreamState = useWorkspaces(state => state.state)
  const archivedSessionIds = useWorkspaces(state => state.archivedSessionIds)
  const pinnedSessionIds = useWorkspaces(state => state.pinnedSessionIds)
  // Live occupancy of this surface's directory-flow hole (the same source the
  // flow reads): a composition without a picking affordance can add nothing.
  const directoryFlowAvailable = useDirectoryFlow(occupied => occupied)
  const groupBy = useStore(s => s.groupBy)
  const orderBy = useStore(s => s.orderBy)
  // Persisted view blobs written before the archived filter existed rehydrate
  // without the field; they read as the default hide-archived view.
  const archivedFilter = useStore(s => s.archivedFilter ?? 'default')
  const groupExpansion = useStore(s => s.groupExpansion)
  const sessionOrderByAccount = useStore(s => s.sessionOrderByAccount)
  // Archived sessions are not openable: the row stays visible under the
  // filter but a click explains instead of navigating.
  const guardedOpen = useCallback((sessionId: SessionId): void => {
    if (archivedSessionIds.includes(sessionId)) {
      notifyArchivedNotOpenable()
      return
    }
    open(sessionId)
  }, [archivedSessionIds, notifyArchivedNotOpenable, open])
  // One archived-filter write through the copy's store, mirrored to the official
  // view store (design §4.4 C5, both write entries). The registration layer
  // wraps `applyArchivedFilter` so this one write also lands on the official
  // key; no separate official write here, which would recurse.
  const writeArchivedFilter = useArchivedFilterWriter(actions)
  const leaveArchivedOnly = useCallback((): void => { writeArchivedFilter('default') }, [writeArchivedFilter])
  const workspaceReady = workspacePhase === 'ready' && workspaceStreamState !== 'loading'
  const currentRowId = currentRowSessionId(list)
  const currentBlank = currentRowId !== undefined && list.byId[currentRowId]?.blank === true ? currentRowId : undefined
  const ungroupedMemberIds = useMemo(() => {
    const accounted = new Set(workspaces.flatMap(workspace => workspace.sessionIds))
    return list.ids.filter(id => list.byId[id] !== undefined && !accounted.has(id))
  }, [list, workspaces])
  const orderState = useMemo(
    () => ({ pinnedSessionIds, archivedSessionIds }),
    [archivedSessionIds, pinnedSessionIds],
  )
  const rowState = useMemo<SessionRowState>(
    () => ({ ...orderState, archivedFilter }),
    [orderState, archivedFilter],
  )
  const flatMemberIds = useMemo(() => sessionMemberIds(list), [list])
  const orderedWorkspaces = useMemo(() => workspaces.map((workspace) => {
    const memberIds = workspace.sessionIds
    const baseOrder = orderBy === 'updated'
      ? orderByRecency(memberIds, list.byId)
      : reconcileManualOrder(memberIds, sessionOrderByAccount[workspace.workspaceId], list.byId, orderState)
    return {
      ...workspace,
      sessionIds: pinCurrentBlank(
        baseOrder,
        currentBlank !== undefined && memberIds.includes(currentBlank) ? currentBlank : undefined,
      ),
    }
  }), [currentBlank, list.byId, orderBy, orderState, sessionOrderByAccount, workspaces])
  const orderedUngroupedSessionIds = useMemo(() => {
    const baseOrder = orderBy === 'updated'
      ? orderByRecency(ungroupedMemberIds, list.byId)
      : reconcileManualOrder(ungroupedMemberIds, sessionOrderByAccount[UNGROUPED_KEY], list.byId, orderState)
    return pinCurrentBlank(
      baseOrder,
      currentBlank !== undefined && ungroupedMemberIds.includes(currentBlank) ? currentBlank : undefined,
    )
  }, [currentBlank, list.byId, orderBy, orderState, sessionOrderByAccount, ungroupedMemberIds])
  const orderedFlatSessionIds = useMemo(() => {
    const baseOrder = orderBy === 'updated'
      ? orderByRecency(flatMemberIds, list.byId)
      : reconcileManualOrder(flatMemberIds, sessionOrderByAccount[FLAT_SESSION_ORDER_KEY], list.byId, orderState)
    return pinCurrentBlank(
      baseOrder,
      currentBlank !== undefined && flatMemberIds.includes(currentBlank) ? currentBlank : undefined,
    )
  }, [currentBlank, flatMemberIds, list.byId, orderBy, orderState, sessionOrderByAccount])
  const activeSessionOrders = useMemo<Readonly<Record<string, readonly SessionId[]>>>(() => Object.fromEntries([
    ...orderedWorkspaces.map(workspace => [workspace.workspaceId, workspace.sessionIds] as const),
    [UNGROUPED_KEY, orderedUngroupedSessionIds] as const,
    [FLAT_SESSION_ORDER_KEY, orderedFlatSessionIds] as const,
  ]), [orderedFlatSessionIds, orderedUngroupedSessionIds, orderedWorkspaces])
  useEffect(() => {
    if (workspacePhase !== 'ready') return
    actions.retainAccountKeys([
      UNGROUPED_KEY,
      FLAT_SESSION_ORDER_KEY,
      ...workspaces.map(workspace => workspace.workspaceId),
    ])
  }, [actions.retainAccountKeys, workspacePhase, workspaces])
  useEffect(() => {
    if (list.phase !== 'ready' || workspaceReady || orderBy !== 'manual' || currentBlank === undefined) return
    // A first prompt can end blank pinning before the Workspace baseline arrives.
    // Preserve saved members until that baseline can establish departures.
    const changed: Record<string, readonly string[]> = {}
    for (const [key, ids] of Object.entries(activeSessionOrders)) {
      if (key !== FLAT_SESSION_ORDER_KEY && workspacePhase !== 'ready') continue
      const saved = sessionOrderByAccount[key] ?? []
      if (ids[0] !== currentBlank || saved[0] === currentBlank) continue
      changed[key] = [currentBlank, ...saved.filter(id => id !== currentBlank)]
    }
    if (Object.keys(changed).length > 0) actions.syncSessionOrders(changed)
  }, [
    actions.syncSessionOrders,
    activeSessionOrders,
    currentBlank,
    list.phase,
    orderBy,
    sessionOrderByAccount,
    workspacePhase,
    workspaceReady,
  ])
  useEffect(() => {
    if (list.phase !== 'ready' || !workspaceReady || orderBy !== 'manual' || currentBlank === undefined) return
    const moved = Object.entries(activeSessionOrders).some(([key, ids]) =>
      ids[0] === currentBlank && sessionOrderByAccount[key]?.[0] !== currentBlank)
    if (moved) actions.syncSessionOrders(activeSessionOrders)
  }, [
    actions.syncSessionOrders,
    activeSessionOrders,
    currentBlank,
    list.phase,
    orderBy,
    sessionOrderByAccount,
    workspaceReady,
  ])
  const saveSessionOrder = useCallback((accountKey: string, order: readonly string[]): void => {
    actions.setSessionOrder(accountKey, order, activeSessionOrders)
  }, [actions, activeSessionOrders])
  // The query outlives the tree and the input (both wide-only) so collapsing
  // does not silently drop an in-progress filter.
  const [query, setQuery] = useState('')
  const [searchExpanded, setSearchExpanded] = useState(false)
  const [searchSpacingMotionEnabled, setSearchSpacingMotionEnabled] = useState(false)
  const [searchOnExpand, setSearchOnExpand] = useState(false)
  const [lastSearchRequest, setLastSearchRequest] = useState(0)
  // Search state must commit before the effect expands the shell's external store.
  if (lastSearchRequest !== shortcutState.searchRequest) {
    setLastSearchRequest(shortcutState.searchRequest)
    if (shortcutState.searchRequest !== 0) {
      setSearchExpanded(true)
      setSearchSpacingMotionEnabled(wide)
      if (!wide) setSearchOnExpand(true)
    }
  }
  // Search gestures animate spacing; entering wide layout from the rail lands at its final geometry.
  if (!wide && searchSpacingMotionEnabled) setSearchSpacingMotionEnabled(false)
  const changeSearchExpanded = useCallback((expanded: boolean): void => {
    setSearchSpacingMotionEnabled(wide)
    setSearchExpanded(expanded)
  }, [wide])
  const [revealSessionId, setRevealSessionId] = useState<SessionId | undefined>(undefined)
  const normalizedQuery = sanitizeSearchQuery(query).trim()
  const [remoteSearch, setRemoteSearch] = useState<RemoteSearchState>({
    query: '',
    status: 'idle',
    items: [],
    hasMore: false,
  })
  const searchRoot = useRef<HTMLDivElement | null>(null)
  const searchInput = useRef<HTMLInputElement | null>(null)
  // The list area is this section's own vertical scroller; the sidebar hands wheel
  // scrolling over its viewport to it once the navigation has moved away.
  const { bindScrollerRef } = useSectionScroller()
  const focusSearch = useCallback(() => {
    searchInput.current?.focus({ preventScroll: true })
  }, [])
  // Section-header ＋ opens the picker menu (same popover in wide and rail
  // states; the menu anchors on this button).
  const wsPickerOpen = shortcutState.addRequested
  const wsPlusRef = useRef<HTMLButtonElement>(null)
  const workspaceActionRequest = useWorkspaceActionRequest(value => value)

  const openSearchResult = useCallback((sessionId: SessionId): void => {
    if (archivedSessionIds.includes(sessionId)) {
      notifyArchivedNotOpenable()
      return
    }
    setRevealSessionId(sessionId)
    setQuery('')
    changeSearchExpanded(false)
    open(sessionId)
  }, [archivedSessionIds, changeSearchExpanded, notifyArchivedNotOpenable, open])
  const acknowledgeSessionReveal = useCallback((sessionId: SessionId): void => {
    setRevealSessionId(current => current === sessionId ? undefined : current)
  }, [])
  useEffect(() => {
    if (normalizedQuery !== '') setRevealSessionId(undefined)
  }, [normalizedQuery])

  // Rail search = expand + land in the search box: the flag arms before the
  // expand request; once the shell flips wide the input mounts and takes focus.
  useEffect(() => {
    if (wide && searchOnExpand) {
      const timer = window.setTimeout(() => {
        focusSearch()
        setSearchOnExpand(false)
      }, EXPAND_SLIDE_MS)
      return () => { window.clearTimeout(timer) }
    }
  }, [wide, searchOnExpand, focusSearch])
  useEffect(() => {
    if (shortcutState.searchRequest === 0) return
    closeAddWorkspace()
    if (!wide || searchInput.current?.closest('[inert]')) {
      setSearchOnExpand(true)
      expandSidebar()
    } else focusSearch()
  }, [shortcutState.searchRequest, focusSearch])

  useEffect(() => {
    if (!wide || !searchExpanded || searchOnExpand) return
    focusSearch()
  }, [wide, searchExpanded, searchOnExpand, focusSearch])

  // Outside-click dismissal stays off while the rail gesture is in flight
  // (searchOnExpand): the rail click flips the shell wide and mounts this
  // listener during its own dispatch, then keeps bubbling to document with
  // the now-unmounted rail button as its target — outside searchRoot, so the
  // listener would dismiss the search that click just opened.
  useEffect(() => {
    if (!wide || !searchExpanded || searchOnExpand) return
    const onClick = (event: MouseEvent): void => {
      if (searchRoot.current?.contains(event.target as Node) === true) return
      searchInput.current?.blur()
      if (normalizedQuery !== '') return
      changeSearchExpanded(false)
    }
    document.addEventListener('click', onClick)
    return () => { document.removeEventListener('click', onClick) }
  }, [normalizedQuery, wide, searchExpanded, searchOnExpand])

  useEffect(() => {
    if (normalizedQuery === '') {
      setRemoteSearch({ query: '', status: 'idle', items: [], hasMore: false })
      return
    }
    const controller = new AbortController()
    setRemoteSearch({
      query: normalizedQuery,
      status: 'loading',
      items: [],
      hasMore: false,
    })
    const timer = window.setTimeout(() => {
      searchSessions(normalizedQuery, controller.signal).then((result) => {
        if (controller.signal.aborted) return
        setRemoteSearch({
          query: normalizedQuery,
          status: 'ready',
          items: result.items,
          hasMore: result.hasMore,
        })
      }).catch(() => {
        if (controller.signal.aborted) return
        setRemoteSearch({
          query: normalizedQuery,
          status: 'error',
          items: [],
          hasMore: false,
        })
      })
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [normalizedQuery, searchSessions])

  // The search results' restore button; the row actions own the rest of the
  // Session verbs as slot entries.
  const onSessionUnarchive = useCallback((sessionId: SessionNode['id']) => {
    unarchiveSession(sessionId).catch((reason: unknown) => {
      console.warn('session unarchive rejected:', reason)
    })
  }, [unarchiveSession])
  const pickOrder = useCallback((mode: SessionOrderBy): void => {
    actions.setOrderBy(mode, activeSessionOrders)
  }, [actions, activeSessionOrders])
  const renderDirectoryFlow = useCallback(
    (owner: DirectoryFlowOwnerProps) => renderSlot('sidebar.workspaces.directoryFlow', owner),
    [renderSlot],
  )

  const pickWorkspace = useCallback((workspaceId: WorkspaceId): void => {
    closeAddWorkspace()
    startSession(workspaceId, { clearPreviousDraft: false })
  }, [closeAddWorkspace, startSession])
  const closePicker = useCallback((): void => { closeAddWorkspace() }, [closeAddWorkspace])
  return (
    <div className={clsx(css.root, !wide && css.rail)}>
      <div className={clsx(css.sectionHeader, wide && searchSpacingMotionEnabled && css.searchSpacingMotion)} data-sidebar-workspace-header="">
        {wide && (
          <span className={clsx(css.sectionLabel, css.wide, searchExpanded && css.sectionLabelHidden)}>
            {groupBy === 'flat' ? t('section.sessions') : t('section.workspaces')}
          </span>
        )}
        {wide && (
          <div className={clsx(css.searchSlot, searchExpanded && css.searchSlotExpanded)}>
            <div
              ref={searchRoot}
              className={clsx(css.search, searchExpanded && css.searchExpanded)}
              onClick={() => {
                closeAddWorkspace()
                changeSearchExpanded(true)
                focusSearch()
              }}
            >
              <Tooltip label={t('search')} shortcutKeys={searchShortcut?.keys} side="bottom" delayMs={500} disabled={searchExpanded} portal>
                <button
                  type="button"
                  className={css.searchButton}
                  aria-label={t('search.sessions.aria')}
                  aria-keyshortcuts={searchShortcut?.aria}
                  aria-expanded={searchExpanded}
                  onClick={() => {
                    requestSearch()
                  }}
                >
                  <IconSearchOutlineRegular size={searchExpanded ? 11 : 14} />
                </button>
              </Tooltip>
              <input
                ref={searchInput}
                className={css.searchInput}
                type="text"
                placeholder={t('search.placeholder')}
                maxLength={SEARCH_QUERY_MAX_CODE_UNITS}
                value={query}
                tabIndex={searchExpanded ? 0 : -1}
                onChange={(e) => { setQuery(sanitizeSearchQuery(e.target.value)) }}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape') return
                  setQuery('')
                  changeSearchExpanded(false)
                }}
              />
              {searchExpanded && (
                <button
                  type="button"
                  className={css.clearButton}
                  aria-label={t('search.clear')}
                  onClick={(e) => {
                    e.stopPropagation()
                    setQuery('')
                    changeSearchExpanded(false)
                  }}
                >
                  <IconCloseFillRegular />
                </button>
              )}
            </div>
          </div>
        )}
        <div className={clsx(css.headerActions, wide && searchExpanded && css.headerActionsHidden)}>
          {wide && (
            <ViewOptionsMenu
              groupBy={groupBy}
              orderBy={orderBy}
              archivedFilter={archivedFilter}
              onGroupPick={actions.setGroupBy}
              onOrderPick={pickOrder}
              onArchivedFilterPick={writeArchivedFilter}
              t={t}
            />
          )}
          {/* Adding is the button's one action, so a composition with no
              picking affordance has nothing to offer here: the region hides the
              button rather than leaving a dead one in the header. */}
          {directoryFlowAvailable && (
            <Tooltip label={t('workspace.add')} shortcutKeys={addShortcut?.keys} side="bottom" delayMs={500} portal>
              <button
                ref={wsPlusRef}
                type="button"
                className={css.iconButton}
                aria-label={t('workspace.add')}
                aria-keyshortcuts={addShortcut?.aria}
                onClick={() => {
                  requestAddWorkspace()
                }}
              >
                <IconProjectAddOutlineRegular size={wide ? 16 : 18} />
              </button>
            </Tooltip>
          )}
        </div>
        {/* Add flow + its error dialog (same package — direct composition). */}
        <WorkspacePickFlow
          t={t}
          open={wsPickerOpen}
          anchorRef={wsPlusRef}
          useWorkspaces={useWorkspaces}
          createWorkspace={createWorkspace}
          useDirectoryFlow={useDirectoryFlow}
          renderDirectoryFlow={renderDirectoryFlow}
          addOnly
          onBusyChange={setDirectoryBusy}
          side="right"
          onPick={pickWorkspace}
          onClose={closePicker}
        />
      </div>

      {/* The collapsed rail keeps search as its own 36px control. */}
      {!wide && <div className={css.search}>
        <Tooltip label={t('search')} shortcutKeys={searchShortcut?.keys} portal>
          <button
            type="button"
            className={css.searchButton}
            aria-label={t('search.sessions.aria')}
            aria-keyshortcuts={searchShortcut?.aria}
            onClick={() => {
              requestSearch()
            }}
          >
            <IconSearchOutlineRegular size={18} />
          </button>
        </Tooltip>
      </div>}

      {/* Always-mounted seat keeps the region's flex slot while the list
          itself is wide-only. */}
      <div ref={wide ? bindScrollerRef : undefined} className={css.listArea} data-sidebar-list-area="">
        {/* Data source hole (invisible): renders each registered source entry
            component which receives the { sourceId, publish } inject face and
            bridges rows into the merged store. */}
        {renderSessionTreeSources()}
        {wide && (normalizedQuery !== ''
          ? (
            <SearchResults
              usePanelInfo={usePanelInfo}
              useSessionAccess={useSessionAccess}
              useSessions={useSessions}
              useSessionStatus={useSessionStatus}
              open={openSearchResult}
              onUnarchive={onSessionUnarchive}
              workspaces={workspaces}
              archivedSessionIds={archivedSessionIds}
              archivedFilter={archivedFilter}
              query={normalizedQuery}
              remote={remoteSearch}
              resultLimit={searchResultLimit}
              t={t}
            />
          )
          : groupBy === 'flat'
            ? (
              <FlatList
                useSessionAccess={useSessionAccess}
                usePanelInfo={usePanelInfo}
                list={list}
                sessionIds={orderedFlatSessionIds}
                rowState={rowState}
                onLeaveArchivedOnly={leaveArchivedOnly}
                workspaceReady={workspaceReady}
                animationResetKey={`${groupBy}/${orderBy}/${archivedFilter}`}
                useSessionStatus={useSessionStatus}
                open={guardedOpen}
                onSessionRenameRequest={requestSessionRename}
                renderSlot={renderSlot}
                renderFactorySlot={renderFactorySlot} useContextMenu={useContextMenu}
                useContextMenuOpener={useContextMenuOpener}
                setSessionOrder={saveSessionOrder}
                revealSessionId={revealSessionId}
                onSessionRevealed={acknowledgeSessionReveal}
                home={home}
                t={t}
                treeT={treeT}
                sourcesBridge={sourcesBridge}
              />
            )
            : (
              <SessionTree
                useSessionAccess={useSessionAccess}
                useWorkspaceAccess={useWorkspaceAccess}
                usePanelInfo={usePanelInfo}
                list={list}
                shortcuts={shortcuts}
                useSessionStatus={useSessionStatus}
                onSessionRenameRequest={requestSessionRename}
                renderSlot={renderSlot}
                renderFactorySlot={renderFactorySlot} useContextMenu={useContextMenu}
                useContextMenuOpener={useContextMenuOpener}
                workspaces={orderedWorkspaces}
                ungroupedSessionIds={orderedUngroupedSessionIds}
                workspaceReady={workspaceReady}
                nestWorkspaces={groupBy === 'workspace-tree'}
                animationResetKey={`${groupBy}/${orderBy}/${archivedFilter}`}
                groupExpansion={groupExpansion}
                setGroupExpanded={actions.setGroupExpanded}
                setSessionOrder={saveSessionOrder}
                rowState={rowState}
                onLeaveArchivedOnly={leaveArchivedOnly}
                startSession={startSession}
                open={guardedOpen}
                insertWorkspaceBefore={insertWorkspaceBefore}
                revealSessionId={revealSessionId}
                onSessionRevealed={acknowledgeSessionReveal}
                home={home}
                t={t}
                treeT={treeT}
                sourcesBridge={sourcesBridge}
              />
            ))}
      </div>

      {workspaceActionRequest !== null && <WorkspaceDialogs key={`${workspaceActionRequest.action}/${workspaceActionRequest.workspaceId}`}
        request={workspaceActionRequest} workspaces={workspaces} renameWorkspace={renameWorkspace} deleteWorkspace={deleteWorkspace}
        settleWorkspaceAction={settleWorkspaceAction} t={t} />}
    </div>
  )
}
