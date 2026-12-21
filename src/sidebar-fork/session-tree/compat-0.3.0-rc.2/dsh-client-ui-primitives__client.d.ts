/**
 * 转发声明（编译期兼容层）：@deepseek-ai/dsh-client-ui-primitives@0.2.0-rc.2 已装，但
 * 0.2.0-rc.2 的 package.json exports 没有复制件 import 的 `/client` 子路径。
 * 这里转发已装包的真实入口声明（Button / Modal / Menu / HoverCard / StateDot / 图标等），
 * 再补 0.3.0-rc.2 新增、复制件实际用到的组件与 hooks。
 * 由 tsconfig.client.json 的 paths 把 `@deepseek-ai/dsh-client-ui-primitives/client` 指到本文件。
 * 来源（新增部分）：0.3.0-rc.2 的 src/client/Marquee.tsx、AnimatedRows.tsx、HoverCardGroup.tsx、
 * useRowDragPreview.ts。
 * 升级 threadharbor 的 @deepseek-ai/* 依赖到 0.3.0-rc.2 后删除本文件与对应 paths。
 */
export * from '../../../../node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/types/index.js'
import type * as React from 'react'
import type {
  HoverCard as InstalledHoverCard,
  Menu as InstalledMenu,
} from '../../../../node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/types/index.js'

export interface HoverMarquee {
  readonly onPointerEnter: (event: React.PointerEvent) => void
  readonly onPointerLeave: () => void
}

export interface HoverMarqueeOptions {
  readonly hold?: boolean | undefined
}

export type MarqueeTextProps = React.HTMLAttributes<HTMLSpanElement>

export const MarqueeText: React.ForwardRefExoticComponent<
  MarqueeTextProps & React.RefAttributes<HTMLSpanElement>
>

export function useHoverMarquee(
  text: React.RefObject<HTMLElement | null>,
  options?: HoverMarqueeOptions,
): HoverMarquee

export interface AnimatedRowsProps {
  children: React.ReactNode
  className: string
  role?: React.AriaRole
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

export function useRowDragPreview(
  className: string,
  inheritedProperties?: readonly `--${string}`[],
): {
  start: (event: React.DragEvent<HTMLElement>, row?: HTMLElement) => void
  clear: () => boolean
}

/**
 * 0.3.0-rc.2 dsh-client-ui-primitives/client exports. Source:
 * src/client/useModalLayer.ts. The shortcut compensation (§4.4 C3) reads the last
 * open modal/menu node off this selector to decide region/modal gating on the
 * web/Linux bubbling path, exactly as the host's `installKeyboard` does.
 */
export const modalSelector: string

/** Source: @deepseek-ai/dsh-client-ui-primitives@0.3.0-rc.2 src/client/icons.ts */
export const IconMailReadOutlineRegular: React.FC<React.SVGProps<SVGSVGElement>>
export const IconMailUnreadOutlineRegular: React.FC<React.SVGProps<SVGSVGElement>>

/** 0.3.0-rc.2 HoverCard adds `grouped`, `fitContent`, `side`, `gap`, and `surface`. */
export const HoverCard: (
  props: React.ComponentProps<typeof InstalledHoverCard> & {
    grouped?: boolean
    fitContent?: boolean
    side?: 'end' | 'start'
    gap?: number
    surface?: 'dark' | 'theme'
  },
) => React.JSX.Element

/** 0.3.0-rc.2 Menu adds the `search` settings and `maxVisibleRows`. */
export const Menu: (
  props: React.ComponentProps<typeof InstalledMenu> & {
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
  },
) => React.JSX.Element
