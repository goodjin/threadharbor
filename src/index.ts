/**
 * Package entry for the loader row that carries this plugin's browser half.
 *
 * The row's name is the bare package name, so DSH resolves this file for the
 * host side and `dsh.client` (package.json) for the browser side. A row with no
 * exported `apply` is reported as "did not activate" and the browser module is
 * skipped with it, so the host half here is deliberately a no-op: runtime host
 * behavior lives in the `@goodjin2/dsh-host-federation/*` rows.
 * @module threadharbor
 */

/** No host-side behavior; presence is what keeps the client row alive. */
export function apply(): void {}
