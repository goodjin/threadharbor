/**
 * Puts the forked sidebar shell (`ForkSidebar`) and the window-chrome controls
 * (`ForkLeading`) into the slots the official `ui-sidebar` row claims, under the
 * same names — `sidebar` with its seven holes, and `shell.leading`.
 *
 * Why registration lives here rather than inside the copied component: the
 * component must stay a copy (design doc §7.3/§14.5 — re-copy and re-apply the
 * rename when DSH moves), while registering is this repo's own business. The
 * official row is switched off in the profile overlay (`disabled: true`), and
 * this registration takes the empty seat.
 *
 * Rollback switch (design doc §7.4): `threadharbor.sidebarFork` is on by
 * default; setting it to `off` in localStorage makes this module register
 * nothing, so removing the overlay's `disabled: true` puts the official column
 * back. Both steps are needed — leaving this registration in place while
 * re-enabling the official row is a duplicate `sidebar` and fails at boot.
 *
 * Everything the shell renders inside its holes stays the official occupants':
 * `brand.mark` / `brand.name` / `toggle.badge` / `panellist` / `workspaces` /
 * `settings` / `footer.action`. The fork declares the holes and hands them the
 * same owner props upstream hands them; it draws no stand-in of its own.
 */
import { NAMESPACE } from '../locales.ts'
import { ForkLeading } from './ForkLeading.tsx'
import { ForkSidebar } from './ForkSidebar.tsx'

/**
 * The rollback switch's storage key. Read once per apply; the only value that
 * turns the fork off is `off` (anything else, including no value, keeps it on).
 */
export const SIDEBAR_FORK_STORAGE_KEY = 'threadharbor.sidebarFork'

/**
 * The seven holes the official `sidebar` registration declares
 * (`ui-sidebar/src/client/index.ts:79-87`, v0.2.0-rc.2). Names AND kinds are
 * part of the contract: an occupant registering into a hole that is not
 * declared here lands nowhere, and a list declared `single` (or vice versa)
 * makes the shell's `renderSlot` calls dispatch the wrong way.
 */
/**
 * Upstream's hook wiring for the section slots (`ui-sidebar` v0.2.2-rc.5).
 * The workspaces section asks for `sectionScroller`; with no `inject` it mounts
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

export const SIDEBAR_FORK_CHILDREN = {
  'sidebar.brand.mark': { kind: 'single', scope: 'root' },
  'sidebar.brand.name': { kind: 'single', scope: 'root' },
  'sidebar.toggle.badge': { kind: 'single', scope: 'root' },
  'sidebar.panellist.actions': { kind: 'list', scope: 'root' },
  'sidebar.panellist': { kind: 'list', scope: 'root' },
  'sidebar.workspaces': { kind: 'single', scope: 'root', inject: SIDEBAR_SECTION_INJECT },
  'sidebar.settings': { kind: 'single', scope: 'root' },
  'sidebar.footer.action': { kind: 'list', scope: 'root' },
  'sidebar.session.action': { kind: 'hoc', scope: 'root' },
} as const

/** One global panel list entry as the slot core hands it back. */
export type ForkSlotEntry = {
  options: {
    id?: string
    order?: number
    label?: unknown
  }
}

/** Row shape the shell reads out of the shortcut catalog. */
export type ForkShortcutRow = {
  id: string
  keys: readonly string[]
  aria?: string
}

/** Row shape the shell renders in the global panel list. */
export type ForkPanelMetadata = {
  id: string
  order: number
  label: string
}

/** Read-only observable the framework's selector hooks bind against. */
export type ForkSnapshot<T> = {
  getSnapshot(): T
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
}

/**
 * What the shell's callbacks and hooks read from the page's context. The entry
 * builds this from `ctx` so this module stays a plain function of what it is
 * given (and testable without a cordis context).
 */
