/**
 * 编译期兼容声明：@deepseek-ai/dsh-client-ui-session-status@0.3.0-rc.2 的 `/client` 入口。
 * 0.2.0-rc.2 的 node_modules 里没有这个包。
 * 来源：src/client/status.ts。
 * 升级 threadharbor 的 @deepseek-ai/* 依赖到 0.3.0-rc.2 后删除本文件。
 */
declare module '@deepseek-ai/dsh-client-ui-session-status/client' {
  import type { SessionId } from '@deepseek-ai/dsh-session/types'

  /** Common identity carried by every Session-scoped pending interaction. */
  export interface SessionPendingInteraction {
    readonly key: string
    readonly kind: string
    readonly sessionId: SessionId
  }

  /** Independent UI status facts for one Session identity. */
  export interface SessionStatus {
    readonly running: boolean | undefined
    readonly pendingInteraction: SessionPendingInteraction | undefined
    readonly completionUnread: boolean
    readonly completionFailed: boolean
  }

  /** Current UI status indexed by Session identity. */
  export type SessionStatusSnapshot = ReadonlyMap<SessionId, SessionStatus>

  /** Selector hook over the unified Session UI status snapshot. */
  export type UseSessionStatus = <S>(selector: (state: SessionStatusSnapshot) => S) => S

  /** Session status table provided as the `uiSession.sessionStatus` service. */
  export interface UiSessionStatus {
    getSnapshot(): SessionStatusSnapshot
    subscribe(listener: () => void): () => void
    readonly readingReady: {
      getSnapshot(): boolean
      subscribe(listener: () => void): () => void
    }
    mark(sessionId: SessionId, unread: boolean): Promise<void>
  }
}
