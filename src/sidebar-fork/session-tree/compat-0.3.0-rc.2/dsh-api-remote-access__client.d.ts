/**
 * 编译期兼容声明：@deepseek-ai/dsh-api-remote-access@0.3.0-rc.2 的 `/client` 入口。
 * 0.2.0-rc.2 的 node_modules 里没有这个包。
 * 来源：src/client/mount.ts、src/client/when-allowed.ts。
 * 升级 threadharbor 的 @deepseek-ai/* 依赖到 0.3.0-rc.2 后删除本文件。
 */
declare module '@deepseek-ai/dsh-api-remote-access/client' {
  import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'

  /** Every endpoint the Client Remote namespaces declare. */
  export type RemoteEndpoint = string

  /** Effects kept installed while access is granted. */
  export type AccessEffect = (() => void) | Iterable<() => void, void, void>

  /** Client access answers over the calling Peer's snapshot; it never issues a request. */
  export interface ClientRemoteAccess {
    source(kind: string, id: string, action: string): ObservableSnapshot<boolean>
    whenAccess(action: RemoteEndpoint, callback: () => AccessEffect): () => void
    whenResourceAccess(
      kind: string,
      id: string,
      action: RemoteEndpoint,
      callback: () => AccessEffect,
    ): () => void
  }
}
