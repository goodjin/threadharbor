/**
 * 编译期类型兼容层：对已装 0.2.0-rc.2 模块与 cordis Context 的接口扩展。
 * 本文件是 ES 模块（末尾 export {}），因此这里的 `declare module` 都是「接口扩展」，
 * 会与真实模块声明合并，而不是覆盖整个模块。
 * 升级 threadharbor 的 @deepseek-ai/* 依赖到 0.3.0-rc.2 后删除本文件。
 */
export {}

/* ------------------------------------------------------------------ *
 * cordis Context 上 0.3.0-rc.2 才有的服务（来自各 0.3.0 包的 augmentation）
 * ------------------------------------------------------------------ */

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Window-local locale dictionaries and binding (0.3.0-rc.2 dsh-client-locale/client). */
    locale: import('@deepseek-ai/dsh-client-locale/client').Locale
    /** Workspace Controller's Client service face (0.3.0-rc.2 dsh-api-workspace-controller/client). */
    workspaces: import('@deepseek-ai/dsh-api-workspace-controller/client').IWorkspaces
    /** Window-local application commands and effective keycap catalog (0.3.0-rc.2 dsh-client-shortcuts/client). */
    shortcuts: import('@deepseek-ai/dsh-client-shortcuts/client').Shortcuts
    /** Client access answers for the calling Peer (0.3.0-rc.2 dsh-api-remote-access/client). */
    remoteAccess: import('@deepseek-ai/dsh-api-remote-access/client').ClientRemoteAccess
    /** Session Controller adapter and session-scoped source registry (0.3.0-rc.2 dsh-client-ui-session/client). */
    uiSession: {
      readonly sessionStatus: import('@deepseek-ai/dsh-client-ui-session-status/client').UiSessionStatus
    }
    /** Shared ellipsis menu host (0.3.0-rc.2 dsh-client-ui-context-menu/client). */
    contextMenus: {
      register(options: import('@deepseek-ai/dsh-client-ui-context-menu/client').ContextMenuRegistration): () => void
      /** Resolve an embedded menu for one captured target (official proxy path, design §4.4 C4). */
      resolve(target: import('@deepseek-ai/dsh-client-ui-context-menu/client').ContextMenuTarget): import('@deepseek-ai/dsh-client-ui-context-menu/client').MenuResolution
      readonly opener: import('@deepseek-ai/dsh-client-store').ObservableSnapshot<string | null>
    }
    /** Cross-client event bus (0.3.0-rc.2 cordis Events augmentation). */
    on<N extends string>(name: N, listener: (...args: never[]) => void): () => void
    emit<N extends string>(name: N, ...args: never[]): void
  }

  /** Events emitted on the Context bus that the copy listens to or fires (0.3.0-rc.2 ui-workspace). */
  interface Events {
    'workspace/sessions-archived': (sessionIds: readonly import('@deepseek-ai/dsh-session/types').SessionId[]) => void
    /** 0.3.0-rc.2 dsh-client-ui-workspace/client Toast: archive follow-up failed. */
    'workspace/archive-followup-failed': (opts: { readonly sessionId: import('@deepseek-ai/dsh-session/types').SessionId; readonly error: unknown }) => void
    /** 0.3.0-rc.2 dsh-client-ui-workspace/client Toast: archive follow-up settled. */
    'workspace/archive-followup-settled': (opts: { readonly sessionId: import('@deepseek-ai/dsh-session/types').SessionId; readonly archived: boolean }) => void
    /** 0.3.0-rc.2 dsh-client-ui-workspace/client Toast: archive notice. */
    'workspace/archive-notice': (message: string) => void
  }
}

declare module '@deepseek-ai/dsh-client-locale/client' {
  /** Window-local locale dictionaries and binding (0.3.0-rc.2 dsh-client-locale/client). */
  export interface Locale {
    register<NS extends string>(ns: NS, dict: Record<string, unknown>): void
    bind<NS extends string>(ns: NS): (key: string) => string
  }
}

