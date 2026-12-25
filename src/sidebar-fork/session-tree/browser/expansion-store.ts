/**
 * Tree expansion state machine (design §4.6).
 *
 * In-memory only, never persisted. Each parent session row that owns Router
 * children carries one of three modes:
 *
 * - `collapsed` — the child block is not rendered at all.
 * - `active` — the auto-expanded mode: only the ACTIVE children render (see
 *   {@link childActiveAt}), except the currently selected child which always
 *   renders (§4.6 v5, "选中例外"). Entered by R1 (a new member under the
 *   selected parent) and by R2 (the selection moved into this parent's
 *   subtree).
 * - `all` — every child renders, active and inactive. Entered by a manual
 *   toggle from `collapsed` or `active`.
 *
 * The store also keeps the R0 member-set baseline (so "data arrived late" is
 * distinguished from "a new child really arrived"), the `manualCollapse`
 * markers (a user collapse survives data retract + re-push, and R1 must not
 * re-open a manually collapsed parent — the user's word stands), and the
 * selected-session ancestor-chain rule R2.
 */

/** One child entry the state machine compares (identity only). */
export interface ChildEntry {
  readonly id: string
}

/** One child's activity facts the state machine needs (§4.6 v5). */
export interface ChildActivity {
  readonly running: boolean
  /** Last activity time (ms); the derivation leaves it undefined when unknown. */
  readonly lastActivity?: number
}

/** What `reconcile` sees on each call. */
export interface ExpansionReconcileInput {
  /** Currently selected session, if any. */
  readonly selectedSessionId: string | undefined
  /** Latest children per parent id (empty array for a parent that lost all). */
  readonly childrenByParent: ReadonlyMap<string, readonly ChildEntry[]>
  /** Child → parent links from the tree derivation. */
  readonly parentOf: ReadonlyMap<string, string>
  /** Per-child activity facts (running / last activity), keyed by child id. */
  readonly childActivity?: ReadonlyMap<string, ChildActivity>
  /** Epoch ms — the "now" the inactive rule reads (injected for testability). */
  readonly now?: number
}

/** Parent expansion mode. */
export type ExpansionMode = 'collapsed' | 'active' | 'all'

/**
 * Create the expansion store.
 * @returns query + reconcile + toggle + cycle + subscribe.
 */
export function createTreeExpansionStore() {
  // Mode per parent. A parent absent from the map is `collapsed` with no
  // baseline — the default until it first shows children (R0).
  const modes = new Map<string, ExpansionMode>()
  // Each parent's baseline member set: the children seen when the parent first
  // had any. A member absent from this set is a new child (R1).
  const knownChildren = new Map<string, Set<string>>()
  // The user explicitly collapsed this parent; R1 must not auto-expand it
  // again until the user expands it by hand.
  const manualCollapse = new Set<string>()
  let lastSelected: string | undefined
  const listeners = new Set<() => void>()
  const notify = (): void => {
    for (const listener of [...listeners]) listener()
  }

  const modeOf = (id: string): ExpansionMode => modes.get(id) ?? 'collapsed'
  const isExpanded = (id: string): boolean => modeOf(id) !== 'collapsed'
  const isManuallyCollapsed = (id: string): boolean => manualCollapse.has(id)

  /** The three-state manual cycle (design §4.6 v5). */
  const applyMode = (id: string, mode: ExpansionMode): void => {
    if (mode === 'collapsed') {
      modes.delete(id)
      manualCollapse.add(id)
    } else {
      modes.set(id, mode)
      manualCollapse.delete(id)
    }
    notify()
  }
  /**
   * Manual toggle (design §4.6 v5). The marker is a two-state switch over
   * "expanded": collapsed → all (show everything, clearing any manual-collapse
   * marker), expanded (active or all) → collapsed (recording the marker). The
   * finer collapsed → active → all → collapsed rotation lives on the button
   * via {@link cycle}.
   */
  const toggle = (id: string): void => {
    applyMode(id, modeOf(id) === 'collapsed' ? 'all' : 'collapsed')
  }
  /**
   * The next mode when the user presses the expand button (three-state
   * rotation: collapsed → all → collapsed). An `active` parent is treated as
   * expanded, so pressing the button on it shows every child (`all`).
   */
  const cycle = (id: string): ExpansionMode => {
    return modeOf(id) === 'collapsed' ? 'all' : 'collapsed'
  }

  /**
   * Whether one child counts as active right now (§4.6 v5): running, or last
   * activity within INACTIVE_AFTER_MS. The caller filters the rendered set;
   * the state machine itself stays time-agnostic except for this predicate.
   */
  const childActiveAt = (child: ChildActivity, now: number): boolean => {
    if (child.running) return true
    if (child.lastActivity === undefined) return true
    return now - child.lastActivity < 10 * 60 * 1000
  }

  const reconcile = (input: ExpansionReconcileInput): void => {
    const { selectedSessionId, childrenByParent, parentOf } = input
    const now = input.now ?? Date.now()
    const childActivity = input.childActivity ?? new Map<string, ChildActivity>()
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
      // R1: a NEW member under the SELECTED parent expands it — unless the
      // user has manually collapsed it (their collapse stands; only their own
      // button re-opens it, clearing the marker).
      if (parentId === selectedSessionId && modeOf(parentId) === 'collapsed' && !manualCollapse.has(parentId)) {
        modes.set(parentId, 'active')
        manualCollapse.delete(parentId)
      }
    }
    // Parents that vanished from the map or lost every child: drop the mode
    // and the baseline, keep `manualCollapse` so a data retract + re-push does
    // not lose the user's collapse. A parent that is still present keeps its
    // mode — `active` mode is exactly "hide the inactive ones", not "collapse".
    for (const parentId of [...modes.keys(), ...knownChildren.keys()]) {
      const children = childrenByParent.get(parentId)
      if (children !== undefined && children.length > 0) continue
      knownChildren.delete(parentId)
      if (modes.delete(parentId)) changed = true
    }
    // R2: only when the selection changes, open the newly selected tree
    // child's ancestor chain. Any collapsed ancestor that the user manually
    // collapsed blocks the whole chain (the user's word stands), matching the
    // pre-v5 R2 behaviour; otherwise every collapsed ancestor enters `active`
    // mode so the newly selected child is visible.
    if (selectedSessionId !== lastSelected) {
      lastSelected = selectedSessionId
      if (selectedSessionId !== undefined) {
        const collapsed: string[] = []
        const seen = new Set<string>()
        let cursor = parentOf.get(selectedSessionId)
        while (cursor !== undefined && !seen.has(cursor)) {
          seen.add(cursor)
          if (modeOf(cursor) === 'collapsed') collapsed.push(cursor)
          cursor = parentOf.get(cursor)
        }
        if (collapsed.length > 0 && !collapsed.some(id => manualCollapse.has(id))) {
          for (const id of collapsed) modes.set(id, 'active')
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

  return {
    isExpanded, isManuallyCollapsed, toggle, cycle, modeOf, childActiveAt, reconcile, subscribe,
  }
}
