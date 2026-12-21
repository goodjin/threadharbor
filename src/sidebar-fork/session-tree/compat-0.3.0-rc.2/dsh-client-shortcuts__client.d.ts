/**
 * 编译期兼容声明：@deepseek-ai/dsh-client-shortcuts@0.3.0-rc.2 的 `/client` 入口。
 * 0.2.0-rc.2 的 node_modules 里没有这个包（桌面版宿主包，通过 dsh-web-app bundle 提供）。
 * 来源：src/client/index.ts、src/binding.ts、src/client/index.ts。
 * 升级 threadharbor 的 @deepseek-ai/* 依赖到 0.3.0-rc.2 后删除本文件。
 */
declare module '@deepseek-ai/dsh-client-shortcuts/client' {
  import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'

  /**
   * Branded command id. The real 0.3.0-rc.2 type is Branded<'ShortcutCommandId'>
   * (an opaque branded string); it is declared here as a branded string shape
   * so the copy's literal-id registrations (`'session.toggleRead' as
   * ShortcutCommandId`) stay type-safe and the catalog entry `id` fields match.
   */
  export type ShortcutCommandId = string & { readonly __shortcutCommandId: true }
  export type ShortcutPlatform = 'macos' | 'windows' | 'linux'
  export type ShortcutRuntime = 'desktop' | 'web'
  export type ShortcutProfile = `${ShortcutRuntime}:${ShortcutPlatform}`
  export type ShortcutModifier = 'primary' | 'control' | 'alt' | 'shift' | 'meta'
  export type ShortcutRegion = 'page' | 'editable' | 'terminal'

  export interface ShortcutBinding {
    readonly code: string
    readonly secondCode?: string
    readonly modifiers: readonly ShortcutModifier[]
  }

  export interface NormalizedBinding {
    readonly code: string
    readonly secondCode?: string
    readonly modifiers: readonly ('control' | 'alt' | 'shift' | 'meta')[]
  }

  export interface ShortcutContext {
    readonly source?: 'keyboard' | 'menu' | 'iframe' | 'webview'
    readonly region: ShortcutRegion
    readonly modal: string | null
    readonly target: Element | null
  }

  export type ShortcutResolution =
    | { status: 'handled'; run(): void }
    | { status: 'blocked'; reason: string }
    | { status: 'pass' }

  /** One command's labels, defaults, input ownership, and target resolver. */
  export interface ShortcutCommand {
    readonly id: ShortcutCommandId
    readonly label: () => string
    readonly aliases: readonly string[]
    readonly defaults: Readonly<Partial<Record<ShortcutProfile, ShortcutBinding>>>
    readonly regions: readonly ShortcutRegion[]
    readonly modals: readonly string[]
    resolve(context: ShortcutContext): ShortcutResolution
  }

  /** JSON-compatible catalog row, shared by reference, tooltips, and controls. */
  export interface ShortcutCatalogEntry {
    readonly id: ShortcutCommandId
    readonly label: string
    readonly aliases: readonly string[]
    readonly keys: readonly string[]
    readonly aria: string | undefined
    readonly binding: NormalizedBinding | null
    readonly modified: boolean
    readonly conflicts: readonly ShortcutCommandId[]
    readonly issue: unknown
  }

  /** Feature-facing keyboard registry (the subset the browser copy reads/uses). */
  export interface Shortcuts {
    readonly runtime: ShortcutRuntime
    readonly platform: ShortcutPlatform
    readonly catalog: ObservableSnapshot<readonly ShortcutCatalogEntry[]>
    readonly config: ObservableSnapshot<unknown>
    readonly fixedCatalog: ObservableSnapshot<readonly unknown[]>
    readonly stopSequenceMs: number
    register(command: ShortcutCommand): () => void
  }
}
