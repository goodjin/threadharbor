/**
 * A stand-in for `@deepseek-ai/dsh-client-ui-primitives/client` for specs that
 * pull the client entry in (via the session-tree browser copy's chain) only to
 * reach this repo's own surfaces, never to render the styled primitives.
 *
 * The real `/client` entry is a rolldown bundle that self-bootstraps through
 * `window.__ModuleLoader__.load` the moment it is evaluated — which throws in a
 * node environment (`runtime-locale.spec.ts`) and before jsdom can help in
 * `panel-mount.spec.ts`. The session-tree browser copy imports Button / Modal /
 * Menu / Tooltip / StateDot / icons / hooks from it, so any spec that touches
 * `src/client/index.ts` would die on that bootstrap though it renders none of
 * them. Mocking the subpath away through this file lets imports resolve; every
 * export is a component returning null (or a harmless constant), so nothing the
 * copy actually renders shows up.
 *
 * A Proxy would be shorter and wrong — it would answer `then` with a function,
 * turning the module namespace into a thenable that never settles — so each name
 * the copy imports is listed explicitly.
 */

import * as React from 'react'

/** A styled primitive standing in for any of the package's components. */
const nothing = (): null => null

export const Button = nothing
export const Modal = nothing
export const Menu = nothing
export const Tooltip = nothing

/**
 * Stand-in for `StateDot`: renders a span carrying the state and the size
 * the row asked for, so child-row specs can assert the enlarged dot (§4.7
 * v7). Test-only — build and runtime resolve the real primitives.
 */
export function StateDot({ state, size }: { state: string; size?: number } & Record<string, unknown>) {
  return React.createElement('span', {
    'data-state-dot': state,
    ...(size === undefined ? {} : { 'data-state-dot-size': String(size) }),
  })
}
/** Same selector the official primitives export (dialog + menu popups). */
export const modalSelector = '[role="dialog"][aria-modal="true"], [data-menu-popup], [role="menu"]'
export const HoverCard = nothing
export const HoverCardGroup = nothing
export const AnimatedRows = nothing
export const MarqueeText = nothing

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

/** A pass-through for the hover-marquee hook; the copy never invokes it here. */
export const useHoverMarquee = (): unknown => null

/** Row drag preview is unused in these specs; a no-op pair is enough. */
export const useRowDragPreview = (): unknown => null

/* The sidebar shell (ForkSidebar / ForkLeading) pulls these off the same
   entry; they are listed so its import chain resolves, and are never reached:
   these specs do not mount the shell (stubs/ui-primitives-shell.ts is the
   stand-in that renders it). */
export const IconPanelLeftOutlineRegular = nothing
export const IconAppsAddOutlineRegular = nothing
export const isDarwinDesktop = (): boolean => false
export const focusWithoutRing = (): void => {}
export const isBehindModal = (): boolean => false
export const useModalLayer = (): void => {}

/** Relative time: mirror the official shape `{ unit, n }` for timeLabel. */
export const relativeTime = (at: number, now: number): { unit: string; n: number } => {
  const diff = Math.max(0, now - at)
  if (diff < 60_000) return { unit: 'now', n: 0 }
  if (diff < 3_600_000) return { unit: 'minutes', n: Math.floor(diff / 60_000) }
  if (diff < 86_400_000) return { unit: 'hours', n: Math.floor(diff / 3_600_000) }
  return { unit: 'days', n: Math.floor(diff / 86_400_000) }
}
