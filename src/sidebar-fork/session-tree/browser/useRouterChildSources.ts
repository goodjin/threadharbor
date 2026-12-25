/**
 * Merge the Router data-source rows into a parent → children index that the
 * SessionTree renders below matching session rows (design §4.5).
 *
 * With no producer registered (the dsh-router plugin is absent, or the fork
 * is off), the merged index is empty and the browser falls back to the flat
 * official behaviour — the degraded, no-error path.
 *
 * Display facts (N4/N5):
 * - the running dot follows the session list's own running state for the
 *   child session; when the list cannot supply it, the record's work label
 *   decides — "进行中" shows as running, anything else as idle;
 * - the work label is passed through verbatim;
 * - a row without a resolvable parent is not drawn (never falls back to a
 *   self-loop parent).
 */

import { useMemo } from 'react'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import { buildRouterChildTree, type DirectoryChild, type RouterChildTree } from './router-children.ts'
import type { SessionTreeSourceRow } from '../sources.ts'

/** One merged child row the tree derivation consumes. */
export interface MergedRouterChildRow {
  childSessionId: string
  /** Parent session id; absent when neither the row nor the directory knows it. */
  parentSessionId?: string
  roleName?: string
  workLabel?: string
  running: boolean
  /** Creation time (ms) from the row; 0 when unknown. */
  createdAt: number
  /** Last update time (ms); merge tiebreaker across pushes. */
  updatedAt?: number
  /**
   * Last activity time (ms) for the inactive rule (§4.6 v5): the newest of the
   * row's own times and the directory summary's `updatedAt`. Feeds the tree
   * derivation as the node's `lastActivity`.
   */
  lastActivity?: number
}

/** The derived child index the SessionTree reads (tree shape from the derivation). */
export type RouterChildIndex = RouterChildTree

/** Empty index — the default when no source has pushed. */
const EMPTY_INDEX: RouterChildIndex = {
  childrenByParent: new Map(),
  parentOf: new Map(),
}

/** The summary fields this merge reads from the session list. */
interface ChildSummary {
  id: string
  parentId?: string
  running?: boolean
  title?: string
  displayTitle?: string
  updatedAt: number
}

/** Live session-status lookup (the unified status map the official rows read). */
export interface ChildStatusLookup {
  get(id: string): { readonly running?: boolean | undefined } | undefined
}

/**
 * Running state for one child row (N4/N5 + N6): the live session-status map
 * wins (same source the official rows read, `tree.ts` `status?.running ??
 * summary.running`); when absent, the session list's own running flag; then
 * the row's own flag; then the record's work label — "进行中" counts as running.
 */
export function childRowRunning(
  status: { readonly running?: boolean | undefined } | undefined,
  summary: ChildSummary | undefined,
  row: Pick<SessionTreeSourceRow, 'running' | 'workLabel'>,
): boolean {
  if (status !== undefined && typeof status.running === 'boolean') return status.running
  if (summary !== undefined && typeof summary.running === 'boolean') return summary.running
  if (row.running !== undefined) return row.running
  return row.workLabel === '进行中'
}

/**
 * Derive a parent → children index from the merged rows and the session list
 * the browser already holds. Rows merge by `childSessionId` (newer
 * `updatedAt` wins); the directory supplies a fallback parent, title,
 * running state and creation time for rows that omit them. Only rows whose
 * parent resolves — from the row or the directory — enter the tree, so
 * non-Router subagent sessions never do.
 *
 * @param sessions - the SessionListState the browser already holds.
 * @param sourceRows - the merged rows from the data-source store, or null.
 * @returns the derived child index, or the empty index when no rows are present.
 */
export function useRouterChildIndex(
  sessions: SessionListState,
  sourceRows: readonly SessionTreeSourceRow[] | null,
  statuses?: ChildStatusLookup,
): RouterChildIndex {
  return useMemo(() => {
    if (sourceRows === null || sourceRows.length === 0) return EMPTY_INDEX
    const byId = sessions.byId as Record<string, ChildSummary | undefined>
    const liveStatus = (id: string): { readonly running?: boolean | undefined } | undefined => statuses?.get(id)
    const index = new Map<string, MergedRouterChildRow>()
    for (const row of sourceRows) {
      const summary = byId[row.childSessionId]
      const existing = index.get(row.childSessionId)
      // A stale push never clobbers a fresher row already merged.
      if (existing !== undefined && (row.updatedAt ?? 0) <= (existing.updatedAt ?? 0)) continue
      const directoryParent = summary?.parentId
      const parentSessionId = row.parentSessionId
        ?? (directoryParent !== undefined && directoryParent !== '' ? directoryParent : undefined)
      const merged: MergedRouterChildRow = {
        childSessionId: row.childSessionId,
        running: childRowRunning(liveStatus(row.childSessionId), summary, row),
        createdAt: row.createdAt ?? summary?.updatedAt ?? 0,
      }
      // Last activity (§4.6 v5): the newest of the row's own times and the
      // directory summary's updatedAt — the "最近一次活动" the hiding rule reads.
      const lastActivity = Math.max(
        row.createdAt ?? 0,
        row.updatedAt ?? 0,
        summary?.updatedAt ?? 0,
      )
      if (lastActivity > merged.createdAt) merged.lastActivity = lastActivity
      if (parentSessionId !== undefined) merged.parentSessionId = parentSessionId
      if (row.roleName !== undefined) merged.roleName = row.roleName
      if (row.workLabel !== undefined) merged.workLabel = row.workLabel
      if (row.updatedAt !== undefined) merged.updatedAt = row.updatedAt
      index.set(row.childSessionId, merged)
    }
    const childrenOf = (childSessionId: string): readonly DirectoryChild[] => {
      const summary = byId[childSessionId]
      if (summary === undefined) return []
      const parentId = summary.parentId
      // No parent link in the directory: not a Router child (never self-loop).
      if (parentId === undefined || parentId === '') return []
      return [{
        sessionId: summary.id,
        parentId,
        title: summary.displayTitle ?? summary.title ?? '',
        running: summary.running === true,
        createdAt: summary.updatedAt,
        updatedAt: summary.updatedAt,
      }]
    }
    return buildRouterChildTree([...index.values()], childrenOf)
  }, [sessions, sourceRows, statuses])
}
