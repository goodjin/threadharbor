/**
 * 编译期兼容声明：@deepseek-ai/dsh-subagent@0.3.0-rc.2 的 `/client` 入口。
 * 0.2.0-rc.2 的 node_modules 里没有这个包。
 * 来源：src/control-types.ts。
 * 升级 threadharbor 的 @deepseek-ai/* 依赖到 0.3.0-rc.2 后删除本文件。
 */
declare module '@deepseek-ai/dsh-subagent/client' {
  import type { SessionId } from '@deepseek-ai/dsh-session/types'

  /** Durable parent/child browsing address; unknown mode is resolved when child history is read. */
  export type SubagentAddress =
    & {
      readonly parentSessionId: SessionId
      readonly childSessionId: SessionId
    }
    & (
      | { readonly mode: 'one-shot' }
      | { readonly mode: 'continuable' }
      | { readonly mode: 'unknown' }
    )
}
