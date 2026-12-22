/**
 * Tree expansion state machine (design §4.6, membership-change baseline).
 *
 * In-memory only, never persisted. The store answers one question — is this
 * parent session's child block expanded — and applies the reconcile rules:
 *
 * - R0 baseline: the first time a parent goes from no children to having any,
 *   the children present then become the parent's baseline member set — no
 *   auto-expand, including for the currently selected session. This is what
 *   separates "data arrived late" (first push after mount) from "a new child
 *   really arrived". The baseline is the member set itself, NOT a timestamp:
 *   dsh-router's `createdAt` is the assignment record's time (rewritten when
 *   the record is edited), so comparing `createdAt` against a baseline instant
 *   misfires; only a member appearing that was not in the baseline set counts
 *   as new.
 * - R1: a *new member* under the *selected* session expands it (even after a
 *   manual collapse — the marker is cleared). Children of non-selected parents
 *   never expand and never clear markers.
 * - Parent goes empty (including a parent absent from the next map): only
 *   `knownChildren` and `expanded` for that parent are cleared;
 *   `manualCollapse` survives (re-push keeps the user's collapse).
 * - R2: when the selected session *changes* and it is a tree child, collect
 *   its ancestor chain. Only when at least one ancestor is collapsed and NO
 *   collapsed ancestor is manually collapsed, open every collapsed ancestor.
 *   If any collapsed ancestor is manually collapsed, nothing moves. R2 runs
 *   only when the selection changed (never re-opens ancestors on unrelated
 *   reconciles).
 * - R3: manual toggle. Collapse records the parent id; expand clears it.
 */

/** One child entry the state machine compares (identity only). */
export interface ChildEntry {
  readonly id: string
}

/** What `reconcile` sees on each call. */
export interface ExpansionReconcileInput {
  /** Currently selected session, if any. */
  readonly selectedSessionId: string | undefined
  /** Latest children per parent id (empty array for a parent that lost all). */
  readonly childrenByParent: ReadonlyMap<string, readonly ChildEntry[]>
  /** Child → parent links from the tree derivation. */
  readonly parentOf: ReadonlyMap<string, string>
}

/**
 * Create the expansion store.
 * @returns query + reconcile + toggle + subscribe.
 */
export function createTreeExpansionStore() {
  const expanded = new Set<string>()
  const manualCollapse = new Set<string>()
  // Each parent's baseline member set: the children seen when the parent first
  // had any. A member absent from this set is a new child (R1).
  const knownChildren = new Map<string, Set<string>>()
  let lastSelected: string | undefined
  const listeners = new Set<() => void>()
  const notify = (): void => {
    for (const listener of [...listeners]) listener()
  }

  const isExpanded = (id: string): boolean => expanded.has(id)
  const toggle = (id: string): void => {
    if (expanded.has(id)) {
      expanded.delete(id)
      manualCollapse.add(id)
    } else {
      expanded.add(id)
      manualCollapse.delete(id)
    }
    notify()
  }

  const reconcile = (input: ExpansionReconcileInput): void => {
    const { selectedSessionId, childrenByParent, parentOf } = input
    let changed = false
    for (const [parentId, children] of childrenByParent) {
      if (children.length === 0) continue
      const known = knownChildren.get(parentId)
      const current = new Set(children.map(child => child.id))
      if (known === undefined) {
        // R0: first sight of this parent's children — record the member set as
        // the baseline and do not expand, even when it is the selected session.
        knownChildren.set(parentId, current)
        continue
      }
      const fresh = children.filter(child => !known.has(child.id))
      knownChildren.set(parentId, current)
      if (fresh.length === 0) continue
      changed = true
      // R1: only the selected session's new members auto-expand (and clear a
      // previous manual collapse). Other parents: no expand, no marker touch.
      if (parentId === selectedSessionId && !expanded.has(parentId)) {
        expanded.add(parentId)
        manualCollapse.delete(parentId)
      }
    }
    // Parents that vanished from the map or lost every child: drop the
    // baseline and expansion, keep `manualCollapse` so a data retract +
    // re-push does not lose the user's collapse.
    for (const parentId of [...knownChildren.keys()]) {
      const children = childrenByParent.get(parentId)
      if (children !== undefined && children.length > 0) continue
      knownChildren.delete(parentId)
      if (expanded.delete(parentId)) changed = true
    }
    // R2: only when the selection changes, open the newly selected tree
    // child's ancestor chain. If any collapsed ancestor is manually collapsed,
    // leave the whole chain alone.
    if (selectedSessionId !== lastSelected) {
      lastSelected = selectedSessionId
      if (selectedSessionId !== undefined) {
        const collapsed: string[] = []
        const seen = new Set<string>()
        let cursor = parentOf.get(selectedSessionId)
        while (cursor !== undefined && !seen.has(cursor)) {
          seen.add(cursor)
          if (!expanded.has(cursor)) collapsed.push(cursor)
          cursor = parentOf.get(cursor)
        }
        if (collapsed.length > 0 && !collapsed.some(id => manualCollapse.has(id))) {
          for (const id of collapsed) expanded.add(id)
          changed = true
        }
      }
    }
    if (changed) notify()
  }

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }

  return { isExpanded, toggle, reconcile, subscribe }
}
