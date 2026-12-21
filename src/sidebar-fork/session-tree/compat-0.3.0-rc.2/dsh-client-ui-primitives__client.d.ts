/**
 * 编译期兼容声明：@deepseek-ai/dsh-client-ui-primitives@0.3.0-rc.2 的 `/client` 入口。
 *
 * 0.2.0-rc.2（threadharbor 当前 pin 的构建依赖）的 exports 没有 `/client` 子路径（包根入口是 `.`），
 * 本 fork 复制件 import 的 `@deepseek-ai/dsh-client-ui-primitives/client` 因此指不到真实声明。
 * 这里声明复制件实际用到的导出（Button / Modal / Menu / HoverCard / StateDot / AnimatedRows /
 * useRowDragPreview / modalSelector / Marquee 等），形状取自 0.3.0-rc.2 的 src/client/*.tsx。
 * 由 tsconfig.client.json 的 paths 把 `@deepseek-ai/dsh-client-ui-primitives/client` 指到本文件。
 *
 * 来源：/tmp/dsh-asar/dsh/node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/（0.3.0-rc.2）。
 * 升级 threadharbor 的 @deepseek-ai/* 依赖到 0.3.0-rc.2 后删除本文件与对应 paths。
 */
declare module '@deepseek-ai/dsh-client-ui-primitives/client' {
  import type * as React from 'react'
  import type {
    ButtonProps,
    ButtonVariant,
    HoverCardProps,
    ModalProps,
    MenuProps,
  } from '@deepseek-ai/dsh-client-ui-primitives'

  export type { ButtonVariant }

  export interface ButtonLabels {
    readonly confirm?: string | undefined
    readonly cancel?: string | undefined
    readonly close?: string | undefined
  }

  export const Button: React.ForwardRefExoticComponent<
    ButtonProps & React.RefAttributes<HTMLButtonElement>
  >

  export const StateDot: React.FC<{ readonly state: StateDotState }>
  export type StateDotState = 'done' | 'warning' | 'ongoing' | 'error' | 'idle'

  export const Modal: React.ForwardRefExoticComponent<ModalProps & React.RefAttributes<HTMLDialogElement>>

  /**
   * 0.3.0-rc.2 HoverCard adds `grouped`, `fitContent`, `side`, `gap`, and `surface`.
   */
  export const HoverCard: (
    props: HoverCardProps & {
      grouped?: boolean
      fitContent?: boolean
      side?: 'end' | 'start'
      gap?: number
      surface?: 'dark' | 'theme'
    },
  ) => React.JSX.Element

  /**
   * 0.3.0-rc.2 Menu adds the `search` settings, `maxVisibleRows`, `anchorRef`, and more.
   */
  export const Menu: (props: MenuProps & {
    search?: {
      label: string
      clearLabel?: string | undefined
      value: string
      onChange: (value: string) => void
      emptyMessage?: string | undefined
      skipAutoFocusOnTouch?: boolean
    } | undefined
    maxVisibleRows?: number | undefined
    anchorRef?: React.RefObject<HTMLElement | null> | undefined
    anchorPoint?: { readonly x: number; readonly y: number } | undefined
    minWidthFromAnchor?: boolean
    contextual?: boolean
    submenuBackLabel?: string | undefined
    returnFocus?: (() => HTMLElement | null) | undefined
    exiting?: 'dismiss' | 'replace' | undefined
    isExternalTrigger?: (node: Node) => boolean
  }) => React.JSX.Element

  export interface AnimatedRowsProps {
    children: React.ReactNode
    className: string
    role?: AriaRole
    label?: string
    rowKeys: readonly string[]
    ready: boolean
    resetKey: string
  }

  export class AnimatedRows extends React.Component<AnimatedRowsProps> {}

  export function HoverCardGroup(props: {
    children: React.ReactNode
    className?: string | undefined
    as?: 'div' | 'span'
  }): React.ReactElement

  export type MenuEntry = MenuItem | MenuSeparator | MenuLabel

  /**
   * 0.3.0-rc.2 `src/client/relative-time.ts`. Structured relative-time bucket.
   */
  export type RelativeTimeUnit = 'now' | 'minutes' | 'hours' | 'days' | 'months' | 'years'

  export interface RelativeTime {
    readonly unit: RelativeTimeUnit
    readonly n: number
  }

  export function relativeTime(at: number, now: number): RelativeTime

  export interface MenuItem {
    readonly type?: 'item'
    readonly id: string
    readonly label: React.ReactNode
    readonly icon?: React.ReactNode | undefined
    readonly disabled?: boolean | undefined
    readonly danger?: boolean | undefined
    readonly onSelect?: (() => void) | undefined
    readonly submenu?: readonly MenuEntry[] | undefined
    readonly [key: string]: unknown
  }

  export interface MenuSeparator {
    readonly type: 'separator'
    readonly id?: string | undefined
  }

  export interface MenuLabel {
    readonly type: 'label'
    readonly id: string
    readonly text: React.ReactNode
  }

  export function Tooltip(props: Record<string, unknown>): React.JSX.Element

  export function Toast(props: Record<string, unknown>): React.JSX.Element

  export function useRowDragPreview(
    className: string,
    inheritedProperties?: readonly `--${string}`[],
  ): {
    start: (event: React.DragEvent<HTMLElement>, row?: HTMLElement) => void
    clear: () => boolean
  }

  export interface MarqueeTextProps extends React.HTMLAttributes<HTMLSpanElement> {}

  export interface HoverMarqueeOptions {
    readonly hold?: boolean | undefined
  }

  export interface HoverMarquee {
    readonly onPointerEnter: (event: React.PointerEvent) => void
    readonly onPointerLeave: () => void
  }

  export const MarqueeText: React.ForwardRefExoticComponent<
    MarqueeTextProps & React.RefAttributes<HTMLSpanElement>
  >

  export function useHoverMarquee(
    text: React.RefObject<HTMLElement | null>,
    options?: HoverMarqueeOptions,
  ): HoverMarquee

  export function useHoverMarquee(
    text: React.RefObject<HTMLElement | null>,
    options?: HoverMarqueeOptions,
  ): HoverMarquee

  /**
   * 0.3.0-rc.2 dsh-client-ui-primitives/client exports. Source:
   * src/client/useModalLayer.ts. The shortcut compensation (§4.4 C3) reads the last
   * open modal/menu node off this selector to decide region/modal gating on the
   * web/Linux bubbling path, exactly as the host's `installKeyboard` does.
   */
  export const modalSelector: string

  /**
   * 0.3.0-rc.2 product icons re-exported from the `/client` entry.
   * Source: src/client/icons/index.tsx. The copy imports them via the `/client` path.
   */
  export {
    IconNewChatOutlineRegular,
    IconSearchOutlineRegular,
    IconPlusOutlineRegular,
    IconTriangleRightFillRegular,
    IconCloseFillRegular,
    IconWarningOutlineRegular,
    IconProjectAddOutlineRegular,
    IconFolderOpenRegular,
    IconFolderCloseRegular,
    IconClockOutlineRegular,
    IconQueueOutlineRegular,
    IconArchiveOutlineRegular,
    IconUnarchiveOutlineRegular,
    IconPinFillRegular,
    IconFlatListOutlineRegular,
    IconWorkspaceTreeOutlineRegular,
    IconChevronsUpDownOutlineRegular,
    IconArchiveOffOutlineRegular,
    IconArchiveCheckOutlineRegular,
    IconSlidersTwoOutlineRegular,
  } from './icons/index.tsx'
}
