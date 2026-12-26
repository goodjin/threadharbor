/**
 * Rendering stand-in for `@deepseek-ai/dsh-client-ui-primitives/client` for
 * specs that mount the full copied `WorkspaceBrowser` (design §8: real
 * browser mount with real-shaped data).
 *
 * Unlike ui-primitives-client.ts (every component returns null) this variant
 * keeps the DOM structure the browser's rows depend on: AnimatedRows /
 * HoverCardGroup / Tooltip render their children, HoverCard renders its anchor,
 * Menu renders its anchor, MarqueeText is a forwardRef span, and StateDot
 * carries its state as a data attribute. Icons stay null. Test-only — build
 * and runtime resolve the real primitives.
 */

import * as React from 'react'
import type * as ReactNS from 'react'

type NothingProps = Record<string, unknown>

const nothing = (): null => null

export const Button = ({ children, ...rest }: NothingProps & { children?: ReactNS.ReactNode }) =>
  React.createElement('button', { type: 'button', ...rest }, children as ReactNS.ReactNode)

/** The modal layer only shows while open; the browser tests never open one. */
export function Modal({ open, children }: NothingProps & { open?: boolean; children?: ReactNS.ReactNode }) {
  return open === true ? React.createElement('div', { role: 'dialog' }, children as ReactNS.ReactNode) : null
}

/** Menu: render the anchor control; the popup items stay out of the DOM. */
export function Menu({ anchor }: NothingProps & { anchor?: ReactNS.ReactNode }) {
  return React.createElement(React.Fragment, null, anchor as ReactNS.ReactNode)
}

/** Tooltip: render its trigger child directly. */
export function Tooltip({ children }: NothingProps & { children?: ReactNS.ReactNode }) {
  return React.createElement(React.Fragment, null, children as ReactNS.ReactNode)
}

/** State dot: carries the state and size so tests can assert running vs idle
 *  and the enlarged parent-row dot (§4.7 v7). */
export function StateDot({ state, size }: { state?: string; size?: number } & NothingProps) {
  return React.createElement('span', {
    'data-state-dot': state ?? 'idle',
    ...(size === undefined ? {} : { 'data-state-dot-size': String(size) }),
  })
}

/** Same selector the official primitives export (dialog + menu popups). */
export const modalSelector = '[role="dialog"][aria-modal="true"], [data-menu-popup], [role="menu"]'

export function HoverCardGroup({ children, className }: NothingProps & { children?: ReactNS.ReactNode; className?: string }) {
  return React.createElement('div', { className }, children as ReactNS.ReactNode)
}

export function HoverCard({ anchor }: { anchor?: ReactNS.ReactNode } & NothingProps) {
  return React.createElement(React.Fragment, null, anchor as ReactNS.ReactNode)
}

/** AnimatedRows renders its children (the rows themselves). */
export function AnimatedRows({ children, className, role, label }: NothingProps & {
  children?: ReactNS.ReactNode
  className?: string
  role?: string
  label?: string
}) {
  return React.createElement('div', { className, role, 'aria-label': label }, children as ReactNS.ReactNode)
}

export const IconArchiveOutlineRegular = nothing
export const IconArchiveCheckOutlineRegular = nothing
export const IconArchiveOffOutlineRegular = nothing
export const IconChevronsUpDownOutlineRegular = nothing
export const IconClockOutlineRegular = nothing
export const IconCloseFillRegular = nothing
export const IconFlatListOutlineRegular = nothing
export const IconFolderCloseRegular = nothing
export const IconFolderOpenRegular = nothing
export const IconCodeOutlineRegular = nothing
export const IconTerminalOutlineRegular = nothing
export const IconUsersOutlineRegular = nothing
export const IconNewChatOutlineRegular = nothing
export const IconPinFillRegular = nothing
export const IconPlusOutlineRegular = nothing
export const IconProjectAddOutlineRegular = nothing
export const IconQueueOutlineRegular = nothing
export const IconSearchOutlineRegular = nothing
export const IconSlidersTwoOutlineRegular = nothing
export const IconTriangleRightFillRegular = nothing
export const IconUnarchiveOutlineRegular = nothing
export const IconWorkspaceTreeOutlineRegular = nothing

export const IconAgentPresetOutlineRegular = nothing
export const IconBrowseOutlineRegular = nothing
export const IconCompareSplitOutlineRegular = nothing
export const IconDataOutlineRegular = nothing
export const IconEyeOutlineRegular = nothing
export const IconGaugeOutlineRegular = nothing
export const IconInspectOutlineRegular = nothing
export const IconLayersOutlineRegular = nothing
export const IconLinkOutlineRegular = nothing
export const IconShieldOutlineRegular = nothing
export const IconSparkleRegular = nothing
export const IconUploadOutlineRegular = nothing

export type StateDotState = 'done' | 'warning' | 'ongoing' | 'error' | 'idle'

export type MenuEntry = never

export const MarqueeText = React.forwardRef<HTMLSpanElement, {
  className?: string
  children?: ReactNS.ReactNode
  onMouseDown?: (e: unknown) => void
  onDoubleClick?: (e: unknown) => void
}>(function MarqueeText({ className, children, onMouseDown, onDoubleClick }, ref) {
  return React.createElement('span', { className, ref, onMouseDown, onDoubleClick }, children)
})

export const useHoverMarquee = (): {
  onPointerEnter: (e: unknown) => void
  onPointerLeave: (e: unknown) => void
} => ({ onPointerEnter: () => {}, onPointerLeave: () => {} })

export const useRowDragPreview = (): unknown => null

export const relativeTime = (at: number, now: number): { unit: string; n: number } => {
  const diff = Math.max(0, now - at)
  const minutes = Math.floor(diff / 60000)
  if (minutes < 1) return { unit: 'now', n: 0 }
  if (minutes < 60) return { unit: 'minutes', n: minutes }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return { unit: 'hours', n: hours }
  const days = Math.floor(hours / 24)
  if (days < 30) return { unit: 'days', n: days }
  const months = Math.floor(days / 30)
  if (months < 12) return { unit: 'months', n: months }
  return { unit: 'years', n: Math.floor(months / 12) }
}
