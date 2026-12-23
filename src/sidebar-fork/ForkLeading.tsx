/**
 * Fork of DSH's window-chrome controls for the fully hidden sidebar
 * (the frame's `shell.leading` seat).
 *
 * Source: `@deepseek-ai/dsh-client-ui-sidebar` 0.3.0-rc.2,
 * `src/client/HeaderLeadingControls.tsx` (the published package ships its
 * sources).
 * Only the component name and the stylesheet name changed; the slot name and
 * toggle action are upstream's, and so is the `data-sidebar-opener` mark the
 * drawer's focus restore looks for. The New Session control is intentionally
 * omitted (user decision 2026-12-18), together with the `session/create`
 * access check and the key hint that served only it.
 * The seat exists because macOS desktop hides the collapsed column entirely
 * and a narrow viewport turns it into a drawer, so the official sidebar
 * registers this occupant in the same `apply` — the fork must register it
 * too, or the controls disappear with the row that owned them.
 */
import { IconPanelLeftOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: pulls the frame's shell.leading slot declaration.
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
// Type-only, from the sidecar package: the injected face is the shell's, unchanged.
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
 * Sidebar-open control in the frame's window-chrome seat. On macOS desktop a
 * collapsed sidebar hides entirely (no rail), taking the toggle off screen;
 * this occupant puts it back beside the traffic lights. The frame mounts the
 * seat only in that state and owns its placement, so it renders unconditionally.
 * @param props - Injected sidebar actions plus the fork's translate seat.
 * @returns the window-chrome toggle.
 */
export function ForkLeading({ toggleSidebar, useShortcuts, t }: ForkLeadingProps) {
  const shortcut = useShortcuts(rows => rows.find(row => row.id === 'sidebar.left.toggle'))
  return (
    <div className={css.controls}>
      <Tooltip label={t('toggle.open')} shortcutKeys={shortcut?.keys} delayMs={500}>
        <button
          data-sidebar-opener
          type="button"
          className={css.iconButton}
          aria-label={t('toggle.open')}
          aria-keyshortcuts={shortcut?.aria}
          onClick={() => { toggleSidebar() }}
        >
          <IconPanelLeftOutlineRegular size={16} />
        </button>
      </Tooltip>
    </div>
  )
}
