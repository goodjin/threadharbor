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
 * their parent at every nesting depth.
 */

import clsx from 'clsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { StateDotState } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { relativeTime } from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './Rows.module.css'
import type { RowTranslate } from './Rows.tsx'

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
}

/** One running/idle state the dot can show, aligned with the row's copy. */
type ChildDotState = StateDotState

/** Resolve the dot state shown before the child title. */
function childDotState(child: RouterChildRowData): ChildDotState {
  if (child.running) return 'ongoing'
  return 'idle'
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
  onToggleExpand,
}: {
  child: RouterChildRowData
  /** Currently selected session id; the row highlights when it matches. */
  currentId: string | undefined
  /** Epoch ms for relative-time formatting. */
  now: number
  /** Open a session by id — the browser's own `open` callback. */
  onOpen: (id: string) => void
  /** Nesting depth below the tree root; drives the indent (root children 1). */
  depth: number
  /** The browser root's locale seat. */
  t: RowTranslate
  /** Whether this child has Router children of its own (multi-level tree). */
  hasChildren?: boolean | undefined
  /** Whether this child's own children are currently shown. */
  expanded?: boolean | undefined
  /** Toggle this child's children; omitted for leaf rows. */
  onToggleExpand?: (() => void) | undefined
}) {
  const selected = child.childSessionId === currentId
  const dotState = childDotState(child)
  const showDot = dotState !== 'idle'
  return (
    <div
      className={clsx(css.sessionRow, selected && css.selected)}
      data-row-key={`router-child:${child.childSessionId}`}
      data-depth={depth}
      role="treeitem"
      aria-selected={selected}
      aria-expanded={hasChildren ? expanded : undefined}
      style={{ '--dsh-workspace-indent': `${depth * 12}px` } as React.CSSProperties}
      onClick={() => { onOpen(child.childSessionId) }}
    >
      <span className={css.slot}>
        {showDot && <StateDot state={dotState} />}
        {hasChildren && (
          <button
            type="button"
            className={clsx(css.treeChevron, css.chevron, expanded && css.arrowOpen)}
            data-tree-open={expanded || undefined}
            data-tree-toggle
            data-child-toggle
            aria-expanded={expanded}
            onClick={(e) => { e.stopPropagation(); onToggleExpand?.() }}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M4 2l5 4-5 4z" fill="currentColor" /></svg>
          </button>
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