/* ------------------------------------------------------------------ *
 * dsh-client-ui-slots/client：0.3.0-rc.2 新增的 SlotMap 字段与全局 hooks
 * ------------------------------------------------------------------ */

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotEntryDef {
    /** 0.3.0-rc.2: use span anchors and error placeholders for inline content. */
    inline?: true
  }

  interface GlobalStandardProps {
    /** Selector hook over the pure Workspace Controller snapshot (0.3.0-rc.2 ui-workspace). */
    useWorkspaces: <S>(selector: (state: import('@deepseek-ai/dsh-api-workspace-controller/client').WorkspaceSnapshot) => S) => S
    /** Whether the current Peer may call `action` on one Workspace resource. */
    useWorkspaceAccess: (
      workspaceId: import('@deepseek-ai/dsh-api-workspace-controller/client').WorkspaceId,
      action: string,
    ) => boolean
    /** Selector hook over the unified Session UI status snapshot (0.3.0-rc.2 ui-session-status). */
    useSessionStatus: <S>(selector: (state: import('@deepseek-ai/dsh-client-ui-session-status/client').SessionStatusSnapshot) => S) => S
  }
}

/* ------------------------------------------------------------------ *
 * dsh-api-session-controller/client：0.3.0-rc.2 的接口与新增导出
 * ------------------------------------------------------------------ */

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    /** 0.3.0-rc.2 dsh-client-ui-session/client: the Session shown by the main view. */
    mainView: unknown
    /** 0.3.0-rc.2 dsh-client-ui-workspace/client: recently viewed Sessions kept receiving history. */
    recentViews: unknown
    /** 0.3.0-rc.2 dsh-client-ui-workspace/client: Workspace command work. */
    workspaceOperation: unknown
  }

  interface SessionRetainFacetMap {
    /** 0.3.0-rc.2 dsh-client-ui-conversation/client: Conversation assembly of the Session's event window. */
    conversation: unknown
  }

  /** Declaration-merge-extensible facet names a reference may retain (0.3.0-rc.2). */
  export type SessionRetainFacet = Extract<keyof SessionRetainFacetMap, string>

  interface SessionRetainOptions {
    /** 0.3.0-rc.2: whether this reference keeps the Session's event connection. */
    readonly connection?: boolean | undefined
    /** 0.3.0-rc.2: owner-declared facets this reference keeps computing. */
    readonly facets?: Readonly<Partial<Record<SessionRetainFacet, true>>> | undefined
  }

  interface SessionRetainInfo {
    /** 0.3.0-rc.2: positive counts of references retaining each facet. */
    readonly retainedFacets?: Readonly<Partial<Record<SessionRetainFacet, number>>>
    /** 0.3.0-rc.2: positive count of references keeping the event connection. */
    readonly connectionCount?: number
  }

  interface ISessions {
    /** 0.3.0-rc.2: create a Session running an Agent preset (blank reuse included). */
    create(opts?: {
      workspaceId?: import('@deepseek-ai/dsh-api-workspace-controller/client').WorkspaceId
      cwd?: string
      sessionId?: import('@deepseek-ai/dsh-session/types').SessionId
      agentPreset?: string
    }): Promise<import('@deepseek-ai/dsh-session/types').SessionId>
    /** 0.3.0-rc.2: fork with optional migration permission. */
    fork(opts: {
      sessionId: import('@deepseek-ai/dsh-session/types').SessionId
      allowMigration?: boolean
      atSeq?: number
      increaseTitle?: boolean
      onCreated?: (childId: import('@deepseek-ai/dsh-session/types').SessionId) => void
    }): Promise<import('@deepseek-ai/dsh-session/types').SessionId>
  }

  interface SessionProjectionMap {
    /** 0.3.0-rc.2 dsh-agent-preset-registry/types: preset the Session's log records, or null. */
    agentPreset: string | null
    /** 0.3.0-rc.2 dsh-agent-preset-registry/types: whether the preset can still change. */
    agentPresetSelectable: boolean
  }
}

/* ------------------------------------------------------------------ *
 * dsh-client-ui-conversation/client：0.3.0-rc.2 新增的草稿初始化接口
 * ------------------------------------------------------------------ */

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  /** Initial text for a target Session; attachments remain under their existing owner. */
  export interface DraftInitializationOptions {
    readonly prompt?: string
    readonly clearPreviousDraft?: boolean
    readonly whenDraftExists?: 'replace' | 'append' | 'keep'
  }

  export type DraftInitializationResult = 'applied' | 'preserved' | 'blocked'

  interface SessionInputResolver {
    requestDraftInitialization(
      binding: import('@deepseek-ai/dsh-api-session-controller/client').SessionBinding,
      options: DraftInitializationOptions,
    ): DraftInitializationResult
  }
}

