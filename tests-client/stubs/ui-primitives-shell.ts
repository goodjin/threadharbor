/**
 * A rendering stand-in for `@deepseek-ai/dsh-client-ui-primitives/client` for
 * the specs that mount the sidebar shell (`ForkSidebar` / `ForkLeading`).
 *
 * The real `/client` entry is a bundle written for the host's module table and
 * needs shared chunk files the npm package does not ship (see
 * helpers/host-client-module.ts), so it cannot run here. The shell's own
 * elements — the toggle, the panel rows, the More launcher, the unpin button —
 * sit inside the primitives' `Tooltip` and `Menu`, so a null-rendering stub
 * would take them along: this one renders the anchors and leaves the popups
 * out. Icons become marker elements, so a spec can tell which icon went where.
 *
 * Test-only — build and runtime resolve the real primitives.
 */
import { createElement, Fragment } from 'react'
import type { ReactNode } from 'react'

type AnchorProps = { children?: ReactNode; anchor?: ReactNode; open?: boolean }

/** Tooltip: the anchor only; the bubble is the primitive's own business. */
export function Tooltip({ children }: AnchorProps): ReactNode {
  return createElement(Fragment, null, children)
}

/** Menu: the anchor, and the rows while open (the primitive portals them). */
export function Menu({ anchor, open, children }: AnchorProps): ReactNode {
  return createElement(Fragment, null, anchor, open ? createElement('div', { 'data-menu-popup': '' }, children) : null)
}

/** One icon of the set the shell draws: a marker carrying the icon's name. */
const icon = (name: string) => ({ size, className }: { size?: number; className?: string }): ReactNode =>
  createElement('svg', { 'data-icon': name, width: size, height: size, className })

export const IconPanelLeftOutlineRegular = icon('panel-left')
export const IconAppsAddOutlineRegular = icon('apps-add')
export const IconPinFillRegular = icon('pin-fill')

let darwinDesktop = false
/** Whether the page is the macOS desktop app; a spec sets it per case. */
export function setDarwinDesktop(value: boolean): void { darwinDesktop = value }
export const isDarwinDesktop = (): boolean => darwinDesktop

/** Focus helpers of the focus-restore path: plain focus, never behind a modal here. */
export const focusWithoutRing = (target: HTMLElement): void => { target.focus() }
export const isBehindModal = (): boolean => false
export const useModalLayer = (): void => {}
