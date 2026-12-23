/**
 * LOCAL MODIFICATIONS (threadharbor fork, based on @deepseek-ai/ui-workspace
 * 0.3.0-rc.2): registration moved from official sidebar.workspaces hole to
 * fork's own threadharbor.sidebar.sessionTree hole; independent view-state
 * key with first-seed from official; fork-order forwarding; workspace menu
 * rename/delete via copy dialogs; ⌘K/⌘O shortcut compensation; archived-filter
 * bidirectional mirror to official key. Unrelated parts stay official-original.
 *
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
 * archive/pin row-action buttons — keep working unchanged and MUST NOT be
 * re-registered here. The shell-overlay rename/archive surfaces likewise
 * stay in charge of the official (unloaded) list. The row-action toast is
 * the one exception: the fork dispatches its own copy notices through its
 * own overlay entry (`threadharbor.row-toast`) rendering the copied
 * RowActionToast, because the fork never renders the official keyed toast
 * hole (`workspace.toast`) and the official overlay entry's keyed renderer
 * would never mount. The two overlay entries carry distinct ids, so both
 * can register side by side.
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
 * - archived-filter writes are synced both ways between the copy and the
 *   official store in memory when the official actions are reachable (persisted
 *   key fallback otherwise), so the official archive toast reacts (§4.4 C5);
 * - manual-order fork/pin落位 (C2, A+B): when `ctx.uiWorkspace.view.actions`
 *   is reachable at runtime (A, preferred) the official actions are wrapped to
 *   also write the copy's independent store; otherwise (B, fallback) the copy's
 *   actions are wrapped to also forward to the official persisted key (§4.3);
 * - the data-source hole `threadharbor.sessionTree.sources` is rendered by the
 *   browser with `{ sourceId, publish }`; producers publish into the
 *   registration-layer `sourcesBridge` singleton the browser subscribes to
 *   (§4.5).
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ISessions, SessionForkError } from '@deepseek-ai/dsh-api-session-controller/client'
import type { IWorkspaces } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { ClientRemote } from '@deepseek-ai/dsh-api-remotes/client'
import type {
  DirectoryFlowSlotName, ForkSessionInjected, PinSessionInjected,
  ArchiveSessionInjected, RowToast, RowToastInjected, RowToastState, SessionArchiveConfirmInjected,
  RenameSessionInjected, SessionRenameDialogInjected, WorkspaceBrowserInjected,
} from './browser/contract/slots.ts'
import type { WorkspaceBrowserProps } from './browser/contract/slots.ts'
import { createWorkspaceShortcutControls, installWorkspaceShortcutKeys } from './browser/shortcuts.ts'
import { UiWorkspaceService } from './browser/navigation.ts'
import { createWorkspaceViewStore } from './browser/stores.ts'
import { reconcileManualOrder } from './browser/tree.ts'
import type { WorkspaceViewStoreActions } from './browser/stores.ts'
import { WorkspaceBrowser } from './browser/WorkspaceBrowser.tsx'
import { RowActionToast } from './browser/RowActionToast.tsx'
import { registerToasts } from './browser/toast/register.ts'
import { SessionRenameDialog } from './browser/RenameSession.tsx'
import { SessionArchiveConfirmDialog } from './browser/session-actions/ArchiveSession.tsx'
// The data-source hole (threadharbor.sessionTree.sources) is declared as a
// child of the browser registration below; producers register entries into
// it and the browser renders the hole with the { sourceId, publish } face.
// The merged store lives here in the registration layer and is injected into
// the browser as the `sourceRows` prop.
import { createSessionTreeSourcesStore, SESSION_TREE_SOURCE_ID } from './sources.ts'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceId, WorkspaceArchiveError, SessionActivity } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionArchiveConfirmRequest, WorkspaceActionRequest } from './browser/contract/slots.ts'
import { zh, en, ja, es, fr, de, ru, pt } from './browser/locales.ts'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { PinSessionInjected as PinInjected2, RenameSessionInjected as RenameInjected2 } from './browser/contract/slots.ts'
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
export function seedPersistedKeyFromOfficial(
  copyKey: string = THREADHARBOR_VIEW_PERSIST_KEY,
  officialKey: string = OFFICIAL_VIEW_PERSIST_KEY,
): void {
  try {
    const storage = window.localStorage
    if (storage.getItem(copyKey)) return
    const raw = storage.getItem(officialKey)
    if (!raw) return
    storage.setItem(copyKey, raw)
  } catch {
    // Private mode / storage disabled: fall back to the in-memory store.
  }
}

/**
 * Install the C5 mirror on one store instance's bound `actions`: every
 * `applyArchivedFilter` write on the copy also lands on the official persisted
 * key, so the official archive toast (which reads the official key) still
 * reacts. The official engine persists the whole state as the JSON value (its
 * subscribe does `JSON.stringify(state)`), so the top-level `archivedFilter`
 * field is patched in place and every other field is preserved verbatim. The
 * official key is never fabricated: when it has never been written (raw
 * `null`) the copy's own state still runs and the official key is left
 * untouched; when it is unparseable or storage is disabled the mirror is
 * skipped with a warning rather than clobbering the official blob. The
 * official→copy direction never writes back this way, so no cycle forms.
 * Exported so the two-way sync test exercises the production mirror, not a
 * copy of it.
 */
