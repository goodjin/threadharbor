/**
 * Wheel handoff between the sidebar viewport and the section scroller.
 *
 * Copied from the official `ui-sidebar` shell (v0.2.2-rc.5). The workspaces
 * section asks for this hook through the `sectionScroller` slot hook; without
 * it the section mounts nothing at all, which is exactly how the session list
 * disappeared after the 0.2.2 upgrade. Keep this file a copy: when DSH moves,
 * re-copy it with the shell instead of "improving" it.
 */

const GESTURE_GAP_MS = 100

type Scroller = {
  bindScrollerRef(element: HTMLElement | null): void
}

function verticalWheelPixels(event: WheelEvent, page: number): number | undefined {
  if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return undefined
  if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) return event.deltaY * 16
  if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) return event.deltaY * page
  return event.deltaY
}

function atEnd(viewport: HTMLElement): boolean {
  return viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop < 1
}

function scrollClamped(element: HTMLElement, delta: number): number {
  const before = element.scrollTop
  element.scrollTop = before + delta
  return element.scrollTop - before
}

/** The pair the shell hands to the workspaces section through `hookContext`. */
export function createScrollHandoff(): {
  bindViewportRef(element: HTMLElement | null): void
  useSectionScroller(): Scroller
} {
  let scroller: HTMLElement | null = null
  let releaseViewport: (() => void) | undefined
  let lastSplit = Number.NEGATIVE_INFINITY

  const handle = (viewport: HTMLElement, event: WheelEvent): void => {
    if (scroller === null || event.defaultPrevented) return
    const delta = verticalWheelPixels(event, viewport.clientHeight)
    if (delta === undefined || delta === 0) return
    if (!(event.cancelable && event.timeStamp - lastSplit < GESTURE_GAP_MS)) {
      const native = atEnd(viewport) && scroller.contains(event.target as Node)
      if (native && (delta > 0 || scroller.scrollTop + delta >= 0)) return
      if (!event.cancelable) {
        if (native) scrollClamped(viewport, delta + scroller.scrollTop)
        return
      }
    }
    event.preventDefault()
    lastSplit = event.timeStamp
    if (delta > 0) {
      const rest = delta - scrollClamped(viewport, delta)
      if (rest > 0) scrollClamped(scroller, rest)
      return
    }
    const rest = delta - scrollClamped(scroller, delta)
    if (rest < 0) scrollClamped(viewport, rest)
  }

  const sectionScroller: Scroller = {
    bindScrollerRef: element => { scroller = element },
  }

  return {
    bindViewportRef: element => {
      releaseViewport?.()
      releaseViewport = undefined
      if (element === null) return
      const onWheel = (event: WheelEvent): void => { handle(element, event) }
      element.addEventListener('wheel', onWheel, { passive: false })
      releaseViewport = () => { element.removeEventListener('wheel', onWheel) }
    },
    useSectionScroller: () => sectionScroller,
  }
}
