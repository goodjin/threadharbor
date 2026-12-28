/**
 * Puts the forked sidebar shell (`ForkSidebar`) and the window-chrome controls
 * (`ForkLeading`) into the slots the official `ui-sidebar` row claims, under the
 * same names — `sidebar` with its holes and its two panel factories, and
 * `shell.leading`.
 *
 * Why registration lives here rather than inside the copied component: the
 * component must stay a copy (design doc §7.3/§14.5 — re-copy and re-apply the
 * rename when DSH moves), while registering is this repo's own business. The
 * official row is switched off in the bundle patch (`cordis.patch.yml`,
 * `disabled: true`), and this registration takes the empty seat.
 *
 * Rollback switch (design doc §7.4): `threadharbor.sidebarFork` is on by
 * default; setting it to `off` in localStorage makes this module register
 * nothing, so removing the patch's `disabled: true` puts the official column
 * back. Both steps are needed — leaving this registration in place while
 * re-enabling the official row is a duplicate `sidebar` and fails at boot.
 *
 * The shell keeps the official hole declarations and render positions. The
 * brand and New Session occupants are intentionally not rendered; the four
 * full-page panel entries are filtered out and exposed from the right sidebar.
 * The injected face is the official contract's (`SidebarRootInjected` of
 * 0.3.0-rc.2): the panel list, key hints, pin state and More-menu presence
 * arrive as the framework's selector hooks, exactly as upstream wires them.
 */
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { ShortcutCatalogEntry } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { SidebarPanelMetadata, SidebarRootInjected } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { NAMESPACE } from '../locales.ts'
import { ForkLeading } from './ForkLeading.tsx'
import { ForkSidebar } from './ForkSidebar.tsx'
import { PanelIcon, PanelTrailing } from './PanelIcon.tsx'
import { createPanelPins } from './panel-pins.ts'

/**
 * The rollback switch's storage key. Read once per apply; the only value that
 * turns the fork off is `off` (anything else, including no value, keeps it on).
 */
export const SIDEBAR_FORK_STORAGE_KEY = 'threadharbor.sidebarFork'

/**
 * Upstream's hook wiring for the section slots (`ui-sidebar` 0.3.0-rc.2).
 * The browsing section asks for `sectionScroller`; with no `inject` it mounts
 * nothing, so the session list silently disappears.
 */
const SIDEBAR_SECTION_INJECT = {
  hooks: {
    sectionScroller: (
      _standard: unknown,
      { useSectionScroller }: { useSectionScroller: unknown },
    ) => useSectionScroller,
  },
} as const

/**
 * The holes the official `sidebar` registration declares. Names AND kinds
 * are part of the contract: occupants registering into an undeclared hole land
 * nowhere, and the wrong kind dispatches `renderSlot` incorrectly.
 *
 * Two differences from upstream's list, both this fork's design:
 * - `sidebar.panellist` is not declared here but by the icon factory
 *   (`SIDEBAR_FORK_FACTORIES`), as in upstream 0.3.0-rc.2;
 * - the session-tree browser (the copied official ui-workspace) renders in
 *   `threadharbor.sidebar.sessionTree` instead of the official
 *   `sidebar.workspaces` hole: by not declaring the official hole, the
 *   official workspace browser never registers and waits silently. The section
 *   scroller hook rides the same inject the official workspaces section used.
 */
export const SIDEBAR_FORK_CHILDREN = {
  'sidebar.brand.mark': { kind: 'single', scope: 'root' },
  'sidebar.brand.name': { kind: 'single', scope: 'root' },
  'sidebar.toggle.badge': { kind: 'single', scope: 'root' },
  'sidebar.panellist.actions': { kind: 'list', scope: 'root' },
  'threadharbor.sidebar.sessionTree': { kind: 'single', scope: 'root', inject: SIDEBAR_SECTION_INJECT },
  'sidebar.settings': { kind: 'single', scope: 'root' },
  'sidebar.footer.action': { kind: 'list', scope: 'root' },
  'sidebar.session.action': { kind: 'hoc', scope: 'root' },
} as const

/**
 * The two factories the official `sidebar` registration registers
 * (upstream 0.3.0-rc.2, `ui-sidebar/src/client/index.ts`). Each declares its
 * own hole: a panel's icon (`sidebar.panellist`, one list entry per panel)
 * and its trailing content (`sidebar.panellist.trailing`). Other packages
 * reuse them by name — the More menu's rows render `sidebar.panel.icon` too —
 * so the names are contract, like the holes above.
 */
export const SIDEBAR_FORK_FACTORIES = [
  {
    name: 'sidebar.panel.icon',
    scope: 'root',
    inline: true as const,
    children: { 'sidebar.panellist': { kind: 'list', scope: 'root' } },
    component: PanelIcon,
  },
  {
    name: 'sidebar.panel.trailing',
    scope: 'root',
    inline: true as const,
    children: { 'sidebar.panellist.trailing': { kind: 'list', scope: 'root', inline: true as const } },
    component: PanelTrailing,
  },
] as const

