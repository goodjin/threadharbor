/**
 * Merge the Router data-source rows into a parent → children index that the
 * SessionTree renders below matching session rows (design §4.5).
 *
 * With no producer registered (the dsh-router plugin is absent, or the fork
 * is off), the merged index is empty and the browser falls back to the flat
 * official behaviour — the degraded, no-error path.
 */

import { useMemo } from 'react'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import { buildRouterChildTree, type DirectoryChild, type RouterChildTree } from './router-children.ts'
import type { SessionTreeSourceRow } from '../sources.ts'

/** One merged child row the tree derivation consumes. */
export interface MergedRouterChildRow {
  childSessionId: string
  parentSessionId: string
  roleName?: string
  workLabel?: string
  running: boolean
  /** Creation time (ms) used for the late-arriving baseline; 0 when unknown. */
  createdAt: number
  /** Last update time (ms); merge tiebreaker across pushes. */
  updatedAt?: number
}

/** The derived child index the SessionTree reads (tree shape from the derivation). */
export type RouterChildIndex = RouterChildTree

/** Empty index — the default when no source has pushed. */
const EMPTY_INDEX: RouterChildIndex = {
  childrenByParent: new Map(),
  parentOf: new Map(),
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
): RouterChildIndex {
  return useMemo(() => {
    if (sourceRows === null || sourceRows.length === 0) return EMPTY_INDEX
    const index = new Map<string, MergedRouterChildRow>()
    for (const row of sourceRows) {
      const summary = (sessions.byId as Record<string, {
        id: string
        parentId?: string
        running?: boolean
        title?: string
        displayTitle?: string
        updatedAt: number
      }>)[row.childSessionId]
      const directoryFallback = summary
        ? {
          parentSessionId: summary.parentId ?? row.childSessionId,
          running: summary.running === true,
          createdAt: summary.updatedAt,
        }
        : undefined
      const existing = index.get(row.childSessionId)
      // A stale push never clobbers a fresher row already merged.
      if (existing !== undefined && (row.updatedAt ?? 0) <= (existing.updatedAt ?? 0)) continue
      const merged: MergedRouterChildRow = {
        childSessionId: row.childSessionId,
        parentSessionId: row.parentSessionId ?? directoryFallback?.parentSessionId ?? row.childSessionId,
        running: row.running ?? directoryFallback?.running ?? false,
        createdAt: row.createdAt ?? directoryFallback?.createdAt ?? 0,
      }
      if (row.roleName !== undefined) merged.roleName = row.roleName
      if (row.workLabel !== undefined) merged.workLabel = row.workLabel
      if (row.updatedAt !== undefined) merged.updatedAt = row.updatedAt
      index.set(row.childSessionId, merged)
    }
    const childrenOf = (childSessionId: string): readonly DirectoryChild[] => {
      const summary = (sessions.byId as Record<string, {
        id: string
        parentId?: string
        running?: boolean
        title?: string
        displayTitle?: string
        updatedAt: number
      }>)[childSessionId]
      if (summary === undefined) return []
      return [{
        sessionId: summary.id,
        parentId: summary.parentId ?? '',
        title: summary.displayTitle ?? summary.title ?? '',
        running: summary.running === true,
        createdAt: summary.updatedAt,
      }]
    }
    return buildRouterChildTree([...index.values()], childrenOf)
  }, [sessions, sourceRows])
}
