/**
 * 编译期兼容声明：@deepseek-ai/dsh-api-workspace-controller@0.3.0-rc.2 的 `/default-workspace` 子路径。
 * 0.2.0-rc.2 里没有这个包。来源：src/default-workspace.ts。
 * 升级 threadharbor 的 @deepseek-ai/* 依赖到 0.3.0-rc.2 后删除本文件。
 */
declare module '@deepseek-ai/dsh-api-workspace-controller/default-workspace' {
  /** Leaf directory name of the first-use Workspace under `<Documents>/deepseek-harness`. */
  export const DEFAULT_WORKSPACE_DIRECTORY: string
  /**
   * The text one Workspace is labeled with: the automatic first-use title reads
   * as the localized default name, every other title reads verbatim.
   */
  export function workspaceDisplayTitle(title: string, localizedDefault: string): string
}