/** Full-page panels moved from the left column to right-sidebar guide entries. */
export const RIGHT_SIDEBAR_PANEL_IDS = new Set([
  'plugins',
  'schedules',
  'dsh-context',
  'threadharbor-pairing',
])

/** One list slot entry as the slot core hands it back. */
export type ForkSlotEntry = {
  options: {
    id?: string
    order?: number
    label?: unknown
  }
}

/** Row shape the shell reads out of the shortcut catalog: the official catalog entry. */
export type ForkShortcutRow = ShortcutCatalogEntry

/** Row shape the shell renders in the global panel list: the official panel metadata. */
export type ForkPanelMetadata = SidebarPanelMetadata

/** Read-only observable the framework's selector hooks bind against. */
export type ForkSnapshot<T> = {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

/** One list slot's reads: entries now, plus a subscribe that fires on change. */
export type ForkSlotReads = {
  entries(): readonly unknown[]
  subscribe(listener: () => void): () => void
}

/** The slot face this module registers through; the real `ctx.slots` satisfies it. */
export type ForkSlotHost = {
  inject(key: string, callback: () => (() => void) | void): unknown
  register(options: {
    name: string
    locale?: string
    children?: Record<string, { kind: string; scope: string; inject?: unknown }>
    inject?: () => unknown
  }, component: unknown): () => void
  registerFactory(options: {
    name: string
    scope: string
    inline?: true
    children: Record<string, { kind: string; scope: string; inline?: true }>
  }, component: unknown): () => void
}

/**
 * What the shell's callbacks and hooks read from the page's context. The entry
 * builds this from `ctx` so this module stays a plain function of what it is
 * given (and testable without a cordis context).
 */
export type ForkSidebarFace = {
  /** `ctx.get('uiWorkspace')` — owns the New Session action (official wiring; the fork's shell draws no such control). */
  workspaceNavigation?: { openBot?(id: string): void; startSession(workspaceId?: string): void } | undefined
  /** `ctx.layout` — toggles the column and selects the main panel. */
  layout: { toggleSidebar(): void; selectPanel(id: string): void }
  /** `ctx.shortcuts?.catalog` — key hints; absent renders the controls without them. */
  shortcutCatalog?: ForkSnapshot<readonly ForkShortcutRow[]> | undefined
  /** `sidebar.panellist` reads: the panel rows' registrations. */
  panellist: { entries(): readonly ForkSlotEntry[]; subscribe(listener: () => void): () => void }
  /** `sidebar.panellist.actions` reads: while it has registrations, the shell shows the More menu. */
  panellistActions: ForkSlotReads
  /** `ctx.locale.subscribe` — panel labels are thunks, re-read on a language switch. */
  locale?: { subscribe?(listener: () => void): unknown } | undefined
  /** Optional product analytics, called exactly where the official shell calls it. */
  analytics?: { track?(name: string, props?: Record<string, unknown>): void } | undefined
  /** One line per registration outcome; the entry routes it to the plugin log. */
  log?: (message: string) => void
}

/** What a registration attempt produced. */
export type ForkSidebarRegistration = {
  /** False when the switch is off or this host was already wired (HMR). */
  registered: boolean
  dispose(): void
}

/**
 * Whether the fork should take the `sidebar` seat.
 * @param storage - the page's localStorage; absent (or unreadable) counts as on,
 *   because the switch is on by default and a storage failure must not decide it.
 * @returns true unless the key holds exactly `off`.
 */
export function forkSidebarEnabled(storage?: { getItem(key: string): string | null }): boolean {
  let raw: string | null = null
  try {
    raw = (storage ?? window.localStorage).getItem(SIDEBAR_FORK_STORAGE_KEY)
  } catch {
    raw = null
  }
  return raw !== 'off'
}

/** A minimal snapshot store: the framework's hooks need getSnapshot + subscribe. */
function snapshotStore<T>(initial: T): ForkSnapshot<T> & { set(next: T): void } {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set(next) {
      value = next
      for (const listener of listeners) listener()
    },
  }
}

/** Slot labels are strings or thunks (re-read per render for locale switching). */
function resolveLabel(label: unknown): string | undefined {
  if (typeof label === 'string') return label
  if (typeof label === 'function') return String((label as () => string)())
  return undefined
}

const registeredHosts = new WeakSet<ForkSlotHost>()

