import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { createPortal } from 'react-dom'
import type { RuntimeT } from '../locales.ts'
import css from './HostRow.module.css'
import { DEFAULT_HEADER_HEIGHT, EMBED } from './embed.ts'

// A cold DSH page can spend 40-55s downloading the client bundles via the tunnel.
export const FRAME_TIMEOUT_MS = 120_000

export type SessionRef = Ref<() => void>

type HostFrameProps = {
  t: RuntimeT
  src: string
  origin: string
  sessionRef: SessionRef | undefined
  nodeId: string
  previous: string
  missingCenter: boolean
  onBack(): void
  onReady(): void
  onFailed(): void
}

/** One mount per grant. A new host or a return home disposes the entire frame. */
export function HostFrame({
  t, src, origin, sessionRef, nodeId, previous, missingCenter, onBack, onReady, onFailed,
}: HostFrameProps) {
  const [readyOrigin, setReadyOrigin] = useState<string>()
  const [failed, setFailed] = useState(false)
  const phase = failed ? 'failed' : readyOrigin === origin ? 'ready' : 'loading'
  const [loadCount, setLoadCount] = useState(0)
  const frameRef = useRef<HTMLIFrameElement>(null)
  const crossOrigin = origin !== window.location.origin
  const sendLayout = useCallback(() => {
    const shell = document.querySelector<HTMLElement>('[data-threadharbor-shell]')
    const headerHeight = Math.ceil(shell?.getBoundingClientRect().bottom ?? 0) || DEFAULT_HEADER_HEIGHT
    frameRef.current?.contentWindow?.postMessage({ type: EMBED.layout, headerHeight }, origin)
  }, [origin])
  useImperativeHandle(sessionRef, () => () => {
    if (phase === 'ready') frameRef.current?.contentWindow?.postMessage({ type: EMBED.newSession }, origin)
  }, [phase, origin])

  useEffect(() => {
    if (phase === 'failed') return
    const receive = (event: MessageEvent): void => {
      const target = frameRef.current?.contentWindow
      if (!target || event.source !== target || event.origin !== origin) return
      if (event.data?.type === EMBED.error && typeof event.data.message === 'string') {
        setFailed(true)
      } else if (event.data?.type === EMBED.ready && phase === 'loading') {
        setReadyOrigin(origin)
        onReady()
      }
    }
    window.addEventListener('message', receive)
    return () => { window.removeEventListener('message', receive) }
  }, [origin, phase, onReady])

  // Load also fires for a blocked frame or 401. Retry layout while the target
  // plugin starts asynchronously, but only its ready message can reveal it.
  useEffect(() => {
    if (phase === 'failed' || (loadCount === 0 && phase === 'loading')) return
    sendLayout()
    if (phase === 'loading') {
      const retry = window.setInterval(sendLayout, 1000)
      return () => { window.clearInterval(retry) }
    }
    const shell = document.querySelector<HTMLElement>('[data-threadharbor-shell]')
    if (!shell || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(sendLayout)
    observer.observe(shell)
    return () => { observer.disconnect() }
  }, [loadCount, phase, sendLayout])
  useEffect(() => {
    if (phase !== 'loading') return
    const timer = window.setTimeout(() => { setFailed(true) }, FRAME_TIMEOUT_MS)
    return () => { window.clearTimeout(timer) }
  }, [phase])
  useEffect(() => {
    if (phase === 'failed') onFailed()
  }, [phase, onFailed])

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
          {phase === 'loading' && (
            <div role="status" className={css.loading}>
              <span>{t('hostRow.loading', { nodeId })}</span>
              <span className={css.loadingHint}>{t('hostRow.loadingSlow')}</span>
            </div>
          )}
          <iframe
            ref={frameRef}
            data-threadharbor-frame=""
            title={t('hostRow.viewing', { nodeId })}
            src={src}
            onLoad={() => { setLoadCount(count => count + 1) }}
            onErrorCapture={() => { setFailed(true) }}
          />
        </>
      )}
    </div>,
    document.body,
  )
}
