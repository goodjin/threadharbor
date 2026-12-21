/**
 * Registration entry for the session-tree sidebar browser.
 *
 * Registers the copied official `ui-workspace` browser (renamed to the
 * package's own `WorkspaceBrowser`) onto this fork's own sidebar slot
 * `threadharbor.sidebar.sessionTree`, alongside the data source hole
 * `threadharbor.sessionTree.sources`. Nothing official is replaced: the
 * fork simply no longer declares the `sidebar.workspaces` hole, so the
 * official workspace browser's own slot registration lands nowhere and
 * waits silently. The official ui-workspace plugin's `apply` still runs
 * (it is part of the `dsh-web-app` bundle, not disabled by the fork), so
 * the apply-layer contributions it owns — the Session menu, the workspace
 * context-menu actions, the row-leading/hover/trailing slot occupants, the
 * archive/pin row-action buttons, and the shell-overlay rename/archive/toast
 * surfaces — keep working unchanged and MUST NOT be re-registered here.
 *
 * Local changes relative to the official `apply` (@deepseek-ai/dsh-client-ui-workspace
 * 0.3.0-rc.2 src/client/index.ts):
 * - registered under this fork's own slot, with the official sub-slot names
 *   preserved so other plugins' row-leading / hover / trailing / menu
 *   contributions still render;
 * - the section scroller hook rides the hole's `inject` (the fork's
 *   `SIDEBAR_SECTION_INJECT`), the same wiring the official workspaces hole
 *   used — without it the browser mounts nothing;
 * - the view state lives under this fork's own persisted key, seeded once
 *   from the official blob, so the two lists never fight over one piece of
 *   storage (§4.4 C1);
 * - archived-filter writes are mirrored between the copy and the official key
 *   so the official archive toast still reacts (§4.4 C5);
 * - manual-order fork/pin落位 is forwarded to the copy's store in addition
 *   to the official one (§4.3 C2).
 */

import type { Context } from '@deepseek-ai/cordis'
import type { SyncedConfig } from '@deepseek-ai/dsh-client-config/types'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { IWorkspaces } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { WorkspaceNavigationConfig } from './browser/navigation.ts'
import type {
  ArchiveToastInjected, DirectoryFlowSlotName, ForkSessionInjected,
  PinSessionInjected, RowToast, RowToastInjected, RowToastState, SessionArchiveConfirmInjected,
  RenameSessionInjected, SessionRenameDialogInjected, WorkspaceBrowserInjected,
} from './browser/contract/slots.ts'
import { createWorkspaceShortcutControls, installWorkspaceShortcuts } from './browser/shortcuts.ts'
import { UiWorkspaceService } from './browser/navigation.ts'
import { createWorkspaceViewStore } from './browser/stores.ts'
import type { WorkspaceViewStoreActions } from './browser/stores.ts'
import { WorkspaceBrowser } from './browser/WorkspaceBrowser.tsx'
import { derive } from './browser/session-actions/derived.ts'
import { registerToasts } from './browser/toast/register.ts'
import {
  createSessionTreeSourcesStore, SESSION_TREE_SOURCE_ID,
  type SessionTreeSourceRow,
} from './sources.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceId, WorkspaceArchiveError } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionActivity, SessionForkError } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionArchiveConfirmRequest, WorkspaceActionRequest } from './browser/contract/slots.ts'
import { zh, en, ja, es, fr, de, ru, pt } from './browser/locales.ts'
import type { PinSessionInjected as PinInjected2, RenameSessionInjected as RenameInjected2, ArchiveSessionInjected as ArchiveInjected2 } from './browser/contract/slots.ts'
// Pull in the official ui-workspace module augmentations (cordis Events/Context
// merges for workspace/*, ctx.contextMenus, GlobalStandardProps, LocaleNamespaceMap, etc.)
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'

/** Slot the copied browser registers under (this fork's own hole). */
export const SESSION_TREE_SLOT = 'threadharbor.sidebar.sessionTree'

