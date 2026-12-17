/**
 * 只读快照查看器：左列工作区/会话（分页），右侧只读转写（分页、工具调用折叠），
 * 以及工作区文件清单。所有内容来自本机 `/api/threadharbor.sync.*`，只渲染成
 * React 文本节点（不用 innerHTML）；链接只放行 http(s) 且带 noopener。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ReactElement, ReactNode } from 'react'
import type { RuntimeT } from '../locales.ts'
import { createSyncApi } from './sync-api.ts'
import {
  eventKind, eventText, formatBytes, formatTime, splitLinks,
  type FileEntry, type FilesPage, type SessionDetail, type SessionRow, type WorkspaceItem,
} from './sync-state.ts'
import css from './HostRow.module.css'

const SESSION_PAGE = 50
const EVENT_PAGE = 50
const FILE_PAGE = 200

export type ViewerRequest = {
  nodeId: string
  nodeTitle: string
  tab?: 'sessions' | 'files'
  workspaceId?: string
}

type SnapshotViewerProps = {
  t: RuntimeT
  fetchImpl?: typeof fetch
  request: ViewerRequest
  onClose(): void
}

/** 纯文本里的 http(s) 链接渲染成安全链接；其它内容一律当文本。 */
function withLinks(text: string): ReactNode {
  const parts = splitLinks(text)
  if (parts.length === 1 && parts[0]?.kind === 'text') return text
  return parts.map((part, index) => part.kind === 'link'
    ? (
        <a
          key={index}
          href={part.value}
          target="_blank"
          rel="noopener noreferrer"
        >
          {part.value}
        </a>
      )
    : <span key={index}>{part.value}</span>)
}

function eventLabel(kind: ReturnType<typeof eventKind>, t: RuntimeT): string {
  switch (kind) {
    case 'user': return t('sync.viewer.event.user')
    case 'assistant': return t('sync.viewer.event.assistant')
    case 'tool': return t('sync.viewer.event.tool')
    case 'toolResult': return t('sync.viewer.event.toolResult')
    case 'system': return t('sync.viewer.event.system')
    default: return t('sync.viewer.event.other')
  }
}

function fileStateText(state: string | undefined, t: RuntimeT): string {
  switch (state) {
    case 'ready': return t('sync.state.synced')
    case 'partial': return t('sync.state.partial')
    case 'failed': return t('sync.state.failed')
    case 'too-large': return t('sync.state.failed')
    case 'unsupported': return t('sync.state.unsupported')
    default: return state === undefined ? t('sync.state.idle') : state
  }
}

