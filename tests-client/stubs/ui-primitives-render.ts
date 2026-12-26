/**
 * A rendering stand-in for `@deepseek-ai/dsh-client-ui-primitives/client` for
 * the session-tree row specs (session-tree-row.spec.tsx).
 *
 * Unlike ui-primitives-client.ts (every component returns null), this variant
 * renders the few primitives the copied rows actually draw — the session row's
 * `MarqueeText` becomes a real forwardRef `<span>` carrying its className and
 * children (so the title `ref` lands on a DOM node), and the hover hooks
 * return no-op handlers. Icons / `StateDot` stay null. Test-only — build and
 * runtime resolve the real primitives.
 */

import * as React from 'react'
import type * as ReactNS from 'react'

type NothingProps = Record<string, unknown>

const nothing = (): null => null

export const Button = nothing
export const Modal = nothing
export const Menu = nothing
export const Tooltip = nothing

/**
 * Stand-in for `StateDot`: renders a span carrying the state and the size
 * the row asked for, so parent-row specs can assert the enlarged dot (§4.7
 * v7) and child-row specs the same. Test-only — build and runtime resolve the
 * real primitives.
 */
export function StateDot({ state, size }: { state: string; size?: number } & Record<string, unknown>) {
  return React.createElement('span', {
    'data-state-dot': state,
    ...(size === undefined ? {} : { 'data-state-dot-size': String(size) }),
  })
}
/** Same selector the official primitives export (dialog + menu popups). */
export const modalSelector = '[role="dialog"][aria-modal="true"], [data-menu-popup], [role="menu"]'

export const HoverCardGroup = nothing
export const AnimatedRows = nothing

/**
 * `HoverCard` renders `anchor` when closed and the content portal when
 * hovered; the row specs assert on the anchor's DOM, so the stub passes
 * `anchor` through and ignores the hover card.
 */
export function HoverCard({ anchor }: { anchor?: React.ReactNode } & Record<string, unknown>) {
  return React.createElement(React.Fragment, null, anchor as React.ReactNode)
}

/** The icon set the copy imports — presence-only. */
export const IconArchiveOutlineRegular = nothing
export const IconArchiveCheckOutlineRegular = nothing
export const IconArchiveOffOutlineRegular = nothing
export const IconChevronsUpDownOutlineRegular = nothing
export const IconClockOutlineRegular = nothing
export const IconCloseFillRegular = nothing
export const IconFlatListOutlineRegular = nothing
export const IconFolderCloseRegular = nothing
export const IconFolderOpenRegular = nothing
export const IconNewChatOutlineRegular = nothing
export const IconCodeOutlineRegular = nothing
export const IconTerminalOutlineRegular = nothing
export const IconUsersOutlineRegular = nothing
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

/**
 * A real forwardRef span so the row's `titleRef` lands on a DOM node and the
 * row's hover marquee can attach handlers. Carries className + children.
 */
export const MarqueeText = React.forwardRef<HTMLSpanElement, {
  className?: string
  children?: ReactNS.ReactNode
  onMouseDown?: (e: unknown) => void
  onDoubleClick?: (e: unknown) => void
}>(function MarqueeText({ className, children, onMouseDown, onDoubleClick }, ref) {
  return React.createElement('span', { className, ref, onMouseDown, onDoubleClick }, children)
})

/** No-op hover-marquee handlers (the copy only calls the callbacks on events). */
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
