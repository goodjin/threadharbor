/**
 * dsh-util-workspace-path 0.3.0-rc.2 — vendored (see ./README.md).
 * Source: @deepseek-ai/dsh-util-workspace-path src/index.ts (0.3.0-rc.2). Only
 * the two functions the session-tree copy uses (`abbreviateHomePath`,
 * `workspaceTitleOf`) are copied, verbatim with their JSDoc, plus the one
 * internal helper `abbreviateHomePath` needs (`isWindowsStylePath`). The
 * upstream package re-exports `./file-address` and several other path helpers;
 * neither copied function depends on `sessionFileAddress`, so `file-address.ts`
 * is intentionally not vendored. Keeping just these two lets the browser bundle
 * inline them instead of requiring a package the host browser module table
 * cannot resolve.
 */

/** Whether a path uses a Windows drive or UNC prefix. */
function isWindowsStylePath(value: string): boolean {
  return /^[A-Za-z]:[/\\]/.test(value) || value.startsWith('\\\\')
}

/**
 * Abbreviate a POSIX home directory for display.
 * @param path - Absolute or already-short display path.
 * @param home - Host account home; absent skips abbreviation.
 * @returns `~` or `~/…` for the POSIX home and its descendants, otherwise `path`.
 */
export function abbreviateHomePath(path: string, home?: string): string {
  if (home === undefined || home === '') return path
  if (isWindowsStylePath(path) || isWindowsStylePath(home)) return path
  const root = home.replace(/\/+$/, '')
  if (root === '' || root === '/') return path
  if (path.replace(/\/+$/, '') === root) return '~'
  if (path.startsWith(`${root}/`)) return `~${path.slice(root.length)}`
  return path
}

/**
 * Read the final non-empty segment of a Workspace path for display.
 * Workspace-label surfaces use this helper instead of deriving another basename.
 * @param path - Workspace directory path using POSIX or Windows separators.
 * @returns The final segment, or an empty string for a separator-only path.
 */
export function workspaceTitleOf(path: string): string {
  const trimmed = path.replace(/[/\\]+$/, '')
  const separator = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return trimmed.slice(separator + 1)
}
