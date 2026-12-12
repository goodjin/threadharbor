import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { RuntimeT } from '../locales.ts'
import css from './HostRow.module.css'
import sidebar from './ForkSidebar.module.css'

// A cold DSH page can spend over 30s downloading the client bundles via the tunnel.
export const FRAME_TIMEOUT_MS = 60_000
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
  onBack(): void
  onReady(): void
  onFailed(): void
}

/** One mount per grant. A new host or a return home disposes the entire frame. */
export function HostFrame({ t, src, nodeId, previous, onBack, onReady, onFailed }: HostFrameProps) {
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading')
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
          <button type="button" onClick={onBack}>{t('hostRow.backTo', { previous })}</button>
        </div>
      ) : (
        <>
          {phase === 'loading' && <div role="status">{t('hostRow.loading', { nodeId })}</div>}
          <iframe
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
