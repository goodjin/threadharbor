/**
 * One Router-subagent child session row nested under its parent session row
 * (design §4.7). Presentational only — data and callbacks arrive via props.
 *
 * Content (N4/N5): session title as the main title (when unavailable it
 * falls back to the role name, then the session id), the role name as a small
 * tag beside it, the work state label verbatim, and a running dot driven by
 * the session list's running state for the child (falling back to work state
 * "进行中" when the list cannot supply it — resolved by the caller). A click
 * anywhere on the row opens the child in the middle panel through the
 * browser's own `open` callback — the same path a top-level row uses.
 *
 * The row carries no drag wiring, no context menu, no hover card and no
 * row-end actions: a child session is a leaf display, not a reorderable
 * workspace member. Indentation comes from `--dsh-workspace-indent`, the same
 * CSS variable the workspace group rows use, so child rows line up beneath
 * their parent at every nesting depth. The row also draws its tree
 * connectors (§4.7 v6): the trunk line descending from the parent's arrow
 * column and the elbow reaching into this row's content start — a middle
 * sibling keeps the trunk running (├), the last one closes it (└), painted
 * behind the row fill so hover and selection tints stay unpolluted.
 */

import clsx from 'clsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { StateDotState } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { relativeTime } from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './Rows.module.css'
import type { RowTranslate } from './Rows.tsx'
import type { TreeTranslate } from './tree-locale.ts'

/** One child row's display facts, derived by the tree integration layer. */
export interface RouterChildRowData {
  childSessionId: string
  /** Role name from the data-source row; renders as a small tag. */
  roleName?: string
  /** Coarse work label ("待处理" / "进行中" / "已完成" …). */
  workLabel?: string
  running: boolean
  /** Directory title of the child session; falls back to the raw id. */
  title: string
  createdAt: number
  /**
   * Last activity time (ms): max(createdAt, updatedAt, latest activity seen in
   * the session list — status timestamp, running heartbeat, completion, or a
   * fresh push). Drives the inactive-hiding rule (design §4.6 v5): a child
   * inactive for longer than INACTIVE_AFTER_MS is hidden unless selected.
   */
  lastActivity?: number
}

/** One running/idle state the dot can show, aligned with the row's copy. */
type ChildDotState = StateDotState

/**
 * Enlarged status-dot size on child rows (design §4.7 v7): 16px for the
 * ongoing spinner, 11px for solid states — same as parent rows.
 */
const CHILD_STATUS_DOT_SIZE = 16

/**
 * Inactive hiding (design §4.6 v5): a Router child is "inactive" when it is
 * not running and its last activity is at least this far in the past. In
 * `active` mode only active children render; in `all` mode everything does.
 */
export const INACTIVE_AFTER_MS = 10 * 60 * 1000

/** True when the child counts as active right now (running, or active recently). */
export function isChildActive(
  child: Pick<RouterChildRowData, 'running' | 'lastActivity' | 'createdAt'>,
  now: number,
): boolean {
  if (child.running) return true
  const lastActivity = child.lastActivity ?? child.createdAt
  return now - lastActivity < INACTIVE_AFTER_MS
}

/** Resolve the dot state shown before the child title. */
function childDotState(child: RouterChildRowData): ChildDotState {
  if (child.running) return 'ongoing'
  return 'idle'
}

/** Resolve the enlarged dot size shown before the child title (design §4.7 v7). */
function childDotSize(): number {
  return CHILD_STATUS_DOT_SIZE
}

/** Localized compact relative time ("刚刚"/"5分钟" in zh, "now"/"5min" in en). */
function timeLabel(updatedAt: number, now: number, t: RowTranslate): string {
  const { unit, n } = relativeTime(updatedAt, now)
  return unit === 'now' ? t('time.now') : t(`time.${unit}`, { n })
}

