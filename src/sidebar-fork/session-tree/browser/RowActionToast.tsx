/**
 * LOCAL MODIFICATIONS (threadharbor fork, based on @deepseek-ai/ui-workspace
 * 0.3.0-rc.2): toast slot renamed to threadharbor.sessionTree.toast with
 * its own content factory slot. Unrelated parts stay official-original.
 *
 * Dispatch the current notice without interpreting its business payload. The
 * browser region renders this component through `renderSlot()` (the copy's
 * own region slot, the same way the shell renders the panel); the keyed
 * presentation lives in the fork-owned overlay entry registered by
 * `toast/register.ts`.
 *
 * @param props - Current notice, dismissal, and the declared keyed renderer.
 * @returns The selected notice presentation, or nothing.
 */
import type { RowToastProps } from './contract/slots.ts'
import type {} from './contract/toast.ts'

export function RowActionToast({ useToast, dismissToast, renderSlot }: RowToastProps) {
  const notice = useToast(current => current)
  if (notice === null) return null
  return renderSlot('threadharbor.sessionTree.toast', { ...notice, dismissToast }, { entryKey: notice.kind })
}
