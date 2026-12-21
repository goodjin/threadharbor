/**
 * 编译期兼容声明：@deepseek-ai/dsh-util-workspace-path@0.3.0-rc.2。
 * 0.2.0-rc.2 的 node_modules 里没有这个包。
 * 来源：src/index.ts（只补复制件实际用到的导出）。
 * 升级 threadharbor 的 @deepseek-ai/* 依赖到 0.3.0-rc.2 后删除本文件。
 */
declare module '@deepseek-ai/dsh-util-workspace-path' {
  /** Abbreviate a POSIX home directory for display (`~` or `~/…`). */
  export function abbreviateHomePath(path: string, home?: string): string
  /** Read the final non-empty segment of a Workspace path for display. */
  export function workspaceTitleOf(path: string): string
}