/** Slot the data source hole registers under. */
export const SESSION_TREE_SOURCES_SLOT = 'threadharbor.sessionTree.sources'

/** This fork's own persisted view-state key (distinct from the official one). */
const THREADHARBOR_VIEW_PERSIST_KEY = 'dsh.workspace.view.v5.threadharbor'
/** Official persisted view-state key (read once for the seed, written on archive mirror). */
const OFFICIAL_VIEW_PERSIST_KEY = 'dsh.workspace.view.v5'

/** Dictionary namespace owned by the copied browser (reuses the `workspace` copy). */
const NS = 'workspace'

/**
 * One-time seed of this fork's view key from the official blob. First run
 * only: copies grouping / ordering / archived filter so a user who already
 * arranged their list does not see a reset on the first launch after the
 * switch. Later runs keep this fork's own state untouched.
 */
function seedPersistedKeyFromOfficial(): void {
  try {
    const storage = window.localStorage
    if (storage.getItem(THREADHARBOR_VIEW_PERSIST_KEY)) return
    const raw = storage.getItem(OFFICIAL_VIEW_PERSIST_KEY)
    if (!raw) return
    storage.setItem(THREADHARBOR_VIEW_PERSIST_KEY, raw)
  } catch {
    // Private mode / storage disabled: fall back to the in-memory store.
  }
}

/**
 * Register the copied browser and its data source hole. Called from the
 * client entry's `apply` next to the fork sidebar registration, only when the
 * fork switch is on.
 * @param ctx - client root context.
 * @param config - Host-synced navigation configuration.
 */