export type ForkSidebarFace = {
  /** `ctx.get('uiWorkspace')` — owns the New Session action (official wiring). */
  workspaceNavigation?: { startSession(workspaceId?: string): void } | undefined
  /** `ctx.layout` — toggles the column and selects the main panel. */
  layout: { toggleSidebar(): void; selectPanel(id: string): void }
  /** `ctx.shortcuts?.catalog` — key hints; absent renders the controls without them. */
  shortcutCatalog?: ForkSnapshot<readonly ForkShortcutRow[]> | undefined
  /** `sidebar.panellist` reads: entries now, plus a subscribe that fires on change. */
  panellist: { entries(): readonly ForkSlotEntry[]; subscribe(listener: () => void): () => void }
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
 * Register the fork's `sidebar` (with its seven holes) and `shell.leading`.
 *
 * The inject callbacks are upstream's: New Session rides the workspace
 * service's shared action, the toggle goes through the layout service, panel
 * selection goes through the layout service too (with upstream's analytics
 * call), and the panel list/shortcut rows arrive as the framework's selector
 * hooks. The shell itself receives the wide flag and the expand request it
 * hands to `sidebar.workspaces`, so the official workspace browser keeps
 * working in the narrow rail.
 * @param slots - the page's slot registry face.
 * @param face - the services and slot reads the callbacks and hooks use.
 * @returns the registration outcome and a disposer that unregisters both seats.
 */
export function registerForkSidebar(slots: ForkSlotHost, face: ForkSidebarFace): ForkSidebarRegistration {
  const noop = (): void => {}
  if (registeredHosts.has(slots)) return { registered: false, dispose: noop }
  registeredHosts.add(slots)

  const panels = snapshotStore<readonly ForkPanelMetadata[]>([])
  // No shortcuts service means no key hints, not a broken column: the shell
  // renders when `newShortcut` is undefined, so an empty catalog degrades
  // exactly that far.
  const noShortcuts = snapshotStore<readonly ForkShortcutRow[]>([])
  const shortcuts = face.shortcutCatalog ?? noShortcuts

  const syncPanels = (): void => {
    const next = face.panellist.entries().map(({ options }) => {
      const id = typeof options.id === 'string' ? options.id : ''
      return { id, order: options.order ?? 0, label: resolveLabel(options.label) ?? id }
    }).filter(row => row.id !== '').sort((left, right) => left.order - right.order)
    const previous = panels.getSnapshot()
    if (previous.length === next.length && previous.every((panel, index) => {
      const candidate = next[index]!
      return panel.id === candidate.id && panel.order === candidate.order && panel.label === candidate.label
    })) return
    panels.set(next)
  }

  /** Upstream's inject face (`ui-sidebar/src/client/index.ts:65-75`). */
  const injectProps = (): {
    startSession: (workspaceId?: string) => void
    toggleSidebar: () => void
    selectPanel: (id: string) => void
    hooks: { panels: ForkSnapshot<readonly ForkPanelMetadata[]>; shortcuts: ForkSnapshot<readonly ForkShortcutRow[]> }
  } => ({
    startSession: workspaceId => { face.workspaceNavigation?.startSession(workspaceId) },
    toggleSidebar: () => { face.layout.toggleSidebar() },
    selectPanel: id => {
      if (id === 'plugins' || id === 'schedules') {
        face.analytics?.track?.('sidebar_menu_click', { menu_name: id === 'plugins' ? 'plugin' : 'cron' })
      }
      face.layout.selectPanel(id)
    },
    hooks: { panels, shortcuts },
  })

  const disposers: Array<() => void> = []
  /** Keep whatever an inject/register hands back, so dispose always unwinds. */
  const keep = (handle: unknown): void => {
    if (typeof handle === 'function') disposers.push(handle as () => void)
  }
  keep(slots.inject('sidebar', () => slots.register({
    name: 'sidebar',
    locale: NAMESPACE,
    children: SIDEBAR_FORK_CHILDREN,
    inject: injectProps,
  }, ForkSidebar)))
  keep(slots.inject('shell.leading', () => slots.register({
    name: 'shell.leading',
    locale: NAMESPACE,
    inject: injectProps,
  }, ForkLeading)))
  disposers.push(face.panellist.subscribe(syncPanels))
  const localeUnsubscribe = face.locale?.subscribe?.(syncPanels)
  if (typeof localeUnsubscribe === 'function') disposers.push(localeUnsubscribe as () => void)
  // The panel list is declared by the registration above; read it once here so
  // the first paint already has the rows (upstream calls syncPanels last too).
  syncPanels()

  face.log?.('sidebar fork: registered sidebar (7 holes) and shell.leading')
  return {
    registered: true,
    dispose: () => { for (const dispose of disposers.reverse()) dispose() },
  }
}
