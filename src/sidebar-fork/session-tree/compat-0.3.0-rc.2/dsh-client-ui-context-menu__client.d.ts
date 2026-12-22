/**
 * 编译期兼容声明：@deepseek-ai/dsh-client-ui-context-menu@0.3.0-rc.2 的 `/client` 入口。
 * 0.2.0-rc.2 的 node_modules 里没有这个包。
 * 复制件只用 `import type {}` 做 `ContextMenuTargetMap` 的 module augmentation，这里提供
 * 最小可合并的声明与组件用到的几个类型。来源：src/client/types.ts。
 * 升级 threadharbor 的 @deepseek-ai/* 依赖到 0.3.0-rc.2 后删除本文件。
 */
declare module '@deepseek-ai/dsh-client-ui-context-menu/client' {
  /** External plugins extend this map with their own target families. */
  export interface ContextMenuTargetMap {
    session: { readonly sessionId: string; readonly displayTitle: string }
    file: { readonly sessionId: string; readonly path: string; readonly line?: number }
    directory: { readonly sessionId: string; readonly path: string }
    url: { readonly sessionId: string; readonly url: string }
    image: { readonly sessionId?: string; readonly url: string; readonly name?: string; readonly mediaType?: string; readonly path?: string }
  }

  export type ContextMenuTarget = {
    [K in keyof ContextMenuTargetMap]: { readonly kind: K; readonly value: ContextMenuTargetMap[K] }
  }[keyof ContextMenuTargetMap]

  /** DOM handlers bound to an explicit object; existing handlers can prevent menu activation. */
  export interface ContextMenuTriggerProps {
    onContextMenu?: (event: import('react').MouseEvent<HTMLElement>) => void
    onKeyDown?: (event: import('react').KeyboardEvent<HTMLElement>) => void
    tabIndex?: number
  }

  /** Functions supplied by the globally injected useContextMenu hook. */
  export interface ContextMenuBindings {
    getTriggerProps: (
      target: ContextMenuTarget | (() => ContextMenuTarget) | undefined,
      handlers?: ContextMenuTriggerProps,
      opener?: string,
    ) => ContextMenuTriggerProps
  }

  export type UseContextMenu = () => ContextMenuBindings
  export type ContextMenuOpener = (opener: string) => boolean

  /** Owner data for the shared ellipsis button. */
  export interface ContextMenuButtonProps {
    readonly target: ContextMenuTarget
    readonly label: string
    readonly size?: 'sm' | 'row'
    readonly opener?: string | undefined
  }

  export interface MenuPoint {
    readonly x: number
    readonly y: number
  }

  /** Client presentation fields of one resolved menu action (0.3.0-rc.2 types.ts). */
  export interface MenuActionView {
    readonly id: string
    readonly label: string
    readonly commandId?: string
    readonly disabled?: boolean
    readonly icon?: { readonly key: string; readonly src?: string }
    readonly danger?: boolean
    readonly separatorBefore?: boolean
    readonly afterContent?: boolean
    readonly children?: readonly MenuActionView[]
  }

  /** One executable menu action supplied by a contribution. */
  export interface MenuAction extends Omit<MenuActionView, 'children'> {
    readonly children?: readonly MenuAction[]
    readonly failureLabel?: string
    readonly run?: () => void | Promise<void>
  }

  /** Contribution registered for one target kind. */
  export interface MenuContribution<K extends keyof ContextMenuTargetMap = keyof ContextMenuTargetMap> {
    readonly id: string
    readonly target: K
    readonly order: number
    observe?(target: ContextMenuTargetMap[K]): readonly import('@deepseek-ai/dsh-client-store').ObservableSnapshot<unknown>[]
    resolve(
      target: ContextMenuTargetMap[K],
      signal: AbortSignal,
    ): readonly MenuAction[] | Promise<readonly MenuAction[]>
  }

  /** One embedded menu occurrence resolved by `contextMenus.resolve`. */
  export interface MenuResolution {
    readonly source: import('@deepseek-ai/dsh-client-store').ObservableSnapshot<readonly MenuActionView[]>
    readonly ready: Promise<void>
    select(id: string): void
    dispose(): void
  }

  /** Shape accepted by `ctx.contextMenus.register` (the registry narrows by target kind). */
  export type ContextMenuRegistration = MenuContribution & { readonly target: string }
}
