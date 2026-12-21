/**
 * 编译期兼容声明：@deepseek-ai/dsh-client-ui-workspace@0.3.0-rc.2
 *
 * 0.2.0-rc.2 的 node_modules 里没有这个包（它是桌面版宿主包，通过 dsh-web-app bundle 提供）。
 * 这里声明本 fork 的 register.ts 实际用到的类型符号（来自官方 0.3.0-rc.2 的
 * src/client/index.ts 与其依赖的 declare module 增强块），以及 cordis Events/Context
 * 上由官方包贡献的增强（workspace/* 事件、ctx.contextMenus、LocaleNamespaceMap.workspace 等）。
 *
 * 来源：0.3.0-rc.2 的 src/client/index.ts（第 1-180 行）。
 * 升级 threadharbor 的 @deepseek-ai/* 依赖到 0.3.0-rc.2 后删除本文件与对应 paths。
 */
declare module '@deepseek-ai/dsh-client-ui-workspace/client' {
  import type { Context } from '@deepseek-ai/cordis'
  import type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots/client'
  import type { WorkspaceSnapshot, WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
  import type { WorkspaceKey } from '@deepseek-ai/dsh-client-locale/client'

  /** Dictionary namespace owned by the workspace plugin. */
  export type WorkspaceNS = 'workspace'

  /** Localized copy keys for the workspace browsing region. */
  export interface WorkspaceKey {
    rename: string
    'delete.workspace': string
    'menu.archiveAllSessions': string
    'shortcut.noPicker': string
    'shortcut.directoryBusy': string
    'shortcut.noSession': string
    'shortcut.noCompletedTurn': string
    'shortcut.closeDialog': string
    'shortcut.closePanel': string
    'shortcut.archivedReading': string
    'shortcut.readingUnavailable': string
  }

  /** Hook over the pure Workspace Controller snapshot. */
  export type UseWorkspaces = SnapshotSelectorHook<WorkspaceSnapshot>

  /** Whether the current Peer may call `action` on one Workspace resource. */
  export type UseWorkspaceAccess = (workspaceId: WorkspaceId, action: string) => boolean
}