/* ------------------------------------------------------------------ *
 * 0.3.0-rc.2 的 Slot 全局 hooks 与 locale 命名空间（ui-workspace / ui-session /
 * ui-context-menu / ui-sidebar 在 0.3.0 才有的合并）
 * ------------------------------------------------------------------ */

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface GlobalStandardProps {
    /** 0.3.0-rc.2 dsh-client-ui-context-menu/client: menu bindings for explicit objects. */
    useContextMenu: import('@deepseek-ai/dsh-client-ui-context-menu/client').UseContextMenu
    /** 0.3.0-rc.2 dsh-client-ui-context-menu/client: selector over the opener instance id. */
    useContextMenuOpener: import('@deepseek-ai/dsh-client-store').SnapshotSelectorHook<string | null>
    /** 0.3.0-rc.2 dsh-client-ui-session/client: session list and current selection. */
    useSessions: import('@deepseek-ai/dsh-client-store').SnapshotSelectorHook<
      import('@deepseek-ai/dsh-api-session-controller/client').SessionListState
    >
    /** 0.3.0-rc.2 dsh-client-ui-session/client: whether the Peer may call an action on a Session. */
    useSessionAccess: (sessionId: import('@deepseek-ai/dsh-session/types').SessionId, action: string) => boolean
    /** 0.3.0-rc.2 dsh-client-ui-sidebar/client: bind the occupant to the sidebar viewport scroller. */
    useSectionScroller: () => {
      readonly bindScrollerRef: (instance: HTMLElement | null) => void
    }
  }

  interface LocaleNamespaceMap {
    /** 0.3.0-rc.2 dsh-client-ui-workspace/client: workspace browser copy. */
    workspace: import('../browser/locales.ts').WorkspaceKey
    /** 0.3.0-rc.2 dsh-client-ui-context-menu/client: menu operation feedback. */
    contextMenu: 'failed' | 'back'
    /** 0.3.0-rc.2 dsh-client-locale: shared cross-feature vocabulary. */
    common:
      | 'ok' | 'cancel' | 'close' | 'copy' | 'copied'
      | 'codeBlock.title' | 'codeBlock.wrap' | 'codeBlock.unwrap'
      | 'copy.failed' | 'copy.value' | 'copy.json' | 'copy.path' | 'copy.prettyJson' | 'copy.compactJson' | 'copy.optionsHint'
      | 'retry' | 'loading' | 'load.failed' | 'submit' | 'submitting' | 'next' | 'previous' | 'skip'
      | 'delete' | 'edit' | 'save' | 'search' | 'more' | 'collapse' | 'expand' | 'back'
      | 'brand.localBuild' | 'workspace.defaultName' | 'unknown' | 'none' | 'truncated'
      | 'json.label' | 'markdown.footnotes' | 'markdown.truncatedCharacters'
      | 'number.thousand' | 'number.million'
  }

  interface SlotFactoryMap {
    /** 0.3.0-rc.2 dsh-client-ui-context-menu/client: shared ellipsis menu button. */
    'contextMenu.button': {
      scope: 'root'
      props: import('@deepseek-ai/dsh-client-ui-context-menu/client').ContextMenuButtonProps
      inject: {
        hooks: {
          opener: import('@deepseek-ai/dsh-client-ui-slots/client').HostObservable<string | null>
          registeredKinds: import('@deepseek-ai/dsh-client-ui-slots/client').HostObservable<readonly string[]>
        }
        toggle: (
          button: string,
          target: import('@deepseek-ai/dsh-client-ui-context-menu/client').ContextMenuTarget,
          point: { readonly x: number; readonly y: number },
        ) => void
      }
    }
  }
}

/* ------------------------------------------------------------------ *
 * 0.3.0-rc.2 dsh-agent-preset-registry/types 的 Remote 错误码（原 navigation.ts 读取，
 * 该文件 2026-12-23 起不再复制；声明保留）
 * ------------------------------------------------------------------ */

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'agent-preset/no-default': { readonly available: readonly string[] }
    'agent-preset/not-found': { readonly agentPreset: string; readonly available: readonly string[] }
    'agent-preset/invalid': { readonly agentPreset: string; readonly reason: string }
    'agent-preset/locked': { readonly sessionId: string; readonly agentPreset: string }
  }
}
