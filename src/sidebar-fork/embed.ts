import { useEffect, useRef, useState } from 'react'

/** Only protocol tags and geometry cross the frame boundary, never the switch URL. */
export const EMBED = {
  layout: 'threadharbor:embed',
  newSession: 'threadharbor:new-session',
  ready: 'threadharbor:embed-ready',
  error: 'threadharbor:embed-error',
} as const

// Initial web header: 6 + 64 + 50 + 42 + 6. The measured shell replaces this.
export const DEFAULT_HEADER_HEIGHT = 168

/**
 * Parent origins allowed to drive the embedded handshake: the exact origin,
 * the same hostname on any port (port-mode nodes are one origin per port),
 * or a loopback address (local desktop shell).
 */
export function allowedParent(origin: string, selfOrigin: string = window.location.origin): boolean {
  try {
    const url = new URL(origin)
    if (url.origin !== origin || (url.protocol !== 'http:' && url.protocol !== 'https:')) return false
    if (origin === selfOrigin) return true
    if (url.hostname === new URL(selfOrigin).hostname) return true
    return ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  } catch { return false }
}

/** Prefer the immediate ancestor over the referrer, which can change on navigation. */
function parentOrigin(): string | undefined {
  const ancestor = window.location.ancestorOrigins?.[0]
  if (ancestor) return ancestor
  if (!document.referrer) return undefined
  try { return new URL(document.referrer).origin } catch { return undefined }
}

/** An undefined inset is the local sidebar. URL mode can render before the first message. */
export function useEmbeddedSidebar(startSession: () => void): number | undefined {
  const [height, setHeight] = useState(() => new URLSearchParams(window.location.search).get('embed') === '1'
    ? DEFAULT_HEADER_HEIGHT : undefined)
  const [origin, setOrigin] = useState(parentOrigin)
  const announced = useRef(false)
  useEffect(() => {
    if (window.parent === window) return
    const receive = (event: MessageEvent): void => {
      if (event.source !== window.parent || !allowedParent(event.origin)) return
      if (origin !== undefined && origin !== event.origin) return
      const data = event.data
      if (data?.type === EMBED.layout) {
        if (!Number.isFinite(data.headerHeight) || data.headerHeight < 0) return
        // Referrer policies can suppress the parent URL. Pin the actual sender instead.
        setOrigin(event.origin)
        setHeight(Math.min(data.headerHeight, window.innerHeight))
      } else if (data?.type === EMBED.newSession && announced.current && event.origin === origin) {
        startSession()
      }
    }
    window.addEventListener('message', receive)
    return () => { window.removeEventListener('message', receive) }
  }, [origin, startSession])

  // Acknowledge after the reduced sidebar commits and the listener is installed.
  useEffect(() => {
    if (height === undefined || announced.current || window.parent === window || !origin || !allowedParent(origin)) return
    announced.current = true
    window.parent.postMessage({ type: EMBED.ready }, origin)
  }, [height, origin])
  return height
}
