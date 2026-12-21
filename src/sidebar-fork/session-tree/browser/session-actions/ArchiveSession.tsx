/**
 * Stop-and-archive confirmation dialog, copied from the official ui-workspace
 * so the copy owns its own `shell.overlay` entry. Only the
 * `SessionArchiveConfirmDialog` half is copied: the official registration's
 * row-leading `ArchiveSessionRowButton` belongs to the official apply layer's
 * `sidebar.workspaces.session.row.action` slot occupant, which still renders
 * unchanged, so re-registering the button here would double it. The
 * `shell.overlay` entry id (`threadharbor.session-archive`) is namespaced to
 * avoid colliding with the official `workspace.session-archive` entry.
 *
 * Source: `@deepseek-ai/dsh-client-ui-workspace` 0.3.0-rc.2
 * `src/client/session-actions/ArchiveSession.tsx` (copied 2026-12-21). Local
 * changes: relative imports rewritten into the copied tree; the copied half
 * renders nothing while no confirmation is pending, keyed per Session so
 * in-flight and error state die with each request.
 */
import type { SessionActivity } from '@deepseek-ai/dsh-api-workspace-controller/client'
// Type-only: the family keys each provider merges; a key this program did not compile takes the generic line.
import type {} from '@deepseek-ai/dsh-agent/types'
import type {} from '@deepseek-ai/dsh-jobs/view'
import type {} from '@deepseek-ai/dsh-schedule/client'
import type {} from '@deepseek-ai/dsh-subagent/client'
import { useState, useCallback } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionArchiveConfirmInjected, SessionArchiveConfirmProps } from '../contract/slots.ts'
import css from '../rows/WorkspaceBrowser.module.css'

import type { SessionArchiveConfirmRequest } from '../contract/slots.ts'

/**
 * The `shell.overlay` entry: nothing while no confirmation is pending,
 * otherwise one dialog per request (keyed by the Session). Confirming asks
 * the Host to stop the listed work and archive; cancelling leaves the
 * Session running and visible.
 * @param props - the request hook, its settlement, the stop-and-archive hop, and the locale seat.
 * @returns the open dialog, or null.
 */
export function SessionArchiveConfirmDialog({
  useArchiveRequest, settleSessionArchive, stopAndArchiveSession, t,
}: SessionArchiveConfirmProps) {
  const request = useArchiveRequest(pending => pending)
  if (request === null) return null
  return (
    <ArchiveConfirmForm
      key={request.sessionId}
      request={request}
      stopAndArchiveSession={stopAndArchiveSession}
      onSettle={settleSessionArchive}
      t={t}
    />
  )
}

/** One request's dialog: in-flight and error state die with it. */
function ArchiveConfirmForm({ request, stopAndArchiveSession, onSettle, t }: {
  request: SessionArchiveConfirmRequest
  stopAndArchiveSession: SessionArchiveConfirmInjected['stopAndArchiveSession']
  onSettle: () => void
  t: SessionArchiveConfirmProps['t']
}) {
  const [archiving, setArchiving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const close = useCallback((): void => {
    if (archiving) return
    onSettle()
  }, [archiving, onSettle])
  const confirm = useCallback((): void => {
    setArchiving(true)
    setError(null)
    stopAndArchiveSession(request.sessionId).then(() => {
      setArchiving(false)
      onSettle()
    }).catch((reason: unknown) => {
      setArchiving(false)
      setError(reason instanceof Error ? reason.message : String(reason))
    })
  }, [onSettle, request.sessionId, stopAndArchiveSession])
  return (
    <Modal
      open
      onClose={close}
      closeLabel={t('close')}
      title={t('archive.confirm.title')}
      description={t('archive.confirm.desc', { title: request.displayTitle })}
      footer={(
        <>
          <Button variant="outline" disabled={archiving} onClick={close}>{t('cancel')}</Button>
          <Button
            variant="outline"
            className={css.deleteAction}
            disabled={archiving}
            onClick={confirm}
          >
            {t('archive.confirm.action')}
          </Button>
        </>
      )}
    >
      <ul className={css.archiveActivity} aria-label={t('archive.confirm.activity')}>
        {request.activity.map((entry, index) => (
          <li key={`${entry.kind}-${String(index)}`}>{activityLine(entry, t)}</li>
        ))}
      </ul>
      {archiving && <div className={css.deleteStatus} role="status">{t('archive.confirm.pending')}</div>}
      {error !== null && <div className={css.renameError} role="alert">{error}</div>}
    </Modal>
  )
}

/**
 * One family's line: its count and the items' labels (ids when a family
 * carries no label). A family this dictionary does not know — a provider
 * merged into the kind map — falls through to the generic line.
 */
function activityLine(entry: SessionActivity, t: SessionArchiveConfirmProps['t']): string {
  const items = entry.items ?? []
  const n = items.length
  const names = items.map(item => item.label ?? item.id).join(t('archive.confirm.listSeparator'))
  const plural = n === 1 ? 'one' : 'other'
  // The compat SessionActivity narrows `kind` to `string` (the official map's
  // union is provider-specific); enumerate the dictionary-known families
  // here and fall through to the generic line for anything else.
  switch (entry.kind) {
    case 'turn': return t('archive.confirm.turn')
    case 'subagent': return t(`archive.confirm.subagents.${plural}`, { n, names })
    case 'job': return t(`archive.confirm.jobs.${plural}`, { n, names })
    case 'schedule': return t(`archive.confirm.schedules.${plural}`, { n, names })
    default: return t(`archive.confirm.other.${plural}`, { kind: String(entry.kind), n })
  }
}
