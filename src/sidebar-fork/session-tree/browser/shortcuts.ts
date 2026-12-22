/** Browser-owned opening requests plus the ⌘K / ⌘O key-compensation listener (design §4.4 C3). */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { modalSelector } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionRenameTarget } from './contract/slots.ts'

/** Transient requests consumed by the existing workspace browser. */
export interface WorkspaceShortcutState {
  readonly searchRequest: number
  readonly addRequested: boolean
  readonly directoryBusy: boolean
  readonly renameTarget: { readonly sessionId: SessionId; readonly currentTitle: string } | null
}

interface WorkspaceShortcutControls {
  state: SnapshotStore<WorkspaceShortcutState>
  /** The pending rename request as a standalone observable (design §4.4 C6). */
  renameRequest: SnapshotStore<SessionRenameTarget | null>
  search: () => void
  add: () => void
  closeAdd: () => void
  directoryBusy: (busy: boolean) => void
  rename: (sessionId: SessionId, currentTitle: string) => void
  closeRename: () => void
}

/**
 * Create the private browser request source shared by commands and controls.
 * @returns observable state and its complete mutation callbacks.
 */
export function createWorkspaceShortcutControls(): WorkspaceShortcutControls {
  const state = createSnapshotStore<WorkspaceShortcutState>({
    searchRequest: 0, addRequested: false, directoryBusy: false, renameTarget: null,
  })
  // A dedicated observable of just the rename target so the copy's rename
  // dialog can subscribe to it through the official HostObservable contract
  // without depending on the whole shortcut state shape.
  const renameRequest = createSnapshotStore<SessionRenameTarget | null>(null)
  const syncRenameRequest = (target: { readonly sessionId: SessionId; readonly currentTitle: string } | null): void => {
    renameRequest.set(target)
  }
  return {
    state,
    renameRequest,
    search: () => { state.set({ ...state.getSnapshot(), searchRequest: state.getSnapshot().searchRequest + 1 }) },
    add: () => { state.set(state.getSnapshot().directoryBusy ? state.getSnapshot() : { ...state.getSnapshot(), addRequested: true }) },
    closeAdd: () => { state.set({ ...state.getSnapshot(), addRequested: false }) },
    directoryBusy: (busy: boolean) => { state.set({ ...state.getSnapshot(), directoryBusy: busy }) },
    rename: (sessionId: SessionId, currentTitle: string) => {
      const target = { sessionId, currentTitle }
      state.set({ ...state.getSnapshot(), renameTarget: target })
      syncRenameRequest(target)
    },
    closeRename: () => { state.set({ ...state.getSnapshot(), renameTarget: null }); syncRenameRequest(null) },
  }
}

/**
 * Effective-key comparison per the host registry: a gesture matches a binding when
 * the code and all four modifier flags agree; `repeat` is ignored and IME-composing
 * keys are dropped. `primary` means meta on macOS and control elsewhere, exactly as
 * the registry normalizes it. Kept local so the copy owns its key handling without
 * re-registering (which would throw `Duplicate shortcut command` under the fork).
 */
interface EffectiveGesture {
  readonly code: string
  readonly control: boolean
  readonly alt: boolean
  readonly shift: boolean
  readonly meta: boolean
}

/** Resolve one catalog row's binding into a platform-effective gesture, or null. */
function effectiveGesture(
  entry: { binding: { code: string; modifiers: readonly string[] } | null | undefined },
  platform: 'macos' | 'windows' | 'linux',
): EffectiveGesture | null {
  const binding = entry.binding
  if (binding === null || binding === undefined) return null
  const mods = binding.modifiers
  const primaryIsMeta = platform === 'macos'
  return {
    code: binding.code,
    control: mods.includes('control') || (mods.includes('primary') && !primaryIsMeta),
    alt: mods.includes('alt'),
    shift: mods.includes('shift'),
    meta: mods.includes('meta') || (mods.includes('primary') && primaryIsMeta),
  }
}

function gestureMatches(gesture: EffectiveGesture, other: {
  readonly code: string
  readonly control: boolean
  readonly alt: boolean
  readonly shift: boolean
  readonly meta: boolean
}): boolean {
  return gesture.code === other.code
    && gesture.control === other.control
    && gesture.alt === other.alt
    && gesture.shift === other.shift
    && gesture.meta === other.meta
}

/**
 * Focus region of an event, mirroring the registry's `region` resolution: terminal
 * (xterm), editable (input/textarea/select/contenteditable), or page. The two
 * compensated commands own the page + editable regions, so both are actionable here.
 */
