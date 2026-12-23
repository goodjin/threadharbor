/**
 * Local type declaration for the vendored fuzzysort 4.0.2 (see ./README.md).
 *
 * Upstream fuzzysort 4.0.2 declares `"types": "index.d.ts"` in its package.json
 * but does not ship that file, so a `import fuzzysort from 'fuzzysort'` would
 * otherwise fall back to `any`. This declares the small surface the vendored
 * copy and dsh-util-text-search actually use: the `Prepared` opaque type and the
 * default-export function object. It is intentionally minimal — not a full port
 * of fuzzysort's public types.
 */

/** Opaque prepared target produced by `prepare`; passed back to `single`. */
export interface Prepared {
  /** The original target this was prepared from. */
  readonly target: string
  /** Internal fields fuzzysort reads; opaque to callers. */
  readonly [key: string]: unknown
}

/** One `single`/`go` alignment result. */
export interface Result {
  /** The matched target. */
  readonly target: string
  /** fuzzysort score; higher is better, normalized to [0, 1). */
  readonly score: number
  /** UTF-16 indexes in the target that the match covers. */
  readonly indexes: readonly number[]
}

/** A snapshot of prepared targets for repeated `go` queries. */
export interface Snapshot {
  /** The targets captured in this snapshot. */
  readonly targets: readonly Prepared[]
}

declare const fuzzysort: {
  /** Best single alignment of `search` over `target`, or null. */
  single(search: string, target: Prepared | string): Result | null
  /** All alignments of `search` over `targets`, best first. */
  go(search: string, targets: readonly (Prepared | string)[], options?: FuzzysortGoOptions): readonly Result[]
  /** HTML-highlights the best match, if any. */
  highlight(result: Result | null, open?: string, close?: string): string | null
  /** Numeric score of an alignment. */
  score(result: Result): number
  /** Case/accent/width-folded form used for matching. */
  remap(target: string): string
  /** Prepare one target for repeated single/go queries. */
  prepare(target: string): Prepared
  /** Capture a snapshot of prepared targets for repeated `go` queries. */
  snapshot(targets: readonly (Prepared | string)[]): Snapshot
  /** Release caches tied to a snapshot. */
  cleanup(snapshot: Snapshot): void
}

/** Options for `go`; only the fields used by callers are typed. */
export interface FuzzysortGoOptions {
  /** Only return results whose target matches all keys. */
  readonly allowTypo?: boolean
  /** Maximum results to return. */
  readonly limit?: number
  /** Threshold below which results are dropped. */
  readonly threshold?: number
  /** Key(s) to score on for object targets. */
  readonly key?: string | readonly string[]
}

export default fuzzysort
