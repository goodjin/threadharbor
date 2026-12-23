/**
 * 编译期兼容声明：@deepseek-ai/dsh-agent-preset-registry@0.3.0-rc.2 的 `/types` 入口。
 * 0.2.0-rc.2 的 node_modules 里没有这个包。
 * 复制件只用 `import type {}` 把 `agentPreset` 投影值带进程序（原 navigation.ts，
 * 2026-12-23 起不再复制——导航走官方 `uiWorkspace` 服务；声明保留给行推导的类型面），
 * 来源：src/types.ts 的 `SessionProjectionMap` 合并。
 * 升级 threadharbor 的 @deepseek-ai/* 依赖到 0.3.0-rc.2 后删除本文件。
 */
declare module '@deepseek-ai/dsh-agent-preset-registry/types' {
  export interface AgentPresetRow {
    readonly id: string
    readonly isDefault: boolean
    readonly name?: string
    readonly description?: string
    readonly broken?: string
  }
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** Preset the Session's log records, or null when it records none. */
    agentPreset: string | null
    /** Whether the Session's preset can still change: no turn has started under the recorded one. */
    agentPresetSelectable: boolean
  }
}