export function RouterChildRow({
  child,
  currentId,
  now,
  onOpen,
  depth,
  t,
  hasChildren = false,
  expanded = false,
  onCycleExpand,
  isLast = true,
  hiddenInactiveCount,
  treeT,
}: {
  child: RouterChildRowData
  /** Currently selected session id; the row highlights when it matches. */
  currentId: string | undefined
  /** Epoch ms for relative-time formatting and the inactive rule. */
  now: number
  /** Open a session by id — the browser's own `open` callback. */
  onOpen: (id: string) => void
  /** Nesting depth below the tree root; drives the indent (root children 1). */
  depth: number
  /** The browser root's locale seat. */
  t: RowTranslate
  /** Fork-owned tree locale translate (keys under `threadharbor-tree`). */
  treeT: TreeTranslate
  /** Whether this child has Router children of its own (multi-level tree). */
  hasChildren?: boolean | undefined
  /** Whether this child's own children are currently shown. */
  expanded?: boolean | undefined
  /** Cycle this child's own mode; omitted for leaf rows. */
  onCycleExpand?: (() => void) | undefined
  /**
   * Whether this child is the last sibling at its level. Drives the elbow
   * connector's shape: a middle child keeps its trunk line running through
   * (`├`), the last one stops the trunk at the elbow (`└`) — the tree
   * connectors (§4.7 v6).
   */
  isLast?: boolean | undefined
  /**
   * In `active` mode: how many of this child's direct children are hidden as
   * inactive. Rendered as a "+N" affordance beside the expand marker (§4.6
   * v5); omitted in `all` mode.
   */
  hiddenInactiveCount?: number | undefined
}) {
  const selected = child.childSessionId === currentId
  const dotState = childDotState(child)
  const showDot = dotState !== 'idle'
  const dotSize = childDotSize()
  return (
    <div
      className={clsx(css.sessionRow, css.routerChildRow, selected && css.selected)}
      data-row-key={`router-child:${child.childSessionId}`}
      data-depth={depth}
      // The elbow shape: last sibling at its level closes the trunk (└);
      // middle siblings keep it running through (├) — the tree connectors.
      data-tree-last={isLast || undefined}
      data-active={isChildActive(child, now) || undefined}
      role="treeitem"
      aria-selected={selected}
      aria-expanded={hasChildren ? expanded : undefined}
      style={{
        '--dsh-router-child-depth': `${depth}`,
      } as React.CSSProperties}
      onClick={() => { onOpen(child.childSessionId) }}
    >
      <span className={css.slot}>
        {showDot && <StateDot state={dotState} size={dotSize} />}
        {hasChildren && (
          <button
            type="button"
            className={clsx(css.treeChevron, css.chevron, expanded && css.arrowOpen)}
            data-tree-open={expanded || undefined}
            data-tree-toggle
            data-child-toggle
            aria-expanded={expanded}
            onClick={(e) => { e.stopPropagation(); onCycleExpand?.() }}
          >
            <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M4 2l5 4-5 4z" fill="currentColor" /></svg>
          </button>
        )}
        {hiddenInactiveCount !== undefined && hiddenInactiveCount > 0 && (
          <span
            className={css.treeMore}
            data-tree-more={hiddenInactiveCount}
            data-tree-hidden-count={hiddenInactiveCount}
            aria-label={treeT('tree.moreHiddenAria', { n: hiddenInactiveCount })}
          >
            {treeT('tree.moreHidden', { n: hiddenInactiveCount })}
          </span>
        )}
      </span>
      <span className={css.title}>{child.title || child.roleName || child.childSessionId}</span>
      {child.roleName !== undefined && (
        <span className={css.routerChildRoleTag}>{child.roleName}</span>
      )}
      <span className={css.rowResting}>
        {child.workLabel !== undefined
          ? <span className={css.time}>{child.workLabel}</span>
          : <span className={css.time}>{timeLabel(child.createdAt, now, t)}</span>}
      </span>
    </div>
  )
}