export function installArchivedFilterMirror(
  actions: WorkspaceViewStoreActions,
  officialKey: string,
): () => void {
  const original = actions.applyArchivedFilter
  const wrapped: WorkspaceViewStoreActions['applyArchivedFilter'] = (filter) => {
    original(filter)
    try {
      const raw = window.localStorage.getItem(officialKey)
      if (raw === null) return
      const parsed = JSON.parse(raw)
      window.localStorage.setItem(
        officialKey,
        JSON.stringify({ ...parsed, archivedFilter: filter }),
      )
    } catch (error) {
      // Storage disabled or the official blob is unparseable: the in-memory
      // mirror already ran; never clobber the official key with a guess.
      console.warn('session-tree: official archived-filter mirror skipped:', error)
    }
  }
  actions.applyArchivedFilter = wrapped
  return () => {
    if (actions.applyArchivedFilter === wrapped) actions.applyArchivedFilter = original
  }
}

/**
 * C5 memory-state two-way sync on two live stores (the preferred path when
 * the official view actions are reachable through `ctx.uiWorkspace.view`).
 *
 * Both write entries are wrapped onto the two saved pure writers:
 * - copy write (`applyArchivedFilter`) → copy pure writer + official pure writer;
 * - official write (`setArchivedFilter`, e.g. the official toast's "show
 *   archived") → copy pure writer + official pure writer.
 * Calling the saved originals (not the wrapped entries) keeps the pair
 * non-recursive and each store's own persistence runs once per write.
 */
export function installArchivedFilterMemorySync(
  copy: WorkspaceViewStoreActions,
  official: WorkspaceViewStoreActions,
): () => void {
  if (copy === official) return () => { }
  const copyPure = copy.applyArchivedFilter
  const officialPure = official.setArchivedFilter
  const wrappedCopy: WorkspaceViewStoreActions['applyArchivedFilter'] = (filter) => {
    copyPure(filter)
    officialPure(filter)
  }
  const wrappedOfficial: WorkspaceViewStoreActions['setArchivedFilter'] = (filter) => {
    copyPure(filter)
    officialPure(filter)
  }
  copy.applyArchivedFilter = wrappedCopy
  official.setArchivedFilter = wrappedOfficial
  return () => {
    if (copy.applyArchivedFilter === wrappedCopy) copy.applyArchivedFilter = copyPure
    if (official.setArchivedFilter === wrappedOfficial) official.setArchivedFilter = officialPure
  }
}

/**
 * Register the copied browser and its data source hole. Called from the
 * client entry's `apply` next to the fork sidebar registration, only when the
 * fork switch is on.
 * @param ctx - client root context.
 * @param config - Host-synced navigation configuration.
 */
