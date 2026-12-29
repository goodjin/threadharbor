import { expect } from 'vitest'
import css from '../../src/sidebar-fork/session-tree/browser/Rows.module.css'

/** The two icon signals coexist, but only the original one tints the row. */
export function expectRoleActivity(row: Element, own: boolean, descendants: boolean) {
  const icon = row.querySelector<HTMLElement>('[data-role-icon]')!
  expect(icon.getAttribute('data-icon-running')).toBe(own ? 'true' : null)
  expect(icon.classList.contains(css.iconRunning)).toBe(own)
  expect(icon.getAttribute('data-icon-descendant-running')).toBe(descendants ? 'true' : null)
  expect(icon.classList.contains(css.iconDescendantRunning)).toBe(descendants)
  expect(row.getAttribute('data-row-running')).toBe(own ? 'true' : null)
  return icon
}
