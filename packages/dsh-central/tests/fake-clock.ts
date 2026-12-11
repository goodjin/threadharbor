/**
 * A controllable clock for the server tests (§5.2, §5.4).
 *
 * The registry decides online-ness from a timestamp it is handed, and the
 * server stamps every record with its own `now()`. Tests subclass the server,
 * replace `now()` with `clock.now()`, and drive time with `clock.advance()` —
 * no real timer, no sleeping through the 90-second window.
 */

/** A clock tests move by hand. */
export class FakeClock {
  #now: number

  constructor(start: number) {
    this.#now = start
  }

  /** Current fake time. */
  now(): number {
    return this.#now
  }

  /** Move time forward. Negative values are refused — the window math assumes a monotonic clock. */
  advance(deltaMs: number): void {
    if (deltaMs < 0) throw new Error('时间只能向前')
    this.#now += deltaMs
  }
}

/** The shared baseline: a round second inside the test's plausible epoch range. */
export const TEST_EPOCH_MS = 1_700_000_000_000