function focusRegion(event: KeyboardEvent): 'terminal' | 'editable' | 'page' {
  // Walk composedPath / shadowRoot the way the host does so a focused element inside
  // a shadow tree still classifies correctly.
  let probe: Element | null = event.target instanceof Element ? event.target : null
  if (probe === null) {
    const active = document.activeElement
    probe = active instanceof Element ? active : null
  }
  while (probe !== null) {
    if (probe.classList?.contains('xterm')) return 'terminal'
    const parent = probe.parentElement
    probe = parent ?? (probe.shadowRoot?.host as Node as Element | null) ?? null
  }
  const active = document.activeElement
  const focus = active instanceof HTMLElement ? active : null
  if (focus !== null) {
    const tag = focus.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
      || focus.isContentEditable) return 'editable'
  }
  return 'page'
}

/** The top-most open modal/menu node, or null — the registry reads `data-shortcutModal`. */
function topModal(): Element | null {
  const nodes = document.querySelectorAll(modalSelector)
  return nodes.length > 0 ? nodes[nodes.length - 1] as Element : null
}

/** One catalog row, narrowed to the fields the compensation reads. */
type CatalogRow = {
  readonly id: string
  readonly binding: { readonly code: string; readonly modifiers: readonly string[] } | null
  readonly issue: unknown
  readonly conflicts: readonly string[]
}

interface WorkspaceShortcutKeyHandlers {
  readonly search: () => void
  readonly add: () => void
  /** True when a directory-flow entry exists (picker available). */
  readonly hasDirectoryFlow: () => boolean
  /** True while the picker is mid-add (mirrors the official block). */
  readonly directoryBusy: () => boolean
  /** Live effective keycap catalog, read lazily so rebinds/load-state are honored. */
  readonly catalog: () => readonly CatalogRow[]
  /** Current accepted shortcuts configuration revision (desktop bridge messages must match it). */
  readonly configRevision: () => string | undefined
}

/** A normalized key gesture from either a DOM KeyboardEvent or the desktop bridge. */
interface KeyGesture {
  readonly code: string
  readonly control: boolean
  readonly alt: boolean
  readonly shift: boolean
  readonly meta: boolean
}

/**
 * One capture-phase note per keydown: whether any local (target-phase) handler
 * had already called `preventDefault` by the time the event reached the window
 * in the capture phase (design N1). The bubbling-phase listener reads ONLY this
 * flag — never the bubbling-time `defaultPrevented` — because the official
 * shortcut registry also runs in the bubbling phase and pre-empts before us.
 */
interface CaptureNote {
  /** A local handler consumed the event before it could reach the registry. */
  readonly consumed: boolean
}

/**
 * Install the ⌘K (session search) / ⌘O (add workspace) compensation the fork needs
 * because the official list no longer renders and its private counter-pokes go unread.
 *
 * Per design §4.4 C3: the copy does NOT re-register the commands (the official
 * `ui-workspace` apply layer still owns those ids and re-registering throws). Instead
 * it matches the *effective* catalog bindings for `session.search` and `workspace.add`
 * and drives its own search / add-workspace controls. Desktop macOS/Windows routes
 * through the native keyboard bridge (`window.dshDesktop.keyboard`, revision-checked);
 * web and Linux desktop use a bubbling `keydown` listener that yields to any earlier
 * local handling, matching the registry's own dispatch conditions.
 *
 * @param handlers - the copy's own search / add-workspace triggers and gate reads.
 * @returns a dispose that removes the active listener / subscription.
 */