/**
 * Register the fork's `sidebar` (its holes and the two panel factories) and
 * `shell.leading`.
 *
 * The inject callbacks are upstream's (`SidebarRootInjected`): the toggle and
 * panel selection go through the layout service, panel clicks are reported to
 * product analytics exactly where the official shell reports them, pin state
 * is the official in-memory pin list, and the panel list, More-menu presence
 * and shortcut rows arrive as the framework's selector hooks. New Session
 * rides the workspace service's shared action as upstream, though the fork's
 * shell draws no control for it. The shell itself receives the wide flag and
 * the expand request it hands to the browsing region.
 * @param slots - the page's slot registry face.
 * @param face - the services and slot reads the callbacks and hooks use.
 * @returns the registration outcome and a disposer that unregisters everything.
 */
export function registerForkSidebar(slots: ForkSlotHost, face: ForkSidebarFace): ForkSidebarRegistration {
  const noop = (): void => {}
  if (registeredHosts.has(slots)) return { registered: false, dispose: noop }
  registeredHosts.add(slots)

  const panels = snapshotStore<readonly ForkPanelMetadata[]>([])
  // No shortcuts service means no key hints, not a broken column: the shell
  // renders without key hints, so an empty catalog degrades exactly that far.
  const noShortcuts = snapshotStore<readonly ForkShortcutRow[]>([])
  const shortcuts = face.shortcutCatalog ?? noShortcuts

  const syncPanels = (): void => {
    const next = face.panellist.entries().flatMap(({ options }): readonly ForkPanelMetadata[] => {
      // The list registration requires an id; StoredEntry erases the slot kind
      // (upstream casts the same way). The four right-sidebar entries never
      // reach the left column, whatever their order.
      const id = options.id
      if (typeof id !== 'string' || id === '' || RIGHT_SIDEBAR_PANEL_IDS.has(id)) return []
      return [{ id: id as MainPanelId, order: options.order ?? 0, label: resolveLabel(options.label) ?? id }]
    }).sort((left, right) => left.order - right.order)
    const previous = panels.getSnapshot()
    if (previous.length === next.length && previous.every((panel, index) => {
      const candidate = next[index]!
      return panel.id === candidate.id && panel.order === candidate.order && panel.label === candidate.label
    })) return
    panels.set(next)
  }

  const panelPins = createPanelPins()
  const entryActions = {
    getSnapshot: () => face.panellistActions.entries().length > 0,
    subscribe: (listener: () => void) => face.panellistActions.subscribe(listener),
  }

  /** Upstream's inject face (`ui-sidebar/src/client/index.ts`, 0.3.0-rc.2). */
  const injectProps = (): SidebarRootInjected & { openBot?: (id: string) => void } => ({
    ...(face.workspaceNavigation?.openBot ? { openBot: face.workspaceNavigation.openBot } : {}),
    startSession: workspaceId => { face.workspaceNavigation?.startSession(workspaceId) },
    toggleSidebar: () => { face.layout.toggleSidebar() },
    selectPanel: id => { face.layout.selectPanel(id) },
    setPinned: panelPins.setPinned,
    trackEntryClick: attributes => { face.analytics?.track?.('sidebar_menu_click', attributes) },
    hooks: { panels, shortcuts, entryPins: panelPins.unpinned, entryActions },
  })

  const disposers: Array<() => void> = []
  /** Keep whatever an inject/register hands back, so dispose always unwinds. */
  const keep = (handle: unknown): void => {
    if (typeof handle === 'function') disposers.push(handle as () => void)
  }
  // The factories and the shell register under one `sidebar` scope, as
  // upstream does, so they come and go together.
  keep(slots.inject('sidebar', () => {
    const scope: Array<() => void> = []
    const keepHere = (handle: unknown): void => {
      if (typeof handle === 'function') scope.push(handle as () => void)
    }
    for (const { name, scope: factoryScope, inline, children, component } of SIDEBAR_FORK_FACTORIES) {
      keepHere(slots.registerFactory({ name, scope: factoryScope, inline, children }, component))
    }
    keepHere(slots.register({
      name: 'sidebar',
      locale: NAMESPACE,
      children: SIDEBAR_FORK_CHILDREN,
      inject: injectProps,
    }, ForkSidebar))
    return () => { for (const dispose of scope.reverse()) dispose() }
  }))
  keep(slots.inject('shell.leading', () => slots.register({
    name: 'shell.leading',
    locale: NAMESPACE,
    inject: injectProps,
  }, ForkLeading)))
  disposers.push(face.panellist.subscribe(syncPanels))
  disposers.push(face.panellistActions.subscribe(syncPanels))
  const localeUnsubscribe = face.locale?.subscribe?.(syncPanels)
  if (typeof localeUnsubscribe === 'function') disposers.push(localeUnsubscribe as () => void)
  // The panel list is declared by the registrations above; read it once here so
  // the first paint already has the rows (upstream calls syncPanels last too).
  syncPanels()

  face.log?.('sidebar fork: registered sidebar (8 holes + sidebar.panel.icon / sidebar.panel.trailing) and shell.leading')
  return {
    registered: true,
    dispose: () => { for (const dispose of disposers.reverse()) dispose() },
  }
}