export function SnapshotViewer({ t, fetchImpl, request, onClose }: SnapshotViewerProps): ReactElement {
  const api = useMemo(() => createSyncApi(fetchImpl ?? ((input, init) => globalThis.fetch(input, init))), [fetchImpl])
  const [tab, setTab] = useState<'sessions' | 'files'>(request.tab ?? 'sessions')
  const [workspaces, setWorkspaces] = useState<WorkspaceItem[]>([])
  const [sessions, setSessions] = useState<SessionRow[]>([])
  const [sessionsTotal, setSessionsTotal] = useState(0)
  const [sessionsError, setSessionsError] = useState(false)
  const [sessionsLoading, setSessionsLoading] = useState(false)
  const [selectedId, setSelectedId] = useState<string | undefined>()
  const [detail, setDetail] = useState<SessionDetail | undefined>()
  const [events, setEvents] = useState<unknown[]>([])
  const [nextOffset, setNextOffset] = useState<number | undefined>()
  const [eventsTotal, setEventsTotal] = useState<number | undefined>()
  const [detailError, setDetailError] = useState(false)
  const [detailLoading, setDetailLoading] = useState(false)
  const [workspaceId, setWorkspaceId] = useState<string | undefined>(request.workspaceId)
  const [filesPage, setFilesPage] = useState<FilesPage | undefined>()
  const [filesLoading, setFilesLoading] = useState(false)
  const [filesError, setFilesError] = useState(false)
  const alive = useRef(true)
  const detailSeq = useRef(0)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const loadBrief = useCallback(async (offset: number): Promise<void> => {
    setSessionsLoading(true)
    const [page, workspaceList] = await Promise.all([api.sessions(request.nodeId, offset, SESSION_PAGE), api.workspaces(request.nodeId)])
    if (!alive.current) return
    setSessionsLoading(false)
    if (workspaceList !== undefined) setWorkspaces(workspaceList)
    if (page === undefined) {
      setSessionsError(true)
      return
    }
    setSessionsError(false)
    setSessionsTotal(page.total)
    setSessions(previous => offset === 0 ? page.sessions : [...previous, ...page.sessions])
  }, [api, request.nodeId])

  useEffect(() => { void loadBrief(0) }, [loadBrief])

  const loadDetail = useCallback(async (sessionId: string, offset: number, append: boolean): Promise<void> => {
    const seq = ++detailSeq.current
    setDetailLoading(true)
    setDetailError(false)
    const page = await api.session(request.nodeId, sessionId, offset, EVENT_PAGE)
    if (!alive.current || seq !== detailSeq.current) return
    setDetailLoading(false)
    if (page === undefined) {
      setDetailError(true)
      return
    }
    setDetail(page)
    setEvents(previous => append ? [...previous, ...page.events] : page.events)
    setNextOffset(page.nextOffset)
    setEventsTotal(page.total)
  }, [api, request.nodeId])

  const selectSession = useCallback((sessionId: string): void => {
    setSelectedId(sessionId)
    setDetail(undefined)
    setEvents([])
    setNextOffset(undefined)
    setEventsTotal(undefined)
    void loadDetail(sessionId, 0, false)
  }, [loadDetail])

  const loadFiles = useCallback(async (targetWorkspace: string, offset: number): Promise<void> => {
    setFilesLoading(true)
    setFilesError(false)
    const page = await api.files(request.nodeId, targetWorkspace, offset, FILE_PAGE)
    if (!alive.current) return
    setFilesLoading(false)
    if (page === undefined) {
      setFilesError(true)
      return
    }
    setFilesPage(previous => offset === 0 || previous === undefined
      ? page : { ...page, files: [...previous.files, ...page.files] })
  }, [api, request.nodeId])

  const selectWorkspace = useCallback((id: string): void => {
    setWorkspaceId(id)
    setFilesPage(undefined)
    void loadFiles(id, 0)
  }, [loadFiles])

  useEffect(() => {
    if (tab !== 'files') return
    if (workspaceId !== undefined) void loadFiles(workspaceId, 0)
  }, [tab, workspaceId, loadFiles])

  // 分组：工作区按快照列表顺序，未知工作区与未归组各自成组。
  const grouped = useMemo(() => {
    const byWorkspace = new Map<string, SessionRow[]>()
    const ungrouped: SessionRow[] = []
    for (const session of sessions) {
      if (session.workspaceId === undefined || session.workspaceId === '') ungrouped.push(session)
      else {
        const list = byWorkspace.get(session.workspaceId) ?? []
        list.push(session)
        byWorkspace.set(session.workspaceId, list)
      }
    }
    const sections: Array<{ key: string; title: string; sessions: SessionRow[] }> = []
    for (const workspace of workspaces) {
      const list = byWorkspace.get(workspace.workspaceId)
      if (list !== undefined && list.length > 0) {
        sections.push({ key: workspace.workspaceId, title: workspace.title || workspace.path || workspace.workspaceId, sessions: list })
        byWorkspace.delete(workspace.workspaceId)
      }
    }
    for (const [key, list] of byWorkspace) {
      sections.push({ key, title: key, sessions: list })
    }
    if (ungrouped.length > 0) sections.push({ key: '__ungrouped__', title: t('sync.viewer.ungrouped'), sessions: ungrouped })
    return sections
  }, [sessions, workspaces, t])

  const selectedRow = sessions.find(session => session.sessionId === selectedId)
  const metaTitle = detail !== undefined && typeof detail.meta['title'] === 'string' ? detail.meta['title'] : selectedRow?.title
  const metaState = detail !== undefined && typeof detail.meta['state'] === 'string'
    ? detail.meta['state'] : selectedRow?.state
  const canLoadMoreEvents = nextOffset !== undefined && (eventsTotal === undefined || nextOffset < eventsTotal)
  const canLoadMoreSessions = sessions.length < sessionsTotal
  const canLoadMoreFiles = filesPage !== undefined && filesPage.files.length < filesPage.total

  return createPortal(
    <div className={css.viewerBackdrop} data-sync-viewer="" onMouseDown={event => {
      if (event.target === event.currentTarget) onClose()
    }}>
      <div
        className={css.viewer}
        role="dialog"
        aria-modal="true"
        aria-label={t('sync.viewer.title', { title: request.nodeTitle || request.nodeId })}
      >
        <header className={css.viewerHeader}>
          <div className={css.viewerHeading}>
            <strong className={css.viewerTitle}>{t('sync.viewer.title', { title: request.nodeTitle || request.nodeId })}</strong>
            <span className={css.viewerNote} role="note">{t('sync.viewer.readonly')}</span>
            <span className={css.viewerWarning} role="note">{t('sync.viewer.sensitive')}</span>
          </div>
          <button type="button" className={css.panelButton} onClick={onClose}>{t('sync.viewer.close')}</button>
        </header>
        <div className={css.viewerTabs} role="tablist">
          <button
            type="button"
            role="tab"
            className={css.tabButton}
            aria-selected={tab === 'sessions'}
            data-active={String(tab === 'sessions')}
            onClick={() => { setTab('sessions') }}
          >
            {t('sync.viewer.tab.sessions')}
          </button>
          <button
            type="button"
            role="tab"
            className={css.tabButton}
            aria-selected={tab === 'files'}
            data-active={String(tab === 'files')}
            onClick={() => { setTab('files') }}
          >
            {t('sync.viewer.tab.files')}
          </button>
        </div>

        {tab === 'sessions' && (
          <div className={css.viewerBody}>
            <div className={css.viewerList}>
              {sessionsError && <div className={css.panelError} role="alert">{t('sync.viewer.sessionsFailed')}</div>}
              {!sessionsLoading && !sessionsError && sessions.length === 0 && (
                <div className={css.panelEmpty}>{t('sync.viewer.emptySessions')}</div>
              )}
              {grouped.map(section => (
                <div key={section.key} className={css.viewerGroup}>
                  <div className={css.viewerGroupTitle}>{section.title}</div>
                  {section.sessions.map(session => (
                    <button
                      key={session.sessionId}
                      type="button"
                      className={css.sessionRow}
                      data-session-id={session.sessionId}
                      data-current={selectedId === session.sessionId ? 'true' : undefined}
                      onClick={() => { selectSession(session.sessionId) }}
                    >
                      <span className={css.sessionTitle}>{session.title}</span>
                      <span className={css.sessionMeta}>
                        {session.updatedAt !== undefined && formatTime(session.updatedAt) !== undefined
                          && <span>{t('sync.viewer.updatedAt', { time: formatTime(session.updatedAt) })}</span>}
                        {session.state !== undefined && <span>{fileStateText(session.state, t)}</span>}
                        {session.archived && <span className={css.sessionArchived}>{t('sync.viewer.archived')}</span>}
                      </span>
                    </button>
                  ))}
                </div>
              ))}
              {canLoadMoreSessions && (
                <button
                  type="button"
                  className={css.panelButton}
                  disabled={sessionsLoading}
                  onClick={() => { void loadBrief(sessions.length) }}
                >
                  {t('sync.viewer.loadMore')}
                </button>
              )}
            </div>
            <div className={css.viewerTranscript}>
              {selectedId === undefined
                ? <div className={css.panelEmpty}>{t('sync.viewer.sessionSelectHint')}</div>
                : (
                    <>
                      <div className={css.sessionHeader}>
                        {metaTitle !== undefined && <div>{t('sync.viewer.meta.title', { title: metaTitle })}</div>}
                        <div>{t('sync.viewer.meta.sessionId', { id: selectedId })}</div>
                        {metaState !== undefined && <div>{t('sync.viewer.meta.state', { state: fileStateText(metaState, t) })}</div>}
                      </div>
                      {detailError && <div className={css.panelError} role="alert">{t('sync.viewer.sessionFailed')}</div>}
                      {detailLoading && events.length === 0 && <div className={css.panelEmpty}>{t('sync.viewer.loading')}</div>}
                      {!detailLoading && !detailError && events.length === 0 && (
                        <div className={css.panelEmpty}>{t('sync.viewer.emptyEvents')}</div>
                      )}
                      {events.map((event, index) => {
                        const kind = eventKind(event)
                        const body = withLinks(eventText(event))
                        if (kind === 'tool' || kind === 'toolResult') {
                          return (
                            <details key={index} className={css.event} data-event-kind={kind}>
                              <summary className={css.eventRole}>{eventLabel(kind, t)}</summary>
                              <pre className={css.eventText}>{body}</pre>
                            </details>
                          )
                        }
                        return (
                          <div key={index} className={css.event} data-event-kind={kind}>
                            <div className={css.eventRole}>{eventLabel(kind, t)}</div>
                            <pre className={css.eventText}>{body}</pre>
                          </div>
                        )
                      })}
                      {canLoadMoreEvents && selectedId !== undefined && (
                        <button
                          type="button"
                          className={css.panelButton}
                          disabled={detailLoading}
                          onClick={() => { void loadDetail(selectedId, nextOffset ?? events.length, true) }}
                        >
                          {t('sync.viewer.loadMore')}
                        </button>
                      )}
                    </>
                  )}
            </div>
          </div>
        )}

        {tab === 'files' && (
          <div className={css.viewerBody}>
            <div className={css.viewerList}>
              <div className={css.viewerGroupTitle}>{t('sync.viewer.files.workspaceList')}</div>
              {workspaces.length === 0 && <div className={css.panelEmpty}>{t('sync.viewer.noWorkspaces')}</div>}
              {workspaces.map(workspace => (
                <button
                  key={workspace.workspaceId}
                  type="button"
                  className={css.sessionRow}
                  data-workspace-id={workspace.workspaceId}
                  data-current={workspaceId === workspace.workspaceId ? 'true' : undefined}
                  onClick={() => { selectWorkspace(workspace.workspaceId) }}
                >
                  <span className={css.sessionTitle}>{workspace.title || workspace.workspaceId}</span>
                  <span className={css.sessionMeta}>{workspace.path}</span>
                </button>
              ))}
            </div>
            <div className={css.viewerTranscript}>
              {workspaceId === undefined
                ? <div className={css.panelEmpty}>{t('sync.viewer.selectWorkspace')}</div>
                : (
                    <>
                      {filesError && <div className={css.panelError} role="alert">{t('sync.viewer.filesFailed')}</div>}
                      {filesLoading && filesPage === undefined && <div className={css.panelEmpty}>{t('sync.viewer.loading')}</div>}
                      {filesPage !== undefined && filesPage.files.length === 0 && (
                        <div className={css.panelEmpty}>{t('sync.viewer.emptyFiles')}</div>
                      )}
                      {filesPage !== undefined && filesPage.files.length > 0 && (
                        <>
                          <div className={css.sessionHeader}>
                            <div>{t('sync.viewer.filesTotal', { total: filesPage.total })}</div>
                            {filesPage.truncated && (
                              <div className={css.viewerWarning} role="note">
                                {t('sync.viewer.filesTruncated', { total: filesPage.total })}
                              </div>
                            )}
                          </div>
                          <ul className={css.fileList}>
                            {filesPage.files.map((file: FileEntry, index: number) => (
                              <li key={`${file.relPath}:${index}`} className={css.fileRow} data-kind={file.kind}>
                                <span className={css.filePath}>{file.relPath}</span>
                                {file.size !== undefined && <span className={css.fileSize}>{formatBytes(file.size, t)}</span>}
                              </li>
                            ))}
                          </ul>
                          {filesPage.truncated && <div className={css.viewerWarning}>{t('sync.workspaces.truncated')}</div>}
                          {canLoadMoreFiles && (
                            <button
                              type="button"
                              className={css.panelButton}
                              disabled={filesLoading}
                              onClick={() => { void loadFiles(workspaceId, filesPage.files.length) }}
                            >
                              {t('sync.viewer.loadMore')}
                            </button>
                          )}
                        </>
                      )}
                    </>
                  )}
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
