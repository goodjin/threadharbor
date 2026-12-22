/**
 * Data source contract for the session-tree browser.
 *
 * The tree browser is a pure consumer: it never reads Router's record files
 * or any host internals. Producers (dsh-router when present, the host
 * aggregator otherwise) push rows into a merged snapshot store registered
 * under `threadharbor.sessionTree.sources`; the browser subscribes to the
 * same id and reconciles a tree from whatever rows are present. With no
 * producer registered the snapshot stays null and the browser renders the
 * flat official list — the degraded, no-error behavior.
 *
 * A row is one child session under one parent. `parentSessionId` is optional
 * (the dispatch step knows it, but the host aggregator may omit it); when it
 * is absent the derivation falls back to the session directory's parent, and
 * a child whose parent resolves to neither is not drawn. Rows merge by
 * `childSessionId`: the later row with the same id wins only when its
 * `updatedAt` is newer, so a stale push never clobbers a fresher status.
 *
 * Directory is grow-only per the design (§4.5): a retract (producer pushes
 * null, or reloads) clears the known child set but the browser keeps its
 * manual-collapse markers and baseline member sets so a re-push doesn't
 * re-trigger auto-expand. New-child detection is by membership change (N3),
 * not by `createdAt` (the assignment record's time is not the child session's
 * creation time and can be rewritten).
 */

/** One child session pushed by a data source producer. */
export interface SessionTreeSourceRow {
  /** Child session id (Router worker session or any nested child). */
  childSessionId: string
  /** Parent session id the child nests under. Optional: when absent the
   * derivation falls back to the session directory's parent, and a child
   * whose parent resolves to neither is not drawn (Router's dispatch always
   * knows it and supplies it; the host aggregator may omit it). */
  parentSessionId?: string
  /** Role display name for the small role tag beside the child title. */
  roleName?: string
  /** Coarse work state shown on the row (e.g. running / idle / done). */
  workLabel?: string
  /** Record time (ms) from the assignment record; used only to order
   * siblings. New-child detection compares the parent's member set against
   * its baseline set (N3), never this timestamp. */
  createdAt?: number
  /** Last update time (ms). Merge tiebreaker across pushes. */
  updatedAt?: number
  /** Whether the child's work is currently running (drives the running dot). */
  running?: boolean
}

/**
 * A registered data source entry. The browser renders nothing for the entry
 * itself; it reads `rows` and publishes back nothing. Producers hold the
 * `{ sourceId, publish }` pair and call `publish` whenever their rows change.
 */
export interface SessionTreeSourceEntry {
  /** Stable id of this source (one browser subscribes to the merged snapshot). */
  sourceId: string
  /** Replace the merged snapshot with `rows` (or clear it with null). */
  publish: (rows: SessionTreeSourceRow[] | null) => void
}

/** Merged snapshot handle the browser subscribes to. */
export interface SessionTreeSourcesSnapshot {
  /** Current merged rows, or null when no producer has pushed (or all retracted). */
  readonly rows: SessionTreeSourceRow[] | null
  /** Subscribe to snapshot changes; returns an unsubscribe function. */
  subscribe: (listener: () => void) => () => void
}

/**
 * Create the merged snapshot store behind `threadharbor.sessionTree.sources`.
 * Producers publish rows (or null); the browser reads `rows` and subscribes.
 * Merge-by-id keeps the freshest row per child across multiple producers.
 */
export function createSessionTreeSourcesStore(): SessionTreeSourcesSnapshot & {
  publish: (rows: SessionTreeSourceRow[] | null) => void
} {
  let rows: SessionTreeSourceRow[] | null = null
  const listeners = new Set<() => void>()
  const notify = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch {
        // A subscriber failure must not starve the others or the producer.
      }
    }
  }
  return {
    get rows(): SessionTreeSourceRow[] | null {
      return rows
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    publish(next) {
      if (next === null) {
        rows = null
      } else {
        // Merge by childSessionId: keep the row with the newer updatedAt so a
        // stale producer push never overwrites a fresher status from another.
        const byId = new Map<string, SessionTreeSourceRow>()
        for (const existing of rows ?? []) byId.set(existing.childSessionId, existing)
        for (const row of next) {
          const prior = byId.get(row.childSessionId)
          if (!prior || (row.updatedAt ?? 0) >= (prior.updatedAt ?? 0)) {
            byId.set(row.childSessionId, row)
          }
        }
        rows = [...byId.values()]
      }
      notify()
    },
  }
}

/** The single source id the browser subscribes to (merged snapshot). */
export const SESSION_TREE_SOURCE_ID = 'threadharbor.sessionTree.dsh-router'