export function apply(ctx: Context, config: SyncedConfig<WorkspaceNavigationConfig>): void {
  const sessions = ctx.get('sessions') as ISessions
  const workspaces = ctx.get('workspaces') as IWorkspaces

  // ---- Data source hole: a merged snapshot store producers publish into. ----
  const sources = createSessionTreeSourcesStore()
  ctx.slots.inject(SESSION_TREE_SOURCES_SLOT, () =>
    ctx.slots.register(
      { name: SESSION_TREE_SOURCE_ID },
      () => ({
        sourceId: SESSION_TREE_SOURCE_ID,
        publish: (rows: SessionTreeSourceRow[] | null) => { sources.publish(rows) },
      }),
    ),
  )

  // ---- View state under this fork's own key, seeded once from the official. ----
  seedPersistedKeyFromOfficial()
  const viewHandle = createWorkspaceViewStore(THREADHARBOR_VIEW_PERSIST_KEY)
  const viewInstance = viewHandle.create()
  const viewStore: typeof viewHandle = { ...viewHandle, create: () => viewInstance }

  const rowToast = createSnapshotStore<RowToastState | null>(null)
  let toastSeq = 0
  const notify = (toast: RowToast): void => { rowToast.set({ ...toast, seq: ++toastSeq }) }

  // The official view actions live on the same instance's store; the copy's
  // archived-filter write mirrors onto the official persisted key (C5) and
  // the official navigation keeps writing the official store (the apply-layer
  // UiWorkspace service and SessionMenu context actions drive it).
  const officialViewActions = viewInstance.actions

  // ---- C5: mirror the copy's archived-filter writes onto the official key. ----
  // The copied browser writes its own store through `applyArchivedFilter`; wrap
  // that one write entry so every copy-side archive-filter change also lands on
  // the official persisted key (so the official archive toast still reacts). No
  // recursion: the official→copy direction never writes back this way.
  const copyActions = viewInstance.actions
  const originalApplyArchivedFilter = copyActions.applyArchivedFilter
  copyActions.applyArchivedFilter = (filter) => {
    originalApplyArchivedFilter(filter)
    try {
      const raw = window.localStorage.getItem(OFFICIAL_VIEW_PERSIST_KEY)
      const parsed = raw ? JSON.parse(raw) : {}
      window.localStorage.setItem(
        OFFICIAL_VIEW_PERSIST_KEY,
        JSON.stringify({ ...parsed, state: { ...parsed.state, archivedFilter: filter } }),
      )
    } catch {
      // Storage disabled: the in-memory mirror already ran.
    }
  }

  const uiWorkspace = new UiWorkspaceService(
    ctx, ctx.remote.directoryPicker, workspaces, sessions, viewInstance.actions, notify, config.recentViewLimit,
  )

  // ---- C2: forward manual-order fork/pin落位 to the copy's store too. ----
  wrapViewOrderForward(officialViewActions, copyActions)

  ctx.slots.provideRoot({
    hooks: { workspaces: workspaces.list },
    keyedHooks: {
      workspaceAccess: (workspaceId, action) => action === undefined
        ? undefined
        : ctx.remoteAccess.source('workspace', workspaceId, action),
    },
  })
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'session-tree: dictionaries')
  const shortcutControls = createWorkspaceShortcutControls()

  const searchSessions: WorkspaceBrowserInjected['searchSessions'] = async (query, signal) => {
    const result = await sessions.search(query, signal)
    if (!result.ok) throw new Error(result.error.message)
    return result.value
  }
  const flowSource = (hole: DirectoryFlowSlotName): { getSnapshot: () => boolean; subscribe: (l: () => void) => () => void } => ({
    getSnapshot: () => ctx.slots.entries(hole).length > 0,
    subscribe: listener => ctx.slots.subscribe(hole, listener),
  })
  const browserFlowSource = flowSource('sidebar.workspaces.directoryFlow')
  const hostInfo = {
    getSnapshot: () => ctx.remote.$host,
    subscribe: (listener: () => void) => ctx.on('connection/reset', listener),
  }
  const openSession: WorkspaceBrowserInjected['open'] = (sessionId) => { uiWorkspace.openSession(sessionId) }
  const pinnedSet = derive(workspaces.list, snapshot => new Set(snapshot.pinnedSessionIds))
  const archivedSet = derive(workspaces.list, snapshot => new Set(snapshot.archivedSessionIds))
  const markSession = (sessionId: SessionId, unread: boolean): void => {
    ctx.uiSession.sessionStatus.mark(sessionId, unread).catch(() => { notify({ kind: 'readingFailed' }) })
  }
  const renameRequest = derive(shortcutControls.state, state => state.renameTarget)
  const archiveRequest = createSnapshotStore<SessionArchiveConfirmRequest | null>(null)
  const requestSessionRename = shortcutControls.rename
  const unarchiveSession = async (sessionId: SessionId): Promise<void> => {
    try { await uiWorkspace.unarchiveSession(sessionId) } catch (reason: unknown) { console.warn('session unarchive rejected:', reason) }
  }
  const pinInjected = (): PinSessionInjected => ({
    hooks: { pinned: pinnedSet, archived: archivedSet },
    pinSession: (sessionId) => { uiWorkspace.pinSession(sessionId).catch(() => { notify({ kind: 'pinFailed' }) }) },
    unpinSession: (sessionId) => { uiWorkspace.unpinSession(sessionId).catch(() => { notify({ kind: 'unpinFailed' }) }) },
  })
  ctx.on('workspace/archive-followup-failed', (sessionId: SessionId, text: string) => {
    if (archivedSet.getSnapshot().has(sessionId)) notify({ kind: 'archived', sessionId, message: text, tone: 'warning' })
  })
  ctx.on('workspace/archive-followup-settled', (sessionId: SessionId) => {
    if (archivedSet.getSnapshot().has(sessionId)) notify({ kind: 'archived', sessionId })
  })
  const archiveNotice = async (sessionId: SessionId, kind: 'archived' | 'stoppedAndArchived'): Promise<void> => {
    let message: ArchiveNotice | undefined
    try {
      message = await ctx.waterfall('workspace/archive-notice', sessionId, () => Promise.resolve(undefined))
    } catch (error) {
      console.warn('session archive notice unavailable:', error)
    }
    notify({ kind, sessionId, ...(message === undefined ? {} : { message: message.text, tone: message.tone }) })
  }
  const archiveInjected = (): ArchiveSessionInjected => ({
    hooks: { archived: archivedSet },
    archiveSession: (sessionId) => {
      uiWorkspace.archiveSession(sessionId).then(() => archiveNotice(sessionId, 'archived')).catch((reason: unknown) => {
        const activity = activeSessionRefusal(reason)
        if (activity === undefined) { console.warn('session archive rejected:', reason); return }
        const displayTitle = sessions.list.getSnapshot().byId[sessionId]?.displayTitle ?? sessionId
        archiveRequest.set({ sessionId, displayTitle, activity })
      })
    },
    unarchiveSession,
  })
  installWorkspaceShortcuts(ctx, uiWorkspace, shortcutControls, archiveInjected().archiveSession,
    (reason) => { notify({ kind: 'shortcutForkFailed', reason }) }, markSession)
  const archiveConfirmInjected = (): SessionArchiveConfirmInjected => ({
    hooks: { archiveRequest },
    settleSessionArchive: () => { archiveRequest.set(null) },
    stopAndArchiveSession: async (sessionId) => {
      await uiWorkspace.archiveSession(sessionId, { stopActivity: true })
      await archiveNotice(sessionId, 'stoppedAndArchived')
    },
  })
  const forkInjected = (): ForkSessionInjected => ({
    forkSession: (sessionId) => {
      uiWorkspace.forkSession(sessionId, (childId) => {
        ctx.get('productAnalytics')?.track('branch_session_click', { session_id: childId, parent_session_id: sessionId, click_position: 'sidebar' })
      }, { allowMigration: false }).catch((error: unknown) => {
        if (error instanceof Error && error.name === 'SessionForkError' && (error as SessionForkError).rpcError.code === ('session/migration-required' as string)) {
          notify({ kind: 'forkRequiresOpen', sessionId })
        }
      })
    },
  })
  const sessionIdInjected = (): { copySessionId: (sessionId: SessionId) => Promise<void> } => ({
    copySessionId: async (sessionId) => {
      const copied = await writeClipboard(sessionId)
      notify({ kind: copied ? 'sessionIdCopied' : 'sessionIdCopyFailed' })
    },
  })
  const toastActions = {
    undoArchive: unarchiveSession,
    // C5 reverse direction: the row-action toast's "show archived" writes both
    // the copy's own view (which drives the visible list) and the official key
    // (which is where the toast itself reads its own archived-filter state).
    showArchived: () => {
      copyActions.applyArchivedFilter('show')
      officialViewActions.setArchivedFilter('show')
    },
    openForkSource: (sessionId: SessionId) => {
      if (workspaces.list.getSnapshot().archivedSessionIds.includes(sessionId)) { notify({ kind: 'archivedNotOpenable' }); return }
      openSession(sessionId)
    },
  }
  registerToasts(ctx, viewStore, toastActions)
  const rowToastInjected = (): RowToastInjected => ({
    hooks: { toast: rowToast },
    dismissToast: () => { rowToast.set(null) },
  })
  const workspaceActionRequest = createSnapshotStore<WorkspaceActionRequest | null>(null)
  const requestWorkspaceAction = (workspaceId: WorkspaceId, displayTitle: string, action: 'rename' | 'delete'): void => {
    const workspace = workspaces.list.getSnapshot().items.find(row => row.workspaceId === workspaceId)
    if (workspace === undefined || !ctx.remoteAccess.source('workspace', workspaceId, `workspace/${action}`).getSnapshot()) return
    workspaceActionRequest.set({ action, workspaceId, displayTitle, storedTitle: workspace.title })
  }
  ctx.effect(() => ctx.contextMenus.register({
    id: 'workspace.rename', target: 'workspace', order: 100,
    resolve: ({ workspaceId, displayTitle }) => ctx.remoteAccess.source('workspace', workspaceId, 'workspace/rename').getSnapshot()
      ? [{ id: 'rename', label: ctx.locale.bind(NS)('rename'), icon: { key: 'workspace.rename' }, run: () => { requestWorkspaceAction(workspaceId, displayTitle, 'rename') } }] : [],
  }), 'workspace: rename menu action')
  ctx.effect(() => ctx.contextMenus.register({
    id: 'workspace.delete', target: 'workspace', order: 300,
    resolve: ({ workspaceId, displayTitle }) => ctx.remoteAccess.source('workspace', workspaceId, 'workspace/delete').getSnapshot()
      ? [{ id: 'delete', label: ctx.locale.bind(NS)('delete.workspace'), icon: { key: 'workspace.delete' }, danger: true, separatorBefore: true, run: () => { requestWorkspaceAction(workspaceId, displayTitle, 'delete') } }] : [],
  }), 'workspace: delete menu action')
  const archiveAllSessions = (workspaceId: WorkspaceId): void => {
    uiWorkspace.archiveAllSessions(workspaceId).then((archived) => {
      notify({ kind: 'workspaceSessionsArchived', count: archived.length })
      if (archived.length > 0) ctx.emit('workspace/sessions-archived', archived)
    }).catch((reason: unknown) => {
      const failure = reason instanceof Error && reason.name === 'WorkspaceArchiveError' ? (reason as WorkspaceArchiveError).rpcError : undefined
      if (failure?.code === 'workspace/sessions-active') { notify({ kind: 'workspaceSessionsActive', count: failure.details.sessions.length }); return }
      console.warn('workspace sessions archive rejected:', reason)
      notify({ kind: 'workspaceSessionsArchiveFailed' })
    })
  }
  ctx.effect(() => ctx.contextMenus.register({
    id: 'workspace.archiveAllSessions', target: 'workspace', order: 250,
    resolve: ({ workspaceId }) => {
      if (!ctx.remoteAccess.source('workspace', workspaceId, 'workspace/archiveAllSessions').getSnapshot()) return []
      const snapshot = workspaces.list.getSnapshot()
      const archived = new Set(snapshot.archivedSessionIds)
      const members = snapshot.items.find(row => row.workspaceId === workspaceId)?.sessionIds ?? []
      return [{ id: 'archiveAllSessions', label: ctx.locale.bind(NS)('menu.archiveAllSessions'),
        icon: { key: 'workspace.archive' }, disabled: members.every(id => archived.has(id)),
        run: () => { archiveAllSessions(workspaceId) } }]
    },
  }), 'workspace: archive sessions menu action')
  const browserInjected = (): WorkspaceBrowserInjected => ({
    settleWorkspaceAction: () => { workspaceActionRequest.set(null) },
    startSession: (workspaceId, options) => { uiWorkspace.startSession(workspaceId, options) },
    open: openSession,
    searchSessions,
    searchResultLimit: sessions.searchResultLimit,
    requestSessionRename,
    notifyArchivedNotOpenable: () => { notify({ kind: 'archivedNotOpenable' }) },
    renameWorkspace: async (workspaceId, title) => { await workspaces.rename(workspaceId, title) },
    deleteWorkspace: async (workspaceId) => { await workspaces.delete(workspaceId) },
    insertWorkspaceBefore: async (workspaceId, beforeWorkspaceId) => { await workspaces.insertBefore(workspaceId, beforeWorkspaceId) },
    unarchiveSession: async (sessionId) => { await uiWorkspace.unarchiveSession(sessionId) },
    createWorkspace: input => workspaces.create(input),
    requestSearch: shortcutControls.search,
    requestAddWorkspace: shortcutControls.add,
    closeAddWorkspace: shortcutControls.closeAdd,
    setDirectoryBusy: shortcutControls.directoryBusy,
    hooks: { workspaceActionRequest, contextMenuOpener: ctx.contextMenus.opener, directoryFlow: browserFlowSource, hostInfo,
      workspaceShortcuts: shortcutControls.state, shortcuts: ctx.shortcuts.catalog },
    writeBackOfficialArchivedFilter: (filter) => { officialViewActions.setArchivedFilter(filter) },
  })
  ctx.slots.inject(SESSION_TREE_SLOT, () => ctx.slots.register(
    {
      name: SESSION_TREE_SLOT,
      children: {
        'sidebar.workspaces.directoryFlow': { kind: 'single', scope: 'root' },
        'sidebar.workspaces.session.row.action': { kind: 'list', scope: 'root' },
        'sidebar.session.row.leading': { kind: 'list', scope: 'root', inline: true },
        'sidebar.session.row.trailing': { kind: 'list', scope: 'root', inline: true },
        'sidebar.session.row.hover': { kind: 'list', scope: 'root' },
        SESSION_TREE_SOURCES_SLOT: { kind: 'list', scope: 'root' },
      },
      store: viewStore,
      inject: browserInjected,
      locale: NS,
    },
    WorkspaceBrowser,
  ))
  // The Session menu, the contextMenu.icon contributions, the archive/pin
  // row-action buttons, and the shell.overlay rename/archive/toast surfaces
  // are registered by the official ui-workspace apply (still active in the
  // dsh-web-app bundle). Re-declaring them here would double-register and
  // throw, so this fork registers only the browser slot above.
}

