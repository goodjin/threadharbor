/**
 * One Router-subagent child session row nested under its parent session row
 * (design §4.7). Presentational only — data and callbacks arrive via props.
 *
 * Content (N4/N5): session title as the main title (when unavailable it
 * falls back to the role name, then the session id), the role name as a small
 * tag beside it, the work state label verbatim, and a running state driven by
 * the session list's running state for the child (falling back to work state
 * "进行中" when the list cannot supply it — resolved by the caller). A click
 * anywhere on the row opens the child in the middle panel through the
 * browser's own `open` callback — the same path a top-level row uses.
 *
 * The row carries no drag wiring, no context menu, no hover card and no
 * row-end actions: a child session is a leaf display, not a reorderable
 * workspace member. Indentation comes from `--dsh-router-indent-step` per
 * depth (2em), the same variable family the parent row's role icon and the
 * tree connectors use, so children line up beneath their parent at every
 * nesting depth. The row draws its tree connector (§4.7 v10): a 2px vertical
 * line from the parent's icon column down the row plus the elbow reaching
 * into this row's content start — a middle sibling keeps the trunk running
 * (├), the last one closes it (└, `data-tree-last`), painted behind the row
 * fill so hover and selection tints stay unpolluted.
 *
 * The leading cell is ONE role icon (§4.7 v9): mapped from the role name via
 * `resolveRoleIcon`; it is itself the expand button when the child owns
 * children of its own (three-state cycle, same store as the parent), a plain
 * decorative glyph otherwise. The icon distinguishes this child's own
 * activity from its descendants' activity, even when collapsed. The row is a
 * flex line [icon cell][box] (§4.7 v12): the icon sits outside the framed
 * box, which carries the thin frame, hover/selection fill, running wash, and
 * the title / role tag / work label.
 */

import clsx from 'clsx'
import { relativeTime } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { resolveRoleIcon } from './role-icons.ts'
import css from './Rows.module.css'
import type { RowTranslate } from './Rows.tsx'
import type { TreeTranslate } from './tree-locale.ts'

/** One child row's display facts, derived by the tree integration layer. */
export interface RouterChildRowData {
  childSessionId: string
  /** Role name from the data-source row; maps to the row's role icon. */
  roleName?: string
  /** Coarse work label ("待处理" / "进行中" / "已完成" …). */
  workLabel?: string
  running: boolean
  pendingLabel?: string | undefined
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
  descendantRunning = false,
  treeChildren = 0,
  treeDoneChildren,
  treeState,
  onCycleExpand,
  isLast = true,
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
  /** Activity below this child, excluding the child itself. */
  descendantRunning?: boolean
  /**
   * Recursive subtree progress (§4.7 v21): how many descendants this child has
   * (children, grandchildren, …) and how many of them have stopped running —
   * the badge reads "(done/total)". Zero → no badge.
   */
  treeChildren?: number | undefined
  treeDoneChildren?: number | undefined
  /** This child's own expansion mode; drives whether the badge is a button. */
  treeState?: 'collapsed' | 'active' | 'all' | undefined
  /** Cycle this child's own mode; omitted for leaf rows. */
  onCycleExpand?: (() => void) | undefined
  /**
   * Whether this child is the last sibling at its level. Drives the elbow
   * connector's shape: a middle child keeps its trunk line running through
   * (`├`), the last one stops the trunk at the elbow (`└`) — the tree
   * connectors (§4.7 v10).
   */
  isLast?: boolean | undefined
}) {
  const selected = child.childSessionId === currentId
  const roleIcon = resolveRoleIcon(child.roleName)
  const running = child.running
  const iconProps = {
    className: clsx(
      css.roleIcon, css.chevron,
      running && css.iconRunning,
      descendantRunning && css.iconDescendantRunning,
    ),
    'data-role-icon': roleIcon.id,
    'data-icon-running': running || undefined,
    'data-icon-descendant-running': descendantRunning || undefined,
  }
  return (
    <div
      className={clsx(css.sessionRow, css.routerChildRow, selected && css.selected)}
      data-row-key={`router-child:${child.childSessionId}`}
      data-depth={depth}
      // The elbow shape: last sibling at its level closes the trunk (└);
      // middle siblings keep it running through (├) — the tree connectors.
      data-tree-last={isLast || undefined}
      data-active={isChildActive(child, now) || undefined}
      // Running child lays a faint state-colour wash over the row itself
      // (design §4.7 v11) so an active session reads as active at a glance.
      data-pending={child.pendingLabel !== undefined || undefined}
      data-row-running={running || undefined}
      role="treeitem"
      aria-selected={selected}
      aria-expanded={hasChildren ? expanded : undefined}
      style={{
        '--dsh-router-child-depth': `${depth}`,
      } as React.CSSProperties}
      onClick={() => { onOpen(child.childSessionId) }}
    >
      <span className={css.roleIconCell}>
        {hasChildren
          ? (
            <button
              type="button"
              {...iconProps}
              data-tree-open={expanded || undefined}
              data-tree-toggle
              aria-expanded={expanded}
              title={child.roleName}
              onClick={(e) => { e.stopPropagation(); onCycleExpand?.() }}
            >
              {roleIcon.element()}
            </button>
          )
          : (
            <span {...iconProps} title={child.roleName}>
              {roleIcon.element()}
            </span>
          )}
      </span>
      {/* v19: the child row reads like any other session row — the session
          title as the main title (role name moved to the icon's hover text,
          `title` on the role icon above), and just the relative time at the
          right: no role tag and no work-label text after the title.
          v21: a child that owns descendants carries the same "(done/total)"
          badge as a top-level row — the numbers count the whole subtree
          (children, grandchildren, …). In the collapsed mode the badge is a
          shortcut that cycles this child open; expanded modes read plain. */}
      <div className={clsx(css.rowBox, selected && css.selected)}>
        <span className={css.title}>{child.title || t('session.untitled')}</span>
        <span className={css.rowMeta}>
          {child.pendingLabel ? <span className={css.pendingBadge}>{child.pendingLabel}</span> : (
            <span className={css.rowResting}>
              <span className={css.time}>{timeLabel(child.lastActivity ?? child.createdAt, now, t)}</span>
            </span>
          )}
          {treeChildren > 0 && (treeState === 'collapsed' ? (
            <button
              type="button"
              className={css.childBadge}
              data-child-count={treeChildren}
              data-child-done={treeDoneChildren}
              aria-label={treeT('tree.progressAria', { done: treeDoneChildren, total: treeChildren })}
              onClick={(e) => { e.stopPropagation(); onCycleExpand?.() }}
            >
              {treeT('tree.progress', { done: treeDoneChildren, total: treeChildren })}
            </button>
          ) : (
            <span
              className={css.childBadge}
              data-child-count={treeChildren}
              data-child-done={treeDoneChildren}
            >
              {treeT('tree.progress', { done: treeDoneChildren, total: treeChildren })}
            </span>
          ))}
        </span>
      </div>
    </div>
  )
}
