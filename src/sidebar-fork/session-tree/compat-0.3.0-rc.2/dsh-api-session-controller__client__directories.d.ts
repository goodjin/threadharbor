/**
 * 编译期兼容声明：@deepseek-ai/dsh-api-session-controller@0.3.0-rc.2 的 `/client/directories` 子路径。
 * 0.2.0-rc.2 的 package.json exports 里没有这个子路径。
 * 来源：src/client/sessions/directories.ts。
 * 升级 threadharbor 的 @deepseek-ai/* 依赖到 0.3.0-rc.2 后删除本文件。
 */
declare module '@deepseek-ai/dsh-api-session-controller/client/directories' {
  import type { SessionId } from '@deepseek-ai/dsh-session/types'
  import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'

  /**
   * Select a Session's directory from a list snapshot: projected `workingDirectory`,
   * else the header directory, else undefined for an unknown row.
   */
  export function selectSessionDirectory(state: SessionListState, sessionId: SessionId): string | undefined
}