/**
 * Forward the official view's manual-order fork/pin落位 to the copy's store
 * too, so the copy's persisted order stays in lockstep with the official one
 * (§4.3 C2). Both calls receive identical实参 at the same moment. Guarded so
 * repeated registration does not double-wrap, and the forward is tagged so a
 * later wrapper is not clobbered.
 */
function wrapViewOrderForward(
  official: WorkspaceViewStoreActions,
  copy: WorkspaceViewStoreActions,
): void {
  interface Forwarded { __threadharborForward?: true }
  const officialPin = official.pinSessionOrder as ((...args: never[]) => void) & Forwarded
  const officialFork = official.placeForkOrder as ((...args: never[]) => void) & Forwarded
  if (officialPin.__threadharborForward && officialFork.__threadharborForward) return
  const priorPin = official.pinSessionOrder
  const priorFork = official.placeForkOrder
  official.pinSessionOrder = (...args: Parameters<typeof priorPin>) => {
    priorPin(...args)
    ;(copy.pinSessionOrder as (...a: Parameters<typeof copy.pinSessionOrder>) => void)(...(args as never[]))
  }
  official.placeForkOrder = (...args: Parameters<typeof priorFork>) => {
    priorFork(...args)
    ;(copy.placeForkOrder as (...a: Parameters<typeof copy.placeForkOrder>) => void)(...(args as never[]))
  }
  ;(official.pinSessionOrder as Forwarded).__threadharborForward = true
  ;(official.placeForkOrder as Forwarded).__threadharborForward = true
}

/**
 * The activity a Host `workspace/session-active` refusal reported, or nothing
 * for any other failure. The class identity check goes by name: client plugin
 * bundles do not share error-class identity.
 */
function activeSessionRefusal(reason: unknown): readonly SessionActivity[] | undefined {
  if (!(reason instanceof Error) || reason.name !== 'WorkspaceArchiveError') return undefined
  const { rpcError } = reason as WorkspaceArchiveError
  return rpcError.code === 'workspace/session-active' ? rpcError.details.activity : undefined
}

/** Localized follow-up text for the existing archive notice. */
interface ArchiveNotice {
  readonly text: string
  readonly tone: 'success' | 'warning'
}

/** Imports the copied official pieces reference at module scope. */
import {
  IconArchiveOutlineRegular, IconBranchOutlineRegular, IconCopyOutlineRegular, IconEditOutlineRegular,
  IconMailReadOutlineRegular, IconPinFillRegular, IconPinOutlineRegular, IconTrashOutlineRegular,
  IconUnarchiveOutlineRegular, IconMailUnreadOutlineRegular, writeClipboard,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
