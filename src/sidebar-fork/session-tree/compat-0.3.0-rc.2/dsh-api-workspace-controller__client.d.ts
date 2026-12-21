/**
 * 编译期兼容声明：@deepseek-ai/dsh-api-workspace-controller@0.3.0-rc.2 的 `/client` 入口。
 * 0.2.0-rc.2 的 node_modules 里没有这个包。
 * 来源：src/types.ts、src/client/service.ts、src/client/model.ts、src/client/index.ts。
 * 升级 threadharbor 的 @deepseek-ai/* 依赖到 0.3.0-rc.2 后删除本文件。
 */
declare module '@deepseek-ai/dsh-api-workspace-controller/client' {
  import type { SessionId } from '@deepseek-ai/dsh-session/types'
  import type { RemoteFailure } from '@deepseek-ai/dsh-api-gateway/client'

  /** Identifies one workspace record (real 0.3.0 type: Branded<'WorkspaceId'>). */
  export type WorkspaceId = import('@deepseek-ai/dsh-workspace/types').WorkspaceId

  /** One active item of an activity family that carries per-item identity. */
  export interface SessionActivityItem {
    readonly id: string
    readonly label?: string
  }

  /** One reason a session counts as active for archive admission. */
  export interface SessionActivity {
    readonly kind: string
    readonly items?: readonly SessionActivityItem[]
  }

  /** One durable Workspace projected for browser consumers. */
  export interface WorkspaceView {
    readonly workspaceId: WorkspaceId
    readonly path: string
    readonly title: string
    readonly sessionIds: readonly SessionId[]
    readonly createdAt: string
    readonly updatedAt: string
  }

  /** Monotone Workspace-list arrival lifecycle. */
  export type WorkspaceListPhase = 'pending' | 'ready'

  /** Immutable Client Workspace state. */
  export interface WorkspaceSnapshot {
    readonly items: readonly WorkspaceView[]
    readonly archivedSessionIds: readonly SessionId[]
    readonly pinnedSessionIds: readonly SessionId[]
    readonly state: 'idle' | 'loading' | 'error'
    readonly phase: WorkspaceListPhase
    readonly error: unknown
  }

  /** Bare observable source for the Workspace Controller snapshot. */
  export interface WorkspaceSource {
    getSnapshot(): WorkspaceSnapshot
    subscribe(listener: () => void): () => void
  }

  /** Workspace Controller's Client service face. */
  export interface IWorkspaces {
    readonly list: WorkspaceSource
    create(input: { path: string }): Promise<WorkspaceView>
    initializeDefault(signal?: AbortSignal): Promise<WorkspaceView | undefined>
    rename(workspaceId: WorkspaceId, title: string): Promise<WorkspaceView>
    delete(workspaceId: WorkspaceId): Promise<void>
    insertBefore(workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId): Promise<void>
    archiveSession(sessionId: SessionId, options?: { readonly stopActivity?: boolean }): Promise<void>
    unarchiveSession(sessionId: SessionId): Promise<void>
    archiveAllSessions(workspaceId: WorkspaceId): Promise<readonly SessionId[]>
    pinSession(sessionId: SessionId): Promise<void>
    unpinSession(sessionId: SessionId): Promise<void>
    insertSessionBefore(
      workspaceId: WorkspaceId,
      sessionId: SessionId,
      beforeSessionId?: SessionId,
    ): Promise<WorkspaceView>
  }

  /** Error thrown when the Host refuses a workspace session archive request. */
  export class WorkspaceArchiveError extends Error {
    override readonly name = 'WorkspaceArchiveError'
    constructor(readonly rpcError: RemoteFailure)
  }
}