export function installWorkspaceShortcutKeys(handlers: WorkspaceShortcutKeyHandlers): () => void {
  const bridge = typeof window !== 'undefined'
    ? (window as { dshDesktop?: { keyboard?: { subscribe: (l: (m: unknown) => void) => () => void } } }).dshDesktop?.keyboard
    : undefined
  // Mirror the official `detectEnvironment` (dsh-client-shortcuts dom.ts): the
  // desktop marker is the document element's data-platform; the platform token
  // still comes from the device. Only desktop macOS/Windows uses the native
  // keyboard bridge (official `native = bridge && (macos || windows)`); a Linux
  // desktop has the bridge too but the host's DOM adapter is the active path,
  // so the copy listens on DOM keydown there as well.
  const desktopMarker = typeof document !== 'undefined' ? document.documentElement.dataset.platform : undefined
  const runtime: 'desktop' | 'web' = desktopMarker === undefined ? 'web' : 'desktop'
  const device = desktopMarker ?? (typeof navigator !== 'undefined' ? navigator.platform : '')
  const platform: 'macos' | 'windows' | 'linux' = /darwin|mac|iphone|ipad/i.test(device)
    ? 'macos'
    : /win/i.test(device) ? 'windows' : 'linux'
  const useNativeBridge = runtime === 'desktop' && (platform === 'macos' || platform === 'windows') && bridge !== undefined
  if (runtime === 'desktop' && (platform === 'macos' || platform === 'windows') && bridge === undefined) {
    console.warn('session-tree: desktop keyboard bridge unavailable; falling back to DOM keydown')
  }

  // Resolve one command's effective gesture from the live catalog, honoring the
  // registry's own "not usable" gates: no binding, an issue, or a conflict.
  const gestureFor = (id: string): EffectiveGesture | null => {
    const catalog = handlers.catalog()
    const row = catalog.find(entry => entry.id === id)
    if (row === undefined || row.binding === null || row.issue !== null || row.conflicts.length > 0) return null
    return effectiveGesture(row, platform)
  }

  const run = (which: 'search' | 'add'): void => {
    if (which === 'search') { handlers.search(); return }
    if (!handlers.hasDirectoryFlow() || handlers.directoryBusy()) return
    handlers.add()
  }
  // Same gate the registry applies before dispatching: a row with an issue or a
  // conflict, or a composing / repeat event, is never actionable.
  const actionable = (repeat: boolean, composing: boolean): boolean => {
    if (repeat || composing) return false
    return gestureFor('session.search') !== null || gestureFor('workspace.add') !== null
  }

  if (useNativeBridge && bridge !== undefined) {
    // The desktop bridge also carries `menu` / `webview` / `iframe` messages
    // (native keyboard + UI plumbing); only `keyboard` reaches us, and each
    // message carries a `revision` that must equal the current accepted
    // configuration revision (a stale replay after re-subscribe is dropped).
    // Subscribing again yields a fresh unsubscribe.
    const off = bridge.subscribe((message: unknown) => {
      const msg = message as Partial<KeyGesture> & {
        kind?: string; repeat?: boolean; revision?: string; composing?: boolean
      }
      if (msg.kind !== 'keyboard' || typeof msg.code !== 'string') return
      const expected = handlers.configRevision()
      if (typeof msg.revision !== 'string' || msg.revision !== expected) return
      const gesture: KeyGesture = {
        code: msg.code, control: msg.control === true, alt: msg.alt === true,
        shift: msg.shift === true, meta: msg.meta === true,
      }
      if (!actionable(msg.repeat === true, msg.composing === true)) return
      const search = gestureFor('session.search')
      if (search !== null && gestureMatches(search, gesture)) { run('search'); return }
      const add = gestureFor('workspace.add')
      if (add !== null && gestureMatches(add, gesture)) run('add')
    })
    return off
  }

  if (typeof window === 'undefined') return () => { }
  // Local-handling detection (design N1): the official registry runs in the
  // window bubbling phase and calls preventDefault when it handles a command,
  // so the bubbling-time `defaultPrevented` cannot tell "a local control
  // consumed this key" from "the registry handled it before us".
  //  - window capture records anything already consumed before target handlers;
  //  - document bubbling runs after target-phase local handlers but BEFORE any
  //    window bubbling listener (the registry included), so it records whether
  //    a local control consumed the event.
  // The window bubbling listener reads only these two records: a registry
  // preventDefault does not suppress the copy's own action, a local one does.
  let captureConsumed = false
  let localConsumed = false
  const onCapture = (event: KeyboardEvent): void => {
    captureConsumed = event.defaultPrevented
    localConsumed = false
  }
  const onDocumentBubble = (event: KeyboardEvent): void => {
    localConsumed = event.defaultPrevented
  }
  const onKey = (event: KeyboardEvent): void => {
    if (event.repeat || event.isComposing) return
    if (captureConsumed || localConsumed) return
    if (focusRegion(event) === 'terminal') return
    const modal = topModal()
    if (modal !== null && (modal as HTMLElement).dataset.shortcutModal !== 'sidebar') return
    const gesture: KeyGesture = {
      code: event.code, control: event.ctrlKey, alt: event.altKey,
      shift: event.shiftKey, meta: event.metaKey,
    }
    const search = gestureFor('session.search')
    if (search !== null && gestureMatches(search, gesture)) { event.preventDefault(); run('search'); return }
    const add = gestureFor('workspace.add')
    if (add !== null && gestureMatches(add, gesture)) { event.preventDefault(); run('add') }
  }
  // Bubbling phase, same as the registry: never pre-empts other shortcuts.
  window.addEventListener('keydown', onCapture, true)
  document.addEventListener('keydown', onDocumentBubble)
  window.addEventListener('keydown', onKey)
  return () => {
    window.removeEventListener('keydown', onCapture, true)
    document.removeEventListener('keydown', onDocumentBubble)
    window.removeEventListener('keydown', onKey)
  }
}
