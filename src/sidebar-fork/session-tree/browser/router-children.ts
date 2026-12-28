/**
 * Tree derivation from the merged Router data-source rows (design §4.5).
 *
 * Pure functions: the caller passes the current merged index (`sources.ts`)
 * plus a `childrenOf` directory lookup; nothing here reads stores or slots.
 *
 * - A row's parent comes from its own `parentSessionId` when present (the
 *   dispatch step knows it); rows without it fall back to the session
 *   directory (`childrenOf`). A row whose parent resolves to neither is not
 *   drawn — it is not a Router child.
 * - Only ids in the router index enter the tree; non-Router subagent
 *   sessions never do, even when they appear in the directory.
 * - Siblings sort by `createdAt` ascending, then id. Cycles are cut with a
 *   visited set; depth beyond `maxDepth` (8 — Router's real cap is 2) is not
 *   expanded.
 * - A child claimed by two parents lands under the first parent in
 *   deterministic sibling order.
 */

/** One child row placed under a parent in the derived tree. */
export interface RouterChildNode {
  readonly childSessionId: string
  readonly roleName?: string
  /** Coarse work label ("待处理" / "进行中" / "已完成" …). */
  workLabel?: string
  running: boolean
  readonly createdAt: number
  /**
   * Last activity time (ms) for the inactive-hiding rule (§4.6 v5): the newest
   * of the row's own times and the directory summary's `updatedAt`. Falls back
   * to `createdAt` when neither is known.
   */
  readonly lastActivity?: number
  /** Depth below the tree root; root children are 1. */
  readonly depth: number
}

/** The derived subtree plus the child → parent map for expansion checks. */
export interface RouterChildTree {
  readonly childrenByParent: ReadonlyMap<string, readonly RouterChildNode[]>
  readonly parentOf: ReadonlyMap<string, string>
}

/**
 * Display order within a sibling group (§4.7 v13, §4.7 v25): the running
 * children come first, the rest follow; inside both groups the most recently
 * active child comes first (its `lastActivity`, falling back to `createdAt`),
 * ties break by `createdAt` ascending and then by child id.
 *
 * The caller supplies the running predicate so the live status table wins
 * over the data-source row (the same reading the row's running dot uses).
 * "Active within the last 10 minutes" is a visibility rule (§4.6 v5), not a
 * sorting rule — it does not push an idle child above a running one.
 *
 * Display only: `buildRouterChildTree`'s own order is unchanged.
 * @param nodes - sibling children in the derivation's order.
 * @param isRunning - whether the child is running right now.
 * @returns the children in display order (the input array is not mutated).
 */
export function sortChildNodesByActivity(
  nodes: readonly RouterChildNode[],
  isRunning: (node: RouterChildNode) => boolean,
): RouterChildNode[] {
  if (nodes.length < 2) return [...nodes]
  return [...nodes].sort((a, b) => {
    const aRunning = isRunning(a)
    const bRunning = isRunning(b)
    if (aRunning !== bRunning) return aRunning ? -1 : 1
    const aActivity = a.lastActivity ?? a.createdAt
    const bActivity = b.lastActivity ?? b.createdAt
    if (aActivity !== bActivity) return bActivity - aActivity
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt
    return a.childSessionId < b.childSessionId ? -1 : a.childSessionId > b.childSessionId ? 1 : 0
  })
}

export interface RouterIndexRow {
  readonly childSessionId: string
  readonly parentSessionId?: string
  readonly roleName?: string
  readonly workLabel?: string
  readonly running: boolean
  readonly createdAt: number
  readonly updatedAt?: number
}

/** Directory entry for the fallback parent lookup. */
export interface DirectoryChild {
  readonly sessionId: string
  readonly parentId: string
  readonly title: string
  readonly running: boolean
  readonly createdAt: number
  /** Directory summary's last activity time; feeds the inactive rule. */
  readonly updatedAt?: number
}

/**
 * Build the child → parent link map and the per-parent child lists.
 * @param index - rows the data sources merged (one per child session).
 * @param childrenOf - session-directory lookup for rows without `parentSessionId`.
 * @param maxDepth - expansion cap (8 by default; Router's real cap is 2).
 * @returns the derived tree: children grouped by parent id plus `parentOf`.
 */
