/**
 * 行内同步面板：范围勾选（前端预热 / 会话元数据 / 会话内容 / 工作区清单）、
 * 会话内容范围、进度/取消/重试、清理快照、快照根路径、配额，以及工作区列表
 * （查看清单 / 单工作区镜像到本机 / 移出本机）。任务在主机进程跑，面板只
 * 发请求与展示 overview 轮询结果。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { ClientLocaleKey, RuntimeT } from '../locales.ts'
import { createSyncApi } from './sync-api.ts'
import type { ViewerRequest } from './SnapshotViewer.tsx'
import type { HostNode } from './HostRow.tsx'
import {
  activeProgress, formatBytes, formatTime, lastSyncTime, SYNC_SCOPES,
  type ContentMode, type ContentScope, type NodeSyncState, type ScopeStatus, type SyncOverview,
  type SyncScope, type WorkspaceItem,
} from './sync-state.ts'
import css from './HostRow.module.css'

const RUNNING = new Set(['running', 'queued'])

type SyncPanelProps = {
  t: RuntimeT
  fetchImpl?: typeof fetch
  node: HostNode
  nodeTitle: string
  sync: NodeSyncState | undefined
  overview: SyncOverview | undefined
  onClose(): void
  onOpenViewer(request: ViewerRequest): void
  onRefresh(): void
}

function firstError(sync: NodeSyncState | undefined): string | undefined {
  if (sync === undefined) return undefined
  const scopes: ScopeStatus[] = [sync.frontend, sync.sessionsMeta, sync.sessionsContent, sync.workspaces, sync.files]
  for (const scope of scopes) {
    if (scope.error !== undefined && scope.error !== '') return scope.error
  }
  if (sync.activeJob?.error !== undefined && sync.activeJob.error !== '') return sync.activeJob.error
  return undefined
}

function isRunning(sync: NodeSyncState | undefined): boolean {
  if (sync === undefined) return false
  if (sync.activeJob !== undefined && sync.activeJob.state !== undefined && RUNNING.has(sync.activeJob.state)) return true
  return [sync.frontend, sync.sessionsMeta, sync.sessionsContent, sync.workspaces, sync.files]
    .some(scope => RUNNING.has(scope.state))
}

function hasIssue(sync: NodeSyncState | undefined): boolean {
  if (sync === undefined) return false
  if (sync.activeJob?.state === 'failed') return true
  return [sync.frontend, sync.sessionsMeta, sync.sessionsContent, sync.workspaces, sync.files]
    .some(scope => scope.state === 'failed' || scope.state === 'partial' || scope.state === 'cancelled')
}

function progressDetail(progress: ScopeStatus | undefined): { percent: number; done: number; total: number; bytes: number; totalBytes: number } {
  return {
    percent: progress?.percent ?? 0,
    done: progress?.done ?? 0,
    total: progress?.total ?? 0,
    bytes: progress?.bytes ?? 0,
    totalBytes: progress?.totalBytes ?? 0,
  }
}

export function SyncPanel({
  t, fetchImpl, node, nodeTitle, sync, overview, onClose, onOpenViewer, onRefresh,
}: SyncPanelProps): ReactElement {
  const api = useMemo(() => createSyncApi(fetchImpl ?? ((input, init) => globalThis.fetch(input, init))), [fetchImpl])
  const [scopes, setScopes] = useState<Record<SyncScope, boolean>>({
    frontend: true, sessionsMeta: true, sessionsContent: true, workspaces: true,
  })
  const [contentMode, setContentMode] = useState<ContentMode>('workspace')
  const [selectedWorkspaces, setSelectedWorkspaces] = useState<string[]>([])
  const [workspaces, setWorkspaces] = useState<WorkspaceItem[] | undefined>()
  const [workspacesError, setWorkspacesError] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [notice, setNotice] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [pendingDelete, setPendingDelete] = useState(false)
  const [pendingMirror, setPendingMirror] = useState<string | undefined>()
  const [pendingRemove, setPendingRemove] = useState<string | undefined>()
  const [copied, setCopied] = useState(false)
  const alive = useRef(true)
  const enabled = overview !== undefined && overview.enabled

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const loadWorkspaces = useCallback(async (): Promise<void> => {
    const list = await api.workspaces(node.nodeId)
    if (!alive.current) return
    if (list === undefined) {
      setWorkspacesError(true)
      return
    }
    setWorkspacesError(false)
    setWorkspaces(list)
  }, [api, node.nodeId])

  const workspacesStamp = sync?.workspaces.updatedAt
  useEffect(() => {
    if (!enabled) return
    void loadWorkspaces()
  }, [enabled, loadWorkspaces, workspacesStamp])

  const running = isRunning(sync)
  const job = sync?.activeJob
  const runningJob = job !== undefined && job.state !== undefined && RUNNING.has(job.state)
  const progress = activeProgress(sync)
  const detail = progressDetail(progress)
  const percent = runningJob && job?.percent !== undefined ? job.percent : detail.percent
  const latest = lastSyncTime(sync)
  const latestText = formatTime(latest)
  const errorText = error ?? firstError(sync)
  const quota = sync?.quota ?? overview?.quota

  const toggleScope = (scope: SyncScope): void => {
    setScopes(previous => ({ ...previous, [scope]: !previous[scope] }))
  }

  const toggleWorkspace = (workspaceId: string): void => {
    setSelectedWorkspaces(previous => previous.includes(workspaceId)
      ? previous.filter(id => id !== workspaceId)
      : [...previous, workspaceId])
  }

  async function start(): Promise<void> {
    const chosen = SYNC_SCOPES.filter(scope => scopes[scope])
    if (chosen.length === 0) return
    let content: ContentScope | undefined
    if (scopes.sessionsContent) {
      if (contentMode === 'selected' && selectedWorkspaces.length === 0) {
        setError(t('sync.content.selectedEmpty'))
        return
      }
      content = { mode: contentMode }
      if (contentMode === 'selected') content.workspaceIds = [...selectedWorkspaces]
    }
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    const result = await api.start(node.nodeId, chosen, content)
    if (!alive.current) return
    setBusy(false)
    if (!result.ok) {
      setError(result.error !== undefined
        ? t('sync.startFailed', { error: result.error }) : t('sync.startFailedGeneric'))
      return
    }
    onRefresh()
  }

  async function cancel(): Promise<void> {
    setBusy(true)
    setError(undefined)
    const result = await api.cancel(node.nodeId)
    if (!alive.current) return
    setBusy(false)
    if (!result.ok) {
      setError(t('sync.cancelFailed'))
      return
    }
    onRefresh()
  }

  async function retry(): Promise<void> {
    setBusy(true)
    setError(undefined)
    const result = await api.retry(node.nodeId)
    if (!alive.current) return
    setBusy(false)
    if (!result.ok) {
      setError(t('sync.retryFailed'))
      return
    }
    onRefresh()
  }

  async function removeSnapshot(): Promise<void> {
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    const result = await api.deleteSnapshot(node.nodeId, 'all')
    if (!alive.current) return
    setBusy(false)
    setPendingDelete(false)
    if (!result.ok) {
      setError(t('sync.action.deleteFailed'))
      return
    }
    setNotice(t('sync.action.deleteDone'))
    setWorkspaces([])
    onRefresh()
  }

  async function confirmMirror(workspaceId: string): Promise<void> {
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    const result = await api.mirror(node.nodeId, workspaceId)
    if (!alive.current) return
    setBusy(false)
    setPendingMirror(undefined)
    if (!result.ok) {
      setError(t('sync.workspaces.mirrorFailed'))
      return
    }
    setNotice(t('sync.workspaces.mirrorStarted'))
    onRefresh()
    void loadWorkspaces()
  }

  async function removeMirror(workspaceId: string): Promise<void> {
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    const result = await api.mirrorRemove(node.nodeId, workspaceId)
    if (!alive.current) return
    setBusy(false)
    setPendingRemove(undefined)
    if (!result.ok) {
      setError(t('sync.workspaces.mirrorRemoveFailed'))
      return
    }
    onRefresh()
    void loadWorkspaces()
  }

  async function copyRoot(): Promise<void> {
    if (overview?.snapshotRoot === undefined) return
    try {
      await navigator.clipboard.writeText(overview.snapshotRoot)
      if (alive.current) setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <section
      className={css.panel}
      data-sync-panel={node.nodeId}
      role="region"
      aria-label={t('sync.panel.title', { title: nodeTitle })}
    >
      <header className={css.panelHeader}>
        <strong className={css.panelTitle}>{t('sync.panel.title', { title: nodeTitle })}</strong>
        <button type="button" className={css.panelButton} onClick={onClose}>{t('sync.panel.close')}</button>
      </header>

      {!enabled
        ? <div className={css.panelEmpty}>{t('sync.panel.disabled')}</div>
        : (
            <>
              <div className={css.panelSection}>
                <div className={css.panelLabel}>{t('sync.progress.label')}</div>
                <div
                  className={css.progressTrack}
                  role="progressbar"
                  aria-label={t('sync.progress.label')}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percent}
                >
                  <div className={css.progressFill} style={{ width: `${percent}%` }} />
                </div>
                <div className={css.progressMeta}>
                  <span>{t('sync.progress.percent', { percent })}</span>
                  {(detail.total > 0 || detail.done > 0) && (
                    <span>{t('sync.progress.items', { done: detail.done, total: detail.total })}</span>
                  )}
                  {(detail.bytes > 0 || detail.totalBytes > 0) && (
                    <span>
                      {formatBytes(detail.bytes, t)}
                      {' / '}
                      {formatBytes(detail.totalBytes, t)}
                    </span>
                  )}
                </div>
                {runningJob && job?.phase !== undefined && (
                  <div className={css.progressLine}>{t('sync.progress.phase', { phase: job.phase })}</div>
                )}
                {runningJob && job?.current !== undefined && (
                  <div className={css.progressLine}>{t('sync.progress.current', { current: job.current })}</div>
                )}
                <div className={css.progressLine}>
                  {latestText !== undefined ? t('sync.lastSync', { time: latestText }) : t('sync.lastSyncNever')}
                </div>
                {quota !== undefined && (
                  <div className={css.progressLine}>
                    {quota.usedBytes !== undefined && quota.maxBytes !== undefined
                      ? t('sync.quota', { used: formatBytes(quota.usedBytes, t), max: formatBytes(quota.maxBytes, t) })
                      : quota.usedBytes !== undefined
                        ? t('sync.quota.usedOnly', { used: formatBytes(quota.usedBytes, t) })
                        : undefined}
                  </div>
                )}
                {errorText !== undefined && <div className={css.panelError} role="alert">{t('sync.error', { error: errorText })}</div>}
                {notice !== undefined && <div className={css.panelNotice} role="status">{notice}</div>}
                <div className={css.panelActions}>
                  <button
                    type="button"
                    className={css.primaryButton}
                    disabled={busy || running}
                    onClick={() => { void start() }}
                  >
                    {t('sync.action.start')}
                  </button>
                  {running && (
                    <button type="button" className={css.panelButton} disabled={busy} onClick={() => { void cancel() }}>
                      {t('sync.action.cancel')}
                    </button>
                  )}
                  {!running && hasIssue(sync) && (
                    <button type="button" className={css.panelButton} disabled={busy} onClick={() => { void retry() }}>
                      {t('sync.action.retry')}
                    </button>
                  )}
                  <button type="button" className={css.panelButton} onClick={() => { setError(undefined); void loadWorkspaces(); onRefresh() }}>
                    {t('sync.action.refresh')}
                  </button>
                  <button
                    type="button"
                    className={css.panelButton}
                    onClick={() => { onOpenViewer({ nodeId: node.nodeId, nodeTitle, tab: 'sessions' }) }}
                  >
                    {t('sync.action.viewSnapshot')}
                  </button>
                </div>
              </div>

              <div className={css.panelSection}>
                <div className={css.panelLabel}>{t('sync.panel.scopes')}</div>
                {SYNC_SCOPES.map(scope => (
                  <label key={scope} className={css.checkRow}>
                    <input
                      type="checkbox"
                      checked={scopes[scope]}
                      onChange={() => { toggleScope(scope) }}
                    />
                    <span>{t(`sync.scope.${scope}` as ClientLocaleKey)}</span>
                    {scope === 'frontend' && (
                      <span className={css.hintText}>{t('sync.scope.frontendHint')}</span>
                    )}
                  </label>
                ))}
                {scopes.sessionsContent && (
                  <div className={css.contentScope}>
                    <div className={css.panelLabel}>{t('sync.content.mode')}</div>
                    {(['workspace', 'all', 'selected'] as const).map(mode => (
                      <label key={mode} className={css.checkRow}>
                        <input
                          type="radio"
                          name={`sync-content-mode-${node.nodeId}`}
                          checked={contentMode === mode}
                          onChange={() => { setContentMode(mode) }}
                        />
                        <span>{t(`sync.content.${mode}` as ClientLocaleKey)}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              <div className={css.panelSection}>
                <div className={css.panelHeader}>
                  <div className={css.panelLabel}>{t('sync.workspaces.title')}</div>
                  {workspacesError && <div className={css.panelError} role="alert">{t('sync.workspaces.loadFailed')}</div>}
                </div>
                {workspaces !== undefined && workspaces.length === 0 && (
                  <div className={css.panelEmpty}>{t('sync.workspaces.empty')}</div>
                )}
                {workspaces?.map(workspace => {
                  const title = workspace.title || workspace.path || workspace.workspaceId
                  const stateKey = `sync.workspaces.fileState.${workspace.filesState}` as ClientLocaleKey
                  const mirrored = workspace.filesState === 'mirrored' || workspace.mirroredAt !== undefined
                  const mirroring = workspace.filesState === 'mirroring'
                  return (
                    <div key={workspace.workspaceId} className={css.workspaceRow} data-workspace-id={workspace.workspaceId}>
                      <div className={css.workspaceMain}>
                        {contentMode === 'selected' && scopes.sessionsContent && (
                          <input
                            type="checkbox"
                            aria-label={t('sync.workspaces.select', { title })}
                            checked={selectedWorkspaces.includes(workspace.workspaceId)}
                            onChange={() => { toggleWorkspace(workspace.workspaceId) }}
                          />
                        )}
                        <div className={css.workspaceInfo}>
                          <div className={css.workspaceTitle}>{title}</div>
                          {workspace.path !== '' && <div className={css.workspacePath}>{workspace.path}</div>}
                          <div className={css.workspaceMeta}>
                            {workspace.sessionCount !== undefined && (
                              <span>{t('sync.workspaces.sessions', { n: workspace.sessionCount })}</span>
                            )}
                            <span>{t(stateKey)}</span>
                            {workspace.truncated && <span className={css.warnText}>{t('sync.workspaces.truncated')}</span>}
                            {mirrored && workspace.mirroredAt !== undefined && formatTime(workspace.mirroredAt) !== undefined && (
                              <span>{t('sync.workspaces.mirrored', {
                                size: formatBytes(workspace.bytes, t), time: formatTime(workspace.mirroredAt) ?? '',
                              })}</span>
                            )}
                            {mirroring && <span>{t('sync.workspaces.mirroring')}</span>}
                          </div>
                        </div>
                      </div>
                      <div className={css.workspaceActions}>
                        <button
                          type="button"
                          className={css.panelButton}
                          onClick={() => { onOpenViewer({ nodeId: node.nodeId, nodeTitle, tab: 'files', workspaceId: workspace.workspaceId }) }}
                        >
                          {t('sync.workspaces.viewFiles')}
                        </button>
                        {!mirrored && !mirroring && pendingMirror !== workspace.workspaceId && (
                          <button type="button" className={css.panelButton} onClick={() => { setPendingMirror(workspace.workspaceId) }}>
                            {t('sync.workspaces.mirror')}
                          </button>
                        )}
                        {pendingMirror === workspace.workspaceId && (
                          <>
                            <button
                              type="button"
                              className={css.primaryButton}
                              disabled={busy}
                              onClick={() => { void confirmMirror(workspace.workspaceId) }}
                            >
                              {t('sync.workspaces.mirrorConfirm')}
                            </button>
                            <button type="button" className={css.panelButton} onClick={() => { setPendingMirror(undefined) }}>
                              {t('sync.workspaces.mirrorCancel')}
                            </button>
                          </>
                        )}
                        {mirrored && pendingRemove !== workspace.workspaceId && (
                          <button type="button" className={css.panelButton} onClick={() => { setPendingRemove(workspace.workspaceId) }}>
                            {t('sync.workspaces.mirrorRemove')}
                          </button>
                        )}
                        {pendingRemove === workspace.workspaceId && (
                          <>
                            <button
                              type="button"
                              className={css.primaryButton}
                              disabled={busy}
                              onClick={() => { void removeMirror(workspace.workspaceId) }}
                            >
                              {t('sync.workspaces.mirrorRemoveConfirm')}
                            </button>
                            <button type="button" className={css.panelButton} onClick={() => { setPendingRemove(undefined) }}>
                              {t('sync.workspaces.mirrorRemoveCancel')}
                            </button>
                          </>
                        )}
                      </div>
                      {pendingMirror === workspace.workspaceId && (
                        <div className={css.workspaceHint}>
                          {t('sync.workspaces.mirrorHint')}
                          {' '}
                          {t('sync.workspaces.files', { n: workspace.entries })}
                          {' · '}
                          {formatBytes(workspace.bytes, t)}
                        </div>
                      )}
                      {pendingRemove === workspace.workspaceId && (
                        <div className={css.workspaceHint}>{t('sync.workspaces.mirrorRemoveHint')}</div>
                      )}
                    </div>
                  )
                })}
              </div>

              <div className={css.panelSection}>
                {overview?.snapshotRoot !== undefined && (
                  <div className={css.rootLine}>
                    <span className={css.workspacePath}>{t('sync.snapshotRoot', { path: overview.snapshotRoot })}</span>
                    <button type="button" className={css.panelButton} onClick={() => { void copyRoot() }}>
                      {copied ? t('sync.action.copied') : t('sync.action.copyRoot')}
                    </button>
                  </div>
                )}
                {pendingDelete
                  ? (
                      <div className={css.panelActions}>
                        <span className={css.warnText}>{t('sync.action.deleteHint')}</span>
                        <button
                          type="button"
                          className={css.primaryButton}
                          disabled={busy}
                          onClick={() => { void removeSnapshot() }}
                        >
                          {t('sync.action.deleteConfirm')}
                        </button>
                        <button type="button" className={css.panelButton} onClick={() => { setPendingDelete(false) }}>
                          {t('sync.action.deleteCancel')}
                        </button>
                      </div>
                    )
                  : (
                      <button type="button" className={css.panelButton} onClick={() => { setPendingDelete(true) }}>
                        {t('sync.action.delete')}
                      </button>
                    )}
              </div>
            </>
          )}
    </section>
  )
}
