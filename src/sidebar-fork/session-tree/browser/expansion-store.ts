/**
 * Tree expansion state machine (design §4.6, v3 baseline rule).
 *
 * In-memory only, never persisted. The store answers one question — is this
 * parent session's child block expanded — and applies the four reconcile rules:
 *
 * - R0 baseline: the first time a parent goes from no children to having any,
 *   `baselineAt` is recorded and the children present then are the baseline —
 *   no auto-expand, including for the currently selected session. This is what
 *   separates "data arrived late" (first push after mount) from "a new child
 *   really arrived".
 * - R1: children of the *selected* session created after its `baselineAt`
 *   expand it (even after a manual collapse — the marker is cleared).
 *   Children of non-selected parents never expand and never clear markers.
 * - Parent goes empty: only `knownChildren`, `expanded` and `baselineAt` for
 *   that parent are cleared; `manualCollapse` survives (re-push keeps the
 *   user's collapse).
 * - R2: when the selected session changes and it is a tree child, expand its
 *   ancestor chain — but only ancestors that are not manually collapsed.
 * - R3: manual toggle. Collapse records the parent id; expand clears it.
 * - `__now` is the clock seam reconcile uses for the baseline; the default is
 *   `Date.now`, and tests inject a fake one.
 */

/** One child entry the state machine compares (identity + birth time). */
export interface ChildEntry {
  readonly id: string
  readonly createdAt: number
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
  const knownChildren = new Map<string, Set<string>>()
  const baselineAt = new Map<string, number>()
  const listeners = new Set<() => void>()
  /**
   * Clock seam reconcile uses for the baseline instant. Defaults to `Date.now`;
   * tests replace it through the returned `__now` accessor. Kept as a closure
   * variable so `reconcile` always reads the *current* value, not the binding
   * captured at creation time.
   */
  let now = (): number => Date.now()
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
    const t = now()
    for (const [parentId, children] of childrenByParent) {
      if (children.length === 0) continue
      const known = knownChildren.get(parentId)
      if (known === undefined) {
        // R0: first sight of this parent's children — record the baseline,
        // do not expand, even when the parent is the the selected session.
        baselineAt.set(parentId, t)
        knownChildren.set(parentId, new Set(children.map(child => child.id)))
        continue
      }
      const baseline = baselineAt.get(parentId) ?? Number.NEGATIVE_INFINITY
      const fresh = children.filter(child => !known.has(child.id) && child.createdAt > baseline)
      knownChildren.set(parentId, new Set(children.map(child => child.id)))
      changed = true
      // R1: only the selected session's new children auto-expand (and clear a
      // previous manual collapse). Other parents: no expand, no marker touch.
      if (parentId === selectedSessionId && fresh.length > 0 && !expanded.has(parentId)) {
        expanded.add(parentId)
        manualCollapse.delete(parentId)
        changed = true
      }
    }
    for (const [parentId, children] of childrenByParent) {
      if (children.length !== 0) continue
      // Parent went empty: drop known children / expansion / baseline but keep
      // manualCollapse so a data retract + re-push does not lose it.
      if (knownChildren.delete(parentId)) changed = true
      if (baselineAt.delete(parentId)) changed = true
      if (expanded.delete(parentId)) changed = true
    }
    // R2: the newly selected session may be a hidden tree child — open its
    // ancestor chain, skipping manually collapsed ancestors.
    if (selectedSessionId !== undefined) {
      let cursor = parentOf.get(selectedSessionId)
      while (cursor !== undefined) {
        if (!expanded.has(cursor) && !manualCollapse.has(cursor)) {
          expanded.add(cursor)
          changed = true
        }
        cursor = parentOf.get(cursor)
      }
    }
    if (changed) notify()
  }

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }

  // `__now` is the clock seam. Reading it yields the current clock; assigning to
  // it replaces the clock (tests inject a fake this way). `reconcile` calls the
  // closure `now()`, which the setter below reassigns, so it always sees the
  // current value.
  const store = { isExpanded, toggle, reconcile, subscribe }
  Object.defineProperty(store, '__now', {
    get: () => now,
    set: (fn: () => number) => { now = fn },
    enumerable: true,
  })
  return store
}