export function buildRouterChildTree(
  rows: readonly RouterIndexRow[],
  childrenOf: (sessionId: string) => readonly DirectoryChild[],
  maxDepth = 8,
): RouterChildTree {
  // One row per child session (the merge layer dedupes); last write wins so
  // a later push with newer data replaces an earlier one deterministically.
  const index = new Map<string, RouterIndexRow>()
  for (const row of rows) index.set(row.childSessionId, row)
  const claimed = new Set<string>()
  // Deterministic row order: parent id, then createdAt, then child id.
  const sorted = [...index.values()].sort((a, b) => {
    const pa = a.parentSessionId ?? ''
    const pb = b.parentSessionId ?? ''
    if (pa !== pb) return pa < pb ? -1 : 1
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt
    return a.childSessionId < b.childSessionId ? -1 : 1
  })
  // Provisional links first, so depth (and cycle/cap cuts) can see the chains.
  const provisional = new Map<string, string>()
  for (const row of sorted) {
    if (claimed.has(row.childSessionId)) continue
    const parentId = resolveParent(row, childrenOf)
    if (parentId === undefined) continue
    provisional.set(row.childSessionId, parentId)
    claimed.add(row.childSessionId)
  }
  // Only nodes whose chain terminates (no cycle, within maxDepth) enter the
  // tree — a cyclic or over-deep node is dropped entirely, so `parentOf` the
  // expansion state machine walks can never loop.
  const parentOf = new Map<string, string>()
  for (const childId of provisional.keys()) {
    if (depthOf(childId, provisional, maxDepth) !== undefined) {
      parentOf.set(childId, provisional.get(childId) as string)
    }
  }
  const childrenByParent = new Map<string, RouterChildNode[]>()
  for (const [childId, parentId] of parentOf) {
    const row = index.get(childId)
    if (row === undefined) continue
    const depth = depthOf(childId, parentOf, maxDepth)
    if (depth === undefined) continue
    // Last activity (§4.6 v5): the newest of the row's own times and the
    // directory summary's updatedAt. Falls back to createdAt when unknown.
    const directoryEntry = childrenOf(row.childSessionId).find(entry => entry.sessionId === row.childSessionId)
    const lastActivity = Math.max(
      row.createdAt,
      row.updatedAt ?? 0,
      directoryEntry?.createdAt ?? 0,
      directoryEntry?.updatedAt ?? 0,
    )
    const list = childrenByParent.get(parentId) ?? []
    list.push({
      childSessionId: row.childSessionId,
      running: row.running,
      createdAt: row.createdAt,
      ...(lastActivity > row.createdAt ? { lastActivity } : {}),
      depth,
      ...(row.roleName !== undefined ? { roleName: row.roleName } : {}),
      ...(row.workLabel !== undefined ? { workLabel: row.workLabel } : {}),
    })
    childrenByParent.set(parentId, list)
  }
  for (const list of childrenByParent.values()) {
    list.sort((a, b) => {
      if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt
      return a.childSessionId < b.childSessionId ? -1 : 1
    })
  }
  return { childrenByParent, parentOf }
}

/** The row's own parent id, or the directory's parent for the child id. */
function resolveParent(
  row: RouterIndexRow,
  childrenOf: (sessionId: string) => readonly DirectoryChild[],
): string | undefined {
  if (row.parentSessionId !== undefined) return row.parentSessionId
  return childrenOf(row.childSessionId).find(entry => entry.sessionId === row.childSessionId)?.parentId
}

/**
 * Depth below the tree root = number of ancestors. A root child has one
 * ancestor (its root parent) and is depth 1; its children are depth 2. Undefined
 * when the chain cycles or the child sits deeper than `maxDepth`.
 */
function depthOf(
  childId: string,
  parentOf: ReadonlyMap<string, string>,
  maxDepth: number,
): number | undefined {
  const seen = new Set<string>()
  let depth = 0
  let current = childId
  while (true) {
    if (seen.has(current)) return undefined
    seen.add(current)
    const parent = parentOf.get(current)
    if (parent === undefined) return depth === 0 ? undefined : depth
    depth += 1
    if (depth > maxDepth) return undefined
    current = parent
  }
}
