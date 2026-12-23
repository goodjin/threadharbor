/**
 * dsh-api-workspace-controller/default-workspace 0.3.0-rc.2 — vendored (see ./README.md).
 * Source: @deepseek-ai/dsh-api-workspace-controller src/default-workspace.ts
 * (0.3.0-rc.2), copied verbatim (a pure, dependency-free fold — upstream's own
 * comment notes it is meant to be inlined rather than required as a
 * module-table row). Only `workspaceDisplayTitle` is used by the session-tree
 * copy, but the whole file is tiny and self-contained, so it is copied whole.
 */

/**
 * Fixed first-use Workspace naming, shared by the Host that creates the
 * directory and by browser consumers that label the resulting row. A pure fold
 * with no imports, so client bundles inline it instead of requesting a
 * module-table row this package does not publish.
 * @module
 */

/**
 * Leaf directory name of the first-use Workspace under
 * `<Documents>/deepseek-harness`. Language-neutral, so one installation keeps
 * one on-disk path across language switches. The registry derives the initial
 * title from this same segment, which is the title
 * {@link workspaceDisplayTitle} recognizes as automatic.
 */
export const DEFAULT_WORKSPACE_DIRECTORY = 'default-workspace'

/**
 * The text one Workspace is labeled with. A Workspace still carrying the
 * automatic first-use title reads as the caller's localized default name; every
 * other title reads verbatim in every language. A title the user typed as
 * exactly {@link DEFAULT_WORKSPACE_DIRECTORY} is labeled as the default too;
 * nothing else depends on the distinction.
 * @param title - stored Workspace title.
 * @param localizedDefault - the default Workspace name in the active language.
 * @returns the title to display.
 */
export function workspaceDisplayTitle(title: string, localizedDefault: string): string {
  return title === DEFAULT_WORKSPACE_DIRECTORY ? localizedDefault : title
}
