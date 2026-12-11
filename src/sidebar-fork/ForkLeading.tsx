/**
 * Fork of DSH's window-chrome controls for the fully hidden sidebar
 * (the frame's `shell.leading` seat).
 *
 * Source: `@deepseek-ai/dsh-client-ui-sidebar` 0.2.0-rc.2,
 * `packages/client/ui-sidebar/src/client/HeaderLeadingControls.tsx`
 * (reference checkout under `reference/deepseek-harness/packages/client/ui-sidebar/`).
 * Only the component name and the stylesheet name changed; the two controls,
 * their injected actions and the slot name are upstream's. The seat exists
 * because macOS desktop hides the collapsed column entirely, so the official
 * sidebar registers this occupant in the same `apply` — the fork must register
 * it too, or the controls disappear with the row that owned them.
 */
import {
  IconNewChatOutlineRegular, IconPanelLeftOutlineRegular, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: pulls the frame's shell.leading slot declaration.
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
// Type-only, from the sidecar package (0.2.0-rc.2, `src/client/contract/slots.ts`):
// the injected face is the shell's, unchanged.
import type { SidebarRootInjected } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { RuntimeT } from '../locales.ts'
import css from './ForkLeading.module.css'

/**
 * Full props of the shell.leading occupant: upstream's, with `t` reading this
 * plugin's own dictionary instead of the sidecar's `sidebar` namespace.
 */
export type ForkLeadingProps =
  PropsRuntime<'shell.leading'>
  & InjectFace<SidebarRootInjected>
  & { t: RuntimeT }

/**
 * Sidebar-open and New Session controls in the frame's window-chrome seat.
 * On macOS desktop a collapsed sidebar hides entirely (no rail), taking both
 * controls off screen; this occupant puts them back beside the traffic
 * lights. The frame mounts the seat only in that state and owns its
 * placement, so the occupant renders unconditionally.
 * @param props - Injected sidebar actions plus the fork's translate seat.
 * @returns the two window-chrome controls.
 */
export function ForkLeading({ toggleSidebar, startSession, useShortcuts, t }: ForkLeadingProps) {
  const shortcut = useShortcuts(rows => rows.find(row => row.id === 'sidebar.left.toggle'))
  const newShortcut = useShortcuts(rows => rows.find(row => row.id === 'session.new'))
  return (
    <div className={css.controls}>
      <Tooltip label={t('toggle.open')} shortcutKeys={shortcut?.keys} delayMs={500}>
        <button
          type="button"
          className={css.iconButton}
          aria-label={t('toggle.open')}
          aria-keyshortcuts={shortcut?.aria}
          onClick={() => { toggleSidebar() }}
        >
          <IconPanelLeftOutlineRegular size={16} />
        </button>
      </Tooltip>
      <Tooltip label={t('session.new.label')} shortcutKeys={newShortcut?.keys} delayMs={500}>
        <button
          type="button"
          className={css.iconButton}
          aria-label={t('session.new.label')}
          aria-keyshortcuts={newShortcut?.aria}
          onClick={() => { startSession() }}
        >
          <IconNewChatOutlineRegular size={16} />
        </button>
      </Tooltip>
    </div>
  )
}