export function apply(ctx: Context, config?: { readonly recentViewLimit: ObservableSnapshot<number | undefined> }): void {
  const sessions = ctx.get('sessions') as ISessions
  const workspaces = ctx.get('workspaces') as IWorkspaces

  // ---- Data source hole: a merged snapshot store producers publish into. ----
  // The hole (`threadharbor.sessionTree.sources`) is declared as a `list` child
  // of the browser registration below. Producers (e.g. dsh-router) register a
  // component into it; the browser renders the hole with `renderSlot(name,
  // { sourceId, publish })`, and the slot core hands that object to each
  // registered entry as props. The entry calls `publish(rows)` to write into
  // this shared merged store, and the browser receives the same store as an
  // injected `sourceRows` prop to reconcile the tree. One store instance lives
  // for the whole apply() so the registration layer's publish face and the
  // browser's subscription stay connected.
  const sourcesBridge = createSessionTreeSourcesStore()

  // ---- View state under this fork's own key, seeded once from the official. ----
  seedPersistedKeyFromOfficial()
  const viewHandle = createWorkspaceViewStore(THREADHARBOR_VIEW_PERSIST_KEY)
  const viewInstance = viewHandle.create()
  const viewStore: typeof viewHandle = { ...viewHandle, create: () => viewInstance }

  const rowToast = createSnapshotStore<RowToastState | null>(null)
  let toastSeq = 0
  const notify = (toast: RowToast): void => { rowToast.set({ ...toast, seq: ++toastSeq }) }

  // ---- Official view actions (C2 A/B + C5 memory sync) ----
  // The private `view` field is a plain runtime property on the uiWorkspace
  // service instance (cordis returns non-function untracked fields verbatim),
  // so read it through ctx.get. When present, C2 forwards manual-order
  // fork/pin from the official actions into the copy store (path A) and C5
  // syncs the archived filter between the two live stores in memory; when it
  // is absent, C2 falls back to wrapping the copy's actions with persisted-key
  // forwarding (path B) and C5 falls back to patching the official persisted
  // key.
  const officialUiWorkspace = ctx.get('uiWorkspace') as unknown as {
    view?: { actions?: WorkspaceViewStoreActions }
  } | undefined
  const officialViewActions = officialUiWorkspace?.view?.actions
  const hasOfficialOrderActions = typeof officialViewActions?.placeForkOrder === 'function'
    && typeof officialViewActions?.pinSessionOrder === 'function'
  const hasOfficialArchivedActions = typeof officialViewActions?.setArchivedFilter === 'function'
  const copyActions = viewInstance.actions

  // ---- C5: archived-filter two-way sync ----
  // Preferred (official store reachable): live memory-state sync between the
  // copy store and the official store, so both the list and the official
  // archive toast react immediately. Fallback: patch the official persisted
  // key (whole top-level JSON) when no official actions are reachable.
  // Installed through ctx.effect so an HMR/reload restores the original
  // functions instead of chaining a second wrapper over the first.
  ctx.effect(() => hasOfficialArchivedActions && officialViewActions
    ? installArchivedFilterMemorySync(copyActions, officialViewActions)
    : installArchivedFilterMirror(copyActions, OFFICIAL_VIEW_PERSIST_KEY), 'session-tree: archived-filter sync')

  // ---- C2 (A+B): forward manual-order fork/pin to official view's store. ----
  // A (preferred): wrap the official actions to also write the copy's store.
  // B (fallback): wrap the copy's actions to also write the official persisted
  // key. Both paths use two separate store instances to avoid recursion.

  // The compat ClientRemote adds the desktop directory picker (0.3.0-rc.2) on
  // top of the installed 0.2.0-rc.2 remote; the runtime desktop build provides it.
  const compatRemote = ctx.remote as unknown as ClientRemote
  const uiWorkspace = new UiWorkspaceService(
    ctx, compatRemote.directoryPicker, workspaces, sessions, viewInstance.actions, notify, config?.recentViewLimit,
  )

  ctx.effect(() => hasOfficialOrderActions && officialViewActions
    ? wrapViewOrderForward(officialViewActions, copyActions)
    : wrapViewOrderForward(copyActions, null, OFFICIAL_VIEW_PERSIST_KEY), 'session-tree: order forward')

  // The `workspaces` standard hook and the `workspaceAccess` keyed hook are
  // root contributions the official `@deepseek-ai/dsh-client-ui-workspace`
  // already provides from its own `apply` (it is a hard dependency of
  // dsh-web-app, so its apply always runs). Re-providing them here throws
  // `duplicate root standard hook 'workspaces'` from the slot core's
  // `copyUnique`, which `safeRegister` swallows — the whole session tree then
  // fails to register and the official flat list stays on screen. The tree
  // reads the same `workspaces` service via `ctx.get('workspaces')` and its
  // `WorkspaceBrowser` consumes the hooks off the root binding the official
  // publishes, so nothing is lost by not re-providing. (The design doc §3.3
  // rejected `provideRoot` as a registration path for the entry's own hooks; the
  // root hooks here are the official's to publish, not ours to duplicate.)
  //
  // The `workspace` locale namespace is the same one the official
  // `@deepseek-ai/dsh-client-ui-workspace` registers from its own `apply`
  // (it is a hard dependency of dsh-web-app, so it always runs first). These
  // dictionaries are a verbatim copy of the official's, so re-registering
  // throws `locale namespace "workspace" already has locale "zh"` — which
  // `safeRegister` swallows and the whole tree fails to mount. Register
  // tolerantly: if the official already published `workspace`, keep its
  // dictionaries; otherwise publish our copy so the tree is self-contained
  // when the official is absent.
  ctx.effect(() => {
    try {
      return ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt })
    } catch (error) {
      // The official `@deepseek-ai/dsh-client-ui-workspace` already published
      // the `workspace` namespace (its apply always runs first); these
      // dictionaries are a verbatim copy, so the duplicate registration is a
      // no-op we can safely ignore. Any other error rethrows.
      if (!(error instanceof Error && error.message.includes('already has locale'))) throw error
      return () => {}
    }
  }, 'session-tree: dictionaries')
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
  // Registry-global sets (the same source the row actions drive): membership is
  // read through the Workspace Controller snapshot so pin/archive of any row
  // (this browser or the official apply-layer service) is reflected.
  const pinnedSet = createSnapshotStore<ReadonlySet<SessionId>>(new Set(workspaces.list.getSnapshot().pinnedSessionIds))
  const archivedSet = createSnapshotStore<ReadonlySet<SessionId>>(new Set(workspaces.list.getSnapshot().archivedSessionIds))
  const markSession = (sessionId: SessionId, unread: boolean): void => {
    ctx.uiSession.sessionStatus.mark(sessionId, unread).catch(() => { notify({ kind: 'readingFailed' }) })
  }
  const renameRequest = shortcutControls.renameRequest
  const archiveRequest = createSnapshotStore<SessionArchiveConfirmRequest | null>(null)
  const requestSessionRename = shortcutControls.rename
  // The row's double-click rename writes the copy's own request store
  // (shortcutControls.state.renameTarget), so the copy's rename dialog — not
  // the official overlay's — opens; the dialog confirms through the copy's
  // UiWorkspaceService.renameSession hop.
  const renameDialogInjected = (): SessionRenameDialogInjected => ({
    hooks: { renameRequest },
    settleSessionRename: () => { shortcutControls.closeRename() },
    renameSession: (sessionId, title) => uiWorkspace.renameSession(sessionId, title),
  })
  const unarchiveSession = async (sessionId: SessionId): Promise<void> => {
    try { await uiWorkspace.unarchiveSession(sessionId) } catch (reason: unknown) { console.warn('session unarchive rejected:', reason) }
  }
  const pinInjected = (): PinSessionInjected => ({
    hooks: { pinned: pinnedSet, archived: archivedSet },
    pinSession: (sessionId) => { uiWorkspace.pinSession(sessionId).catch(() => { notify({ kind: 'pinFailed' }) }) },
    unpinSession: (sessionId) => { uiWorkspace.unpinSession(sessionId).catch(() => { notify({ kind: 'unpinFailed' }) }) },
  })
  ctx.on('workspace/archive-followup-failed', (sessionId: unknown, text: unknown) => {
    if (typeof sessionId === 'string' && archivedSet.getSnapshot().has(sessionId as SessionId)) {
      notify({ kind: 'archived', sessionId: sessionId as SessionId, ...(typeof text === 'string' ? { message: text } : {}), tone: 'warning' })
    }
  })
  ctx.on('workspace/archive-followup-settled', (sessionId: unknown) => {
    if (typeof sessionId === 'string' && archivedSet.getSnapshot().has(sessionId as SessionId)) notify({ kind: 'archived', sessionId: sessionId as SessionId })
  })
  const archiveNotice = async (sessionId: SessionId, kind: 'archived' | 'stoppedAndArchived'): Promise<void> => {
    let message: ArchiveNotice | undefined
    try {
      const result = await (ctx as unknown as {
        waterfall: <T>(event: string, sessionId: SessionId, next: () => Promise<T | undefined>) => Promise<T | undefined>
      }).waterfall('workspace/archive-notice', sessionId, () => Promise.resolve(undefined))
      if (result !== undefined) message = result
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
  // C3 compensation: the fork no longer renders the official list, so the official
  // `session.search` / `workspace.add` registrations' counter-pokes go unread. Drive the
  // copy's own search / add-workspace controls from the effective catalog bindings
  // instead of re-registering (which would throw `Duplicate shortcut command`).
  ctx.effect(() => installWorkspaceShortcutKeys({
    search: shortcutControls.search,
    add: shortcutControls.add,
    hasDirectoryFlow: () => ctx.slots.entries('sidebar.workspaces.directoryFlow').length > 0,
    directoryBusy: () => shortcutControls.state.getSnapshot().directoryBusy,
    catalog: () => ctx.shortcuts.catalog.getSnapshot(),
    configRevision: () => {
      const snapshot = ctx.shortcuts.config.getSnapshot() as { revision?: unknown } | undefined
      return typeof snapshot?.revision === 'string' ? snapshot.revision : undefined
    },
  }), 'session-tree: shortcut keys')
  const archiveConfirmInjected = (): SessionArchiveConfirmInjected => ({
    hooks: { archiveRequest },
    settleSessionArchive: () => { archiveRequest.set(null) },
    stopAndArchiveSession: async (sessionId) => {
      await uiWorkspace.archiveSession(sessionId, { stopActivity: true })
      await archiveNotice(sessionId, 'stoppedAndArchived')
    },
  })
  const rowToastInjected = (): RowToastInjected => ({
    hooks: { toast: rowToast },
    dismissToast: () => { rowToast.set(null) },
  })

  // The surfaces the copy's row actions raise live in the frame-wide shell
  // overlay: they must outlive the row menu the action sat in. Each entry is
  // namespaced `threadharbor.*` so it never collides with the official
  // ui-workspace apply's `workspace.*` overlay entries, which stay in charge of
  // the official (unloaded) list. Registering them here is safe precisely
  // because the fork's slot never renders: the official registrations' keyed
  // hole (`workspace.toast`) goes unwired, so the copy dispatches its own
  // notices through `threadharbor.sessionTree.toast` instead.
  ctx.slots.inject('shell.overlay', function* () {
    yield ctx.slots.register({
      name: 'shell.overlay', id: 'threadharbor.session-rename', locale: NS, inject: renameDialogInjected,
    }, SessionRenameDialog)
    yield ctx.slots.register({
      name: 'shell.overlay', id: 'threadharbor.session-archive', locale: NS, inject: archiveConfirmInjected,
    }, SessionArchiveConfirmDialog)
    // The row-action notices (copy-owned; the official overlay's keyed toast
    // hole `workspace.toast` is never rendered because the fork unloads the
    // official list, so the official `workspace.row-toast` entry would never
    // mount). The entry id is threadharbor-prefixed so it never collides
    // with the official overlay registrations. The component declares
    // `PropsRenderSlots<'threadharbor.sessionTree.toast'>`, so the framework
    // hands it `renderSlot`; the inject face only carries the notice store's
    // dismissal + hooks.
    yield ctx.slots.register({
      name: 'shell.overlay', id: 'threadharbor.row-toast', locale: NS,
      inject: rowToastInjected,
      children: { 'threadharbor.sessionTree.toast': { kind: 'keyed', scope: 'root' } },
    }, RowActionToast)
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
    // The copy write mirrors into the official store through the C5 wrapper
    // (or the persisted-key fallback when the official store is unreachable).
    showArchived: () => { copyActions.applyArchivedFilter('show') },
    openForkSource: (sessionId: SessionId) => {
      if (workspaces.list.getSnapshot().archivedSessionIds.includes(sessionId)) { notify({ kind: 'archivedNotOpenable' }); return }
      openSession(sessionId)
    },
  }
  registerToasts(ctx, viewStore, toastActions)
  const workspaceActionRequest = createSnapshotStore<WorkspaceActionRequest | null>(null)
  const requestWorkspaceAction = (workspaceId: WorkspaceId, displayTitle: string, action: 'rename' | 'delete'): void => {
    const workspace = workspaces.list.getSnapshot().items.find(row => row.workspaceId === workspaceId)
    if (workspace === undefined || !ctx.remoteAccess.source('workspace', workspaceId, `workspace/${action}`).getSnapshot()) return
    workspaceActionRequest.set({ action, workspaceId, displayTitle, storedTitle: workspace.title })
  }
  // ---- C4: Workspace context-menu proxy contribution ----
  // The copied browser targets its own kind `threadharborWorkspace`; this one
  // contribution resolves the official `workspace` target through the shared
  // menu registry and forwards every item (open-in-app, third-party entries,
  // archive all sessions, ...) with the original view ids. Only rename/delete
  // swap their run callback for the copy's own dialog request, so no official
  // item is duplicated and no other contribution is lost.
  ctx.effect(() => ctx.contextMenus.register({
    id: 'threadharbor.workspace.menu',
    target: 'threadharborWorkspace',
    order: 0,
    resolve: (target: WorkspaceMenuTargetValue, signal: AbortSignal) => resolveWorkspaceMenuProxy(
      ctx.contextMenus,
      target,
      requestWorkspaceAction,
      signal,
    ),
  } as never), 'threadharbor: workspace menu proxy')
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
  // The data source entry the copied browser consumes: producers registered
  // into SESSION_TREE_SOURCES_SLOT receive this face and publish rows into the
  // merged store; the browser reads the store directly. The entry registers
  // nothing visible — the browser merges rows from the store handle.
  const browserInjected = (): WorkspaceBrowserInjected => ({
    settleWorkspaceAction: () => { workspaceActionRequest.set(null) },
    // Row-action notices (copy-owned, design §4.4 C6): render the copy's own
    // RowActionToast from the browser region. The toast store and its overlay
    // entry live for the whole apply, so the region can dispatch any time.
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
    hooks: { workspaceActionRequest, directoryFlow: browserFlowSource, hostInfo,
      workspaceShortcuts: shortcutControls.state,
      shortcuts: ctx.shortcuts.catalog,
      contextMenuOpener: ctx.contextMenus.opener,
    },
    sourcesBridge,
  })
  ctx.slots.inject(SESSION_TREE_SLOT, () => ctx.slots.register(
    {
      name: SESSION_TREE_SLOT,
      // The section seat hands the browser the shell owner share
      // ({ wide, expandSidebar } + the root session pair) at render time;
      // see the SidebarSectionOwnerProps merge in contract/slots.ts.
      inject: browserInjected as unknown as () => WorkspaceBrowserProps,
      children: {
        'sidebar.workspaces.directoryFlow': { kind: 'single', scope: 'root' },
        'sidebar.workspaces.session.row.action': { kind: 'list', scope: 'root' },
        'sidebar.session.row.leading': { kind: 'list', scope: 'root', inline: true },
        'sidebar.session.row.trailing': { kind: 'list', scope: 'root', inline: true },
        'sidebar.session.row.hover': { kind: 'list', scope: 'root' },
        [SESSION_TREE_SOURCES_SLOT]: { kind: 'list', scope: 'root' },
      },
      store: viewStore,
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

/** Persisted official view blob shape (dsh-client-store persists the whole state). */
type PersistedViewOrderState = {
  readonly orderBy?: string
  readonly sessionOrderByAccount?: Record<string, string[]>
} & Record<string, unknown>

/** Structural source face the official order actions receive. */
interface OrderSourceLike {
  readonly members: Readonly<Record<string, readonly string[]>>
  readonly summaries: Readonly<Record<string, unknown>>
  readonly rowState: {
    readonly pinnedSessionIds: readonly string[]
    readonly archivedSessionIds: readonly string[]
  }
}

/**
 * Path B of C2: write a pin/fork placement into the official persisted key,
 * following the official `pinSessionOrder` / `placeForkOrder` semantics.
 * Reads the existing blob first and only rewrites `sessionOrderByAccount`
 * (never fabricates a missing official blob, never touches other fields).
 */
export function writePersistedOfficialOrder(
  officialKey: string,
  kind: 'pin' | 'fork',
  args: readonly unknown[],
): void {
  try {
    const raw = window.localStorage.getItem(officialKey)
    if (raw === null) return
    const parsed = JSON.parse(raw) as PersistedViewOrderState
    const current = parsed.sessionOrderByAccount ?? {}
    // reconcileManualOrder works on SessionId strings; the runtime values are ids.
    const reconcile = reconcileManualOrder as unknown as (
      members: readonly string[],
      saved: readonly string[] | undefined,
      summaries: never,
      rowState: never,
    ) => string[]
    if (kind === 'pin') {
      const [sessionId, accountKeys, source] = args as [string, readonly string[], OrderSourceLike]
      const selected = new Set(accountKeys)
      const next: Record<string, string[]> = {}
      for (const [key, members] of Object.entries(source.members)) {
        const order = reconcile(members, current[key], source.summaries as never, source.rowState as never)
        next[key] = selected.has(key) ? [sessionId, ...order.filter(id => id !== sessionId)] : order
      }
      window.localStorage.setItem(officialKey, JSON.stringify({ ...parsed, sessionOrderByAccount: next }))
      return
    }
    const [childId, sourceId, accountKeys, source] = args as [string, string, readonly string[], OrderSourceLike]
    // Official placeForkOrder only acts under manual ordering.
    if (parsed.orderBy !== 'manual') return
    const selected = new Set(accountKeys)
    const accounts: Record<string, string[]> = { ...current }
    for (const [key, members] of Object.entries(source.members)) {
      if (!selected.has(key) || accounts[key]?.includes(childId)) continue
      const order = reconcile(members, accounts[key], source.summaries as never, source.rowState as never)
        .filter(id => id !== childId)
      const at = order.indexOf(sourceId)
      if (at === -1) continue
      accounts[key] = [...order.slice(0, at), childId, ...order.slice(at)]
    }
    window.localStorage.setItem(officialKey, JSON.stringify({ ...parsed, sessionOrderByAccount: accounts }))
  } catch (error) {
    console.warn('session-tree: official order mirror skipped:', error)
  }
}

/**
 * Forward manual-order fork/pin落位 between stores (§4.3 C2).
 *
 * Two paths:
 * - A: wrap official view's actions to also write copy's store (preferred,
 *   when official `view.actions` has both `pinSessionOrder` and `placeForkOrder`)
 * - B: wrap copy's actions to also write the official persisted key using the
 *   official `pinSessionOrder` / `placeForkOrder` semantics (fallback)
 *
 * Both receive identical args at the same moment. Guarded so repeated
 * registration does not double-wrap; returns a restore disposer so the
 * registration scope (`ctx.effect`) puts the original functions back on
 * HMR/reload instead of chaining wrappers.
 */
export function wrapViewOrderForward(
  source: WorkspaceViewStoreActions,
  target: WorkspaceViewStoreActions | null,
  officialKey?: string,
): () => void {
  interface Forwarded { __threadharborForward?: true }
  const currentPin = source.pinSessionOrder
  const currentFork = source.placeForkOrder
  if ((currentPin as typeof currentPin & Forwarded).__threadharborForward
    && (currentFork as typeof currentFork & Forwarded).__threadharborForward) {
    return () => { }
  }

  const priorPin = currentPin
  const priorFork = currentFork

  const wrappedPin: typeof currentPin & Forwarded = (...args: Parameters<typeof priorPin>) => {
    priorPin(...args)
    if (target) {
      // Path A: write to copy's store.
      ;(target.pinSessionOrder as (...a: never[]) => void).apply(null, args as unknown as never[])
    } else if (officialKey) {
      // Path B: write the new order into the official persisted key.
      writePersistedOfficialOrder(officialKey, 'pin', args)
    }
  }
  wrappedPin.__threadharborForward = true

  const wrappedFork: typeof currentFork & Forwarded = (...args: Parameters<typeof priorFork>) => {
    priorFork(...args)
    if (target) {
      // Path A: write to copy's store.
      ;(target.placeForkOrder as (...a: never[]) => void).apply(null, args as unknown as never[])
    } else if (officialKey) {
      // Path B: write the new order into the official persisted key.
      writePersistedOfficialOrder(officialKey, 'fork', args)
    }
  }
  wrappedFork.__threadharborForward = true

  source.pinSessionOrder = wrappedPin
  source.placeForkOrder = wrappedFork
  return () => {
    if (source.pinSessionOrder === wrappedPin) source.pinSessionOrder = priorPin
    if (source.placeForkOrder === wrappedFork) source.placeForkOrder = priorFork
  }
}

/** Target value of the copy's workspace context-menu kind. */
export interface WorkspaceMenuTargetValue {
  readonly workspaceId: WorkspaceId
  readonly path: string
  readonly displayTitle: string
}

/** Minimal presentation shape read from the official resolution (design §4.4 C4). */
export interface ProxyMenuItem {
  readonly id: string
  readonly label: string
  readonly commandId?: string
  readonly disabled?: boolean
  readonly icon?: { readonly key: string; readonly src?: string }
  readonly danger?: boolean
  readonly separatorBefore?: boolean
  readonly afterContent?: boolean
  readonly children?: readonly unknown[]
}

/** Minimal embedded-menu occurrence face `ctx.contextMenus.resolve` returns. */
export interface ProxyMenuResolution {
  readonly source: { getSnapshot(): readonly ProxyMenuItem[] }
  readonly ready: Promise<unknown>
  select(id: string): void
  dispose(): void
}

/** Minimal context-menu face the proxy reads. */
export interface ProxyContextMenus {
  resolve(target: { readonly kind: 'workspace'; readonly value: WorkspaceMenuTargetValue }): ProxyMenuResolution
}

/**
 * Action name of one resolved menu view item. The official registry projects
 * view ids as `<encodeURIComponent(providerId)>/<encodeURIComponent(actionId)>`
 * (registry.ts:109-115), so the official rename/delete views are
 * `workspace.rename/rename` and `workspace.delete/delete`. Matching decodes
 * the last segment; the item id itself is forwarded unchanged.
 */
export function workspaceMenuActionName(id: string): string {
  const slash = id.lastIndexOf('/')
  const segment = slash === -1 ? id : id.slice(slash + 1)
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

/**
 * C4 proxy body: resolve the official `workspace` target and forward every
 * item verbatim (ids preserved), swapping only rename/delete for the copy's
 * own dialog request. The returned actions keep the nested resolution alive
 * through `signal` (aborted with the parent occurrence) and forward other
 * items via `resolution.select(id)`.
 */
export async function resolveWorkspaceMenuProxy(
  contextMenus: ProxyContextMenus,
  target: WorkspaceMenuTargetValue,
  requestWorkspaceAction: (workspaceId: WorkspaceId, displayTitle: string, action: 'rename' | 'delete') => void,
  signal?: AbortSignal,
): Promise<readonly Record<string, unknown>[]> {
  const aborted = (): boolean => signal?.aborted === true
  if (aborted()) return []
  const resolution = contextMenus.resolve({
    kind: 'workspace',
    value: { workspaceId: target.workspaceId, path: target.path, displayTitle: target.displayTitle },
  })
  if (aborted()) {
    resolution.dispose()
    return []
  }
  signal?.addEventListener('abort', () => { resolution.dispose() }, { once: true })
  try {
    await resolution.ready
    return resolution.source.getSnapshot().map((item) => {
      const { children: _children, ...rest } = item
      const action = workspaceMenuActionName(item.id)
      if (action === 'rename' || action === 'delete') {
        return { ...rest, run: () => { requestWorkspaceAction(target.workspaceId, target.displayTitle, action) } }
      }
      return { ...rest, run: () => { resolution.select(item.id) } }
    })
  } catch (error) {
    console.warn('session-tree: workspace menu proxy failed:', error)
    return []
  }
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

/**
 * Clipboard write helper referenced by the copied official pieces (the
 * session-id "copy" row action). Imported from the package MAIN entry, not the
 * `/client` subpath: the installed `@deepseek-ai/dsh-client-ui-primitives
 * @0.2.0-rc.2` ships no `./client` export, so importing the subpath fails to
 * resolve under vitest's node environment (the client typecheck only passes
 * because tsconfig.client paths remap the subpath to the local compat
 * declaration, which vitest does not read). The main entry is present at
 * runtime and exports `writeClipboard`. The icons the official index pulls from
 * the same subpath are intentionally NOT imported here: this copy references
 * them only by their string slot key, never as a runtime value, so importing
 * them would be dead weight (and the two `IconMail*` glyphs are absent from the
 * installed main entry anyway).
 */
import { writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives'
