/**
 * Shared rendering of plugin-owned panel icons in navigation rows and menus.
 *
 * threadharbor fork: copied verbatim from the official `ui-sidebar` shell
 * (`@deepseek-ai/dsh-client-ui-sidebar` 0.3.0-rc.2, `src/client/PanelIcon.tsx`);
 * only the contract import moved to the sidecar package (type-only).
 */
import type { FactoryComponentPropsOf } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: pulls the `sidebar.panel.*` factory declarations this file renders through.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

/**
 * Render the icon registered for one panel at the caller's size and selection state.
 * @param props - Panel identity, icon presentation, and the authorized child renderer.
 * @returns The matching panel icon.
 */
export function PanelIcon({ id, size, active, renderSlot }: FactoryComponentPropsOf<'sidebar.panel.icon'>) {
  return renderSlot('sidebar.panellist', { size, active }, { only: id })
}

/**
 * Render the trailing content registered for one panel in its navigation row.
 * @param props - Panel identity, row state, and the authorized child renderer.
 * @returns The matching trailing content, or nothing without a registration.
 */
export function PanelTrailing({ id, wide, active, renderSlot }: FactoryComponentPropsOf<'sidebar.panel.trailing'>) {
  return renderSlot('sidebar.panellist.trailing', { wide, active }, { only: id })
}
