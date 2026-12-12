import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { RuntimeT } from '../locales.ts'
import css from './HostRow.module.css'
import sidebar from './ForkSidebar.module.css'

// A cold DSH page can spend over 30s downloading the client bundles via the tunnel.
export const FRAME_TIMEOUT_MS = 60_000
const FRAME_READY = 'threadharbor:frame-ready'
const NEW_SESSION = 'threadharbor:new-session'

/** The owning iframe keeps its original src even after an in-frame navigation. */
export function isEmbeddedPage(): boolean {
  if (new URLSearchParams(window.location.search).get('embed') === '1') return true
  const src = window.frameElement?.getAttribute('src')
  return !!src && new URL(src, window.location.href).searchParams.get('embed') === '1'
}

/** Keep the native new-session action in the document that owns the workspace. */
export function useShellNewSession(embedded: boolean, viewing: boolean, startSession: () => void): () => void {
  useEffect(() => {
    if (!embedded) return
    // Only a readiness signal (no URL, grant or session data) crosses origins.
    if (window.parent !== window && !window.frameElement) window.parent.postMessage(FRAME_READY, '*')
    const start = (): void => { startSession() }
    window.addEventListener(NEW_SESSION, start)
    return () => { window.removeEventListener(NEW_SESSION, start) }
  }, [embedded, startSession])
  return () => {
    if (!viewing) { startSession(); return }
    const frame = document.querySelector<HTMLIFrameElement>('iframe[data-threadharbor-frame]')
    frame?.contentDocument?.defaultView?.dispatchEvent(new Event(NEW_SESSION))
  }
}

/** Stable markers for this fork; CSS module names also cover the preceding build. */
function insetSidebar(doc: Document): () => void {
  const shell = document.querySelector<HTMLElement>('[data-threadharbor-shell]')
  const style = doc.createElement('style')
  const update = (): void => {
    const bottom = Math.ceil(shell?.getBoundingClientRect().bottom ?? 0) || 168
    style.textContent = `
      [data-threadharbor-header], .${sidebar.logoRow}, .${sidebar.newSession}, .${sidebar.topStrip}, .${css.wrap} { display: none !important; }
      [data-threadharbor-sidebar], .${sidebar.root} { padding-top: ${bottom}px !important; }
    `
  }
  update()
  doc.head.appendChild(style)
  const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update)
  if (shell) observer?.observe(shell)
  return () => { observer?.disconnect(); style.remove() }
}

type HostFrameProps = {
  t: RuntimeT
  src: string
  nodeId: string
  previous: string
  missingCenter: boolean
  onBack(): void
  onReady(): void
  onFailed(): void
}

/** One mount per grant. A new host or a return home disposes the entire frame. */
export function HostFrame({ t, src, nodeId, previous, missingCenter, onBack, onReady, onFailed }: HostFrameProps) {
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading')
  const frameRef = useRef<HTMLIFrameElement>(null)
  const origin = new URL(src, window.location.href).origin
  const crossOrigin = origin !== window.location.origin
  // A cross-origin load event also fires on a 401 or a blocked frame. Wait for
  // the target plugin instead, checking both its origin and the active window.
  useEffect(() => {
    if (!crossOrigin || phase !== 'loading') return
    const receive = (event: MessageEvent): void => {
      if (event.origin !== origin || event.source !== frameRef.current?.contentWindow || event.data !== FRAME_READY) return
      setPhase('ready')
      onReady()
    }
    window.addEventListener('message', receive)
    return () => { window.removeEventListener('message', receive) }
  }, [crossOrigin, origin, phase, onReady])
  const removeInset = useRef<(() => void) | undefined>(undefined)
  useEffect(() => {
    if (phase !== 'loading') return
    const timer = window.setTimeout(() => { setPhase('failed') }, FRAME_TIMEOUT_MS)
    return () => { window.clearTimeout(timer) }
  }, [phase])
  useEffect(() => {
    if (phase === 'failed') {
      removeInset.current?.()
      removeInset.current = undefined
      onFailed()
    }
  }, [phase, onFailed])
  useEffect(() => () => { removeInset.current?.() }, [])

  const loaded = (frame: HTMLIFrameElement): void => {
    removeInset.current?.()
    // Browsers fire load even for blocked frames and the center's plain-text
    // 401/502 responses. Do not interpret these as a working host page.
    if (crossOrigin) return
    const doc = frame.contentDocument
    if (!doc || doc.contentType !== 'text/html' || doc.URL === 'about:blank') {
      setPhase('failed')
      return
    }
    try { removeInset.current = insetSidebar(doc) } catch { /* Styling is optional. */ }
    setPhase('ready')
    onReady()
  }

  return createPortal(
    <div className={css.frameLayer} data-phase={phase}>
      {phase === 'failed' ? (
        <div role="alert" className={css.failure}>
          <p>{t('hostRow.loadFailed', { nodeId })}</p>
          {missingCenter && <p>{t('hostRow.missingCenter')}</p>}
          {crossOrigin && <p>{t('hostRow.crossOriginFailed')}</p>}
          <button type="button" onClick={onBack}>{t('hostRow.backTo', { previous })}</button>
        </div>
      ) : (
        <>
          {phase === 'loading' && <div role="status">{t('hostRow.loading', { nodeId })}</div>}
          <iframe
            ref={frameRef}
            data-threadharbor-frame=""
            title={t('hostRow.viewing', { nodeId })}
            src={src}
            onLoad={event => { loaded(event.currentTarget) }}
            onErrorCapture={() => { setPhase('failed') }}
          />
        </>
      )}
    </div>,
    document.body,
  )
}
