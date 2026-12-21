/**
 * A Modal-rendering stand-in for the two shell.overlay dialog specs
 * (session-tree-overlay.spec.ts).
 *
 * The dialog components render their title / footer buttons INSIDE the
 * `<Modal>` primitive (the stub in ui-primitives-client.ts returns null for
 * every component, so those specs — which only assert on logic / store wiring,
 * never on the styled surface — see nothing). This variant renders `<Modal>`'s
 * children and a plain button per footer entry, so the dialog's real DOM (its
 * title text and its confirm/cancel buttons) appears and the specs can click
 * them. `Button` renders a real `<button>` carrying its children as text.
 *
 * Same contract as the other stub: every export the copy imports is present,
 * nothing styled. Test-only — build/runtime resolve the real primitives.
 */

import * as React from 'react'

/** A real button carrying its children as text, so the specs can find it. */
export const Button = ({ children, disabled, onClick }: {
  children?: React.ReactNode
  disabled?: boolean
  onClick?: () => void
}) => React.createElement('button', { type: 'button', disabled, onClick }, children)

/** Render title/description/footer so the dialog's actual content appears. */
export const Modal = ({ title, description, footer, children }: {
  title?: React.ReactNode
  description?: React.ReactNode
  footer?: React.ReactNode
  children?: React.ReactNode
}) => React.createElement('div', null,
  title !== undefined ? React.createElement('h2', null, title) : null,
  description !== undefined ? React.createElement('p', null, description) : null,
  children,
  footer,
)

/** Presence-only exports the copy also pulls from the package. */
export const StateDot = (): null => null
export const Tooltip = (): null => null
export const HoverCard = (): null => null
export const Menu = (): null => null
