/**
 * 转发声明（编译期兼容层）：@deepseek-ai/dsh-api-remotes@0.2.0-rc.2 已装，但它的 `/client`
 * 入口缺 0.3.0-rc.2 的 `DirectoryListing`（原 navigation.ts 用到，该文件 2026-12-23 起
 * 不再复制，声明保留给目录流相关类型），且 `ClientRemote` 上缺
 * 0.3.0-rc.2 的 `directoryPicker` 命名空间。这里转发已装包的真实声明，再补上新增部分。
 * 由 tsconfig.client.json 的 paths 把 `@deepseek-ai/dsh-api-remotes/client` 指到本文件。
 * 来源：0.3.0-rc.2 的 dsh-api-workspace-controller/src/types.ts、dsh-host-directory-picker/src/types.ts、
 * dsh-api-workspace-controller/src/directory-picker.ts。
 * 升级 threadharbor 的 @deepseek-ai/* 依赖到 0.3.0-rc.2 后删除本文件与对应 paths。
 */
export * from '../../../../node_modules/@deepseek-ai/dsh-api-remotes/lib/types/client/index.js'
import type {
  ClientRemote as InstalledClientRemote,
  RemoteResult,
} from '../../../../node_modules/@deepseek-ai/dsh-api-remotes/lib/types/client/index.js'

/** One directory row: a listing child or a breadcrumb ancestor. */
export interface DirectoryEntry {
  /** Base name shown in a browser row (a root crumb carries its full path). */
  name: string
  /** Absolute host path — clients never join path segments themselves. */
  path: string
  /** Hidden by the host platform's convention. */
  hidden: boolean
}

/** One directory level plus its ancestry, as a browse backend reports it. */
export interface DirectoryListing {
  /** Absolute path of the listed directory. */
  path: string
  /** The host account's home directory (breadcrumb "Home" rooting). */
  home: string
  /** Ancestor chain from the filesystem root to the listed directory inclusive. */
  crumbs: DirectoryEntry[]
  /** Direct child directories, name-sorted; symlinks to directories included. */
  entries: DirectoryEntry[]
  /** True when the backend cut `entries` at its complete-result bound. */
  truncated: boolean
}

/** 0.3.0-rc.2 `ctx.remote.directoryPicker` namespace (kept for directory-flow typings; the copy no longer calls it itself). */
export interface DirectoryPickerRemote {
  pick(signal?: AbortSignal): Promise<RemoteResult<string | null>>
  list(path: string | undefined, signal?: AbortSignal): Promise<RemoteResult<DirectoryListing>>
  createDirectory(path: string, name: string): Promise<RemoteResult<string>>
}

/** The installed ClientRemote plus the 0.3.0-rc.2 directoryPicker namespace. */
export type ClientRemote = InstalledClientRemote & {
  readonly directoryPicker: DirectoryPickerRemote
}
