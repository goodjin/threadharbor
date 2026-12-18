/**
 * ThreadHarbor's entries in the host's right-Sidebar guide.
 *
 * Three of the four panels that left the left column are whole-page panels the
 * host's main area owns: context insights (`dsh-context`), plugins
 * (`plugins`) and scheduled tasks (`schedules`). Their guide capsule therefore
 * opens a one-shot page in the right Sidebar: the page selects the main panel
 * and hands the column back to the guide, so the page shows in the main area
 * while the guide stays the doorway. Nothing here redraws those pages — the
 * capsule only names a panel key, and the host's own package draws the page.
 *
 * The fourth entry, mobile pairing, draws inside the right Sidebar itself and
 * lives with its panel in `pairing-panel.ts`.
 *
 * The two-stage registration is the host's own: the type into the tab-type
 * registry (which is what puts the capsule on the guide page), the body into
 * the keyed `sidebar.right.pane.tab` seat under that type's `id`.
 */

import { useEffect, useRef } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: the host's tab-type definition and the slot table that declares
// `sidebar.right.pane.tab`. The import also merges the slot map, so a wrong
// slot name or key is a compile error rather than a blank column.
import type { SidebarRightTabDefinition } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { ClientLocaleKey, RuntimeT } from './locales.ts'

/** The guide page's kind in the host's right Sidebar. */
export const GUIDE_TAB_KIND = 'guide'

/** The tab-type registry's narrow registration face. */
export type RightSidebarTabRegistry = {
  register(definition: SidebarRightTabDefinition): () => void
}

/** The slots needed to register keyed right-Sidebar bodies. */
export type RightSidebarEntrySlots = {
  inject(key: string, callback: () => (() => void) | void): unknown
  register(options: {
    name: string
    key: string
    locale?: string
    inject?: () => unknown
  }, component: unknown): () => void
}

/** Everything the guide entries need from the client context. */
export type RightSidebarEntriesFace = {
  slots: RightSidebarEntrySlots
  sidebarRightTabs: RightSidebarTabRegistry
  /** Selects a main-area panel; the host's layout service owns it. */
  selectPanel(id: string): void
  /** Says why an entry did not open. */
  log?: (message: string) => void
  t: RuntimeT
}

/** One guide capsule and the main panel it opens. */
type GuideEntry = {
  /** The registration identity: the type's id and the body's seat key. */
  readonly id: string
  /** The type discriminator `openTab` names. */
  readonly kind: string
  /** The main-area panel this entry opens. */
  readonly panelId: string
  /** Position among every registered type's guide entries. */
  readonly order: number
  /** The dictionary keys for the capsule's title and description. */
  readonly title: ClientLocaleKey
  readonly description: ClientLocaleKey
}

/** Stable identities; these keys pair each registry definition with its body. */
const GUIDE_ENTRIES: readonly GuideEntry[] = [
  {
    id: '@goodjin2/dsh-threadharbor/right-context',
    kind: 'threadharborContextOverview',
    panelId: 'dsh-context',
    order: 110,
    title: 'rightSidebar.context',
    description: 'rightSidebar.context.description',
  },
  {
    id: '@goodjin2/dsh-threadharbor/right-plugins',
    kind: 'threadharborPlugins',
    panelId: 'plugins',
    order: 120,
    title: 'rightSidebar.plugins',
    description: 'rightSidebar.plugins.description',
  },
  {
    id: '@goodjin2/dsh-threadharbor/right-schedules',
    kind: 'threadharborSchedules',
    panelId: 'schedules',
    order: 130,
    title: 'rightSidebar.schedules',
    description: 'rightSidebar.schedules.description',
  },
]

/** The redirect page's props: the seat's own share plus the panel it opens. */
export type MainPanelRedirectProps = PropsRuntime<'sidebar.right.pane.tab'> & {
  readonly panelId: string
  readonly selectPanel: (id: string) => void
  /** Says why the entry did not open, when it could not. */
  readonly log?: (message: string) => void
}

/**
 * Open an existing main panel once, then hand the column back to the guide.
 *
 * The guide is a doorway rather than a page: picking a capsule replaces the
 * guide tab with the page it opens. This page exists only to name the main
 * panel, so it selects it and reopens the guide in its own place. The ref
 * keeps React's effect replay from opening the panel twice.
 *
 * Both steps can fail: `layout.selectPanel` throws when the main key is not
 * registered (the plugin is missing, disabled, or registered later), and the
 * guide type may be absent. An exception inside the effect would freeze the
 * page, so either failure closes this tab and says why; nothing escapes.
 * @param props - the seat's share plus the panel key, the panel selector and a log.
 * @returns nothing; the page draws no content of its own.
 */
export function MainPanelRedirect({ panelId, selectPanel, useTabInfo, log }: MainPanelRedirectProps): null {
  const { tab } = useTabInfo()
  const opened = useRef(false)
  useEffect(() => {
    if (opened.current) return
    opened.current = true
    try {
      selectPanel(panelId)
      tab.actions.openTab(GUIDE_TAB_KIND, { replaceTab: true })
    } catch (error) {
      log?.(`right sidebar entry "${panelId}": ${messageOf(error)}`)
      try {
        tab.actions.close()
      } catch {
        // Even closing fails: leave the tab as it is rather than throw again.
      }
    }
  }, [log, panelId, selectPanel, tab])
  return null
}

/** The failure text for the log; an error without a message still says something. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Register the three guide capsules and their one-shot bodies.
 * @param face - host slots, right-tab registry, panel navigation and copy.
 * @returns a disposer that removes every registration.
 */
export function registerRightSidebarEntries(face: RightSidebarEntriesFace): () => void {
  const disposers: Array<() => void> = []
  for (const entry of GUIDE_ENTRIES) {
    disposers.push(face.sidebarRightTabs.register({
      id: entry.id,
      kind: entry.kind,
      priority: 'extension',
      title: () => face.t(entry.title),
      guide: [{
        id: entry.id,
        order: entry.order,
        title: () => face.t(entry.title),
        description: () => face.t(entry.description),
      }],
    }))
    const body = face.slots.inject('sidebar.right.pane.tab', () => face.slots.register(
      {
        name: 'sidebar.right.pane.tab',
        key: entry.id,
        inject: () => ({ panelId: entry.panelId, selectPanel: face.selectPanel, log: face.log }),
      },
      MainPanelRedirect,
    ))
    if (typeof body === 'function') disposers.push(body as () => void)
  }
  return () => { for (const dispose of disposers.reverse()) dispose() }
}
