/**
 * 编译期兼容声明：@deepseek-ai/dsh-api-session-controller@0.3.0-rc.2
 * 的 `/client/sessions/service` 子路径（整包缺失时的路径）。
 *
 * 0.2.0-rc.2 的 package.json exports 里没有这个子路径。
 * 来源：src/client/sessions/service.ts（SessionSummary / SessionListState）。
 * 复制件 tree 代码只用到这些字段的子集，声明也只到这一层。
 * 升级 threadharbor 的 @deepseek-ai/* 依赖到 0.3.0-rc.2 后删除本文件。
 */
declare module '@deepseek-ai/dsh-api-session-controller/client/sessions/service' {
  import type { SessionId } from '@deepseek-ai/dsh-session/types'

  /** Session list row projected from the host list RPC (0.3.0-rc.2). */
  export interface SessionSummary {
    id: SessionId
    /** Latest durable log-backed title, absent until the host projects one. */
    title?: string
    /** Human-facing label: durable title, project basename, then session id. */
    displayTitle: string
    cwd?: string
    parentId?: SessionId
    /** Coarse durable origin for navigation filtering; not a continuation capability. */
    origin?: string
    /** Host running state for `ids` members; a display fallback for other rows. */
    running: boolean
    /** Local ownership counts; Host metadata refreshes cannot overwrite them. */
    readonly retainedBy: {
      /** Positive counts of references retaining each facet. */
      readonly retainedFacets?: Readonly<Partial<Record<string, number>>>
      /** Positive count of references keeping the event connection. */
      readonly connectionCount?: number
    }
    /**
     * New Session presentation and reuse eligibility. Filtering stays with the
     * consumer: the store carries every row, while the Workspace browser shows
     * only the selected blank entry.
     */
    blank: boolean
    updatedAt: number
    /**
     * The row's summary projection values retained by the object layer, never the
     * full projection set. A connected Session's store may hold more values from
     * its control/follow baseline; those are outside the list contract.
     */
    projectionValues?: Readonly<Partial<Record<string, unknown>>>
  }

  /** Catalog metadata and local source counts (0.3.0-rc.2). */
  export interface SessionListState {
    /** Host list order; every id has a matching byId row in the same snapshot. */
    ids: SessionId[]
    /** Host/catalog rows plus retained subagent fallbacks; only `ids` expresses Host-list membership. */
    byId: Record<SessionId, SessionSummary>
    /** Arrival lifecycle projected 1:1 from the manager snapshot. */
    phase: string
    /** Shared projection values and explicit-read state, including unopened Sessions. */
    projectionsBySession: Readonly<Record<string, unknown>>
    /** Local source counts; metadata refreshes cannot overwrite them. */
    readonly sources?: Readonly<Record<string, number>>
  }
}
