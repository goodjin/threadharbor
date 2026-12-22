/**
 * Minimal fake cordis context for `applySessionTree` (session-tree/register.ts).
 *
 * The production entry reads a dozen services; this harness provides the
 * smallest shaped stand-ins needed to run `apply` end to end in jsdom:
 * - slot host records every registration (so the browser occupant and its
 *   declared children can be asserted);
 * - context-menu host is an in-memory registry that honours target kinds,
 *   order and embedded `resolve()` occurrences (so the C4 proxy can be tested
 *   at registry level, exactly as the review asked);
 * - `effect()` runs the callback and records its disposer.
 *
 * Nothing here mocks the module under test; it is the harness the plugin
 * entry itself accepts.
 */

import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'

/** One observable snapshot value. */
export interface Obs<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

export function obs<T>(value: T): Obs<T> {
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

/** One registered slot entry recorded by the fake slot host. */
export interface RecordedSlot {
  readonly options: {
    readonly name: string
    readonly id?: string
    readonly children?: Record<string, { kind: string; scope: string }>
    readonly inject?: unknown
    readonly [key: string]: unknown
  }
  readonly component: unknown
}

/** One context-menu item the fake registry resolves. */
export interface ResolvedMenuItem {
  readonly id: string
  readonly label: string
  readonly run?: () => void | Promise<void>
  readonly [key: string]: unknown
}

/** One contribution registered with the fake context-menu host. */
export interface RecordedContribution {
  readonly id: string
  readonly target: string
  readonly order: number
  readonly resolve: (target: unknown, signal: AbortSignal) => readonly ResolvedMenuItem[] | Promise<readonly ResolvedMenuItem[]>
}

export interface FakeSlotHost {
  readonly registrations: RecordedSlot[]
  readonly entriesBySlot: Map<string, RecordedSlot[]>
  readonly provideRoot: (value: unknown) => void
  readonly entries: (name: string) => readonly RecordedSlot[]
  readonly subscribe: (name: string, listener: () => void) => () => void
  readonly inject: (key: string, callback: () => unknown) => () => void
  readonly register: (options: RecordedSlot['options'], component: unknown) => () => void
  readonly registerFactory: (options: { name: string; scope?: string }, component: unknown) => () => void
}

export interface FakeMenuHost {
  readonly contributions: RecordedContribution[]
  readonly selections: string[]
  readonly resolvedTargets: Array<{ kind: string; value: Record<string, unknown> | undefined }>
  readonly opener: Obs<string | null>
  readonly register: (options: RecordedContribution) => () => void
  readonly resolve: (target: { kind: string; value?: unknown }) => {
    readonly source: Obs<readonly ResolvedMenuItem[]>
    readonly ready: Promise<void>
    select(id: string): void
    dispose(): void
  }
  /** Test-only: run every contribution for a kind and flatten its items. */
  resolveAll(kind: string, value: unknown): Promise<{ items: readonly ResolvedMenuItem[]; select: (id: string) => void }>
}

export interface FakeSessionTreeCtx {
  readonly ctx: Record<string, unknown>
  readonly slots: FakeSlotHost
  readonly contextMenus: FakeMenuHost
  readonly effects: Array<() => void>
  readonly workspacesSnapshot: {
    phase: string
    state: string
    items: Array<Record<string, unknown>>
    archivedSessionIds: string[]
    pinnedSessionIds: string[]
  }
  readonly workspaces: { readonly list: Obs<WorkspaceSnapshot>; readonly rename: unknown; readonly delete: unknown; readonly insertBefore: unknown; readonly create: unknown }
  readonly sessions: Record<string, unknown>
  readonly uiWorkspace: { view?: { actions?: Record<string, unknown> } } & Record<string, unknown>
  readonly remoteAccess: { source: (scope: string, id: string, action: string) => Obs<boolean> }
  readonly locality: { register: () => () => void; bind: () => (key: string) => string }
  readonly markStatus: (sessionId: string, unread: boolean) => Promise<void>
}

/**
 * Build the fake context.
 * @param options.workspaceItems - workspace rows the browser/menu reads.
 * @param options.officialViewActions - optional `uiWorkspace.view.actions` (C2 path A).
 */
export function createFakeSessionTreeCtx(options: {
  workspaceItems?: Array<Record<string, unknown>>
  officialViewActions?: Record<string, unknown>
} = {}): FakeSessionTreeCtx {
  const registrations: RecordedSlot[] = []
  const entriesBySlot = new Map<string, RecordedSlot[]>()
  const slots: FakeSlotHost = {
    registrations,
    entriesBySlot,
    provideRoot: () => { },
    entries: (name) => entriesBySlot.get(name) ?? [],
    subscribe: () => () => { },
    inject: (_key, callback) => {
      const result = callback()
      if (result !== null && typeof result === 'object' && Symbol.iterator in result) {
        for (const _ of result as Iterable<unknown>) { /* generators run their yields */ }
      }
      return () => { }
    },
    register: (slotOptions, component) => {
      const entry: RecordedSlot = { options: slotOptions, component }
      registrations.push(entry)
      const list = entriesBySlot.get(slotOptions.name) ?? []
      list.push(entry)
      entriesBySlot.set(slotOptions.name, list)
      return () => { }
    },
    registerFactory: () => () => { },
  }

  // ---- In-memory context-menu registry ----
  const contributions: RecordedContribution[] = []
  const selections: string[] = []
  const resolvedTargets: Array<{ kind: string; value: Record<string, unknown> | undefined }> = []
  const opener = obs<string | null>(null)
  const resolveTarget = (kind: string, value: unknown) => {
    resolvedTargets.push({ kind, value: value as Record<string, unknown> | undefined })
    const providers = contributions
      .filter(contribution => contribution.target === kind)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id))
    const lifetime = new AbortController()
    let items: ResolvedMenuItem[] = []
    const callbacks = new Map<string, () => void | Promise<void>>()
    // Official projection (dsh-client-ui-context-menu registry.ts:109-115):
    // every view item id is `<encodeURIComponent(providerId)>/<encodeURIComponent(actionId)>`
    // and selection callbacks are keyed by that projected id.
    const ready = Promise.all(providers.map(async (provider) => {
      try {
        const actions = await provider.resolve(value, lifetime.signal)
        return { provider, actions }
      } catch {
        return { provider, actions: [] as readonly ResolvedMenuItem[] }
      }
    })).then((results) => {
      items = results.flatMap(({ provider, actions }) => {
        const parent = encodeURIComponent(provider.id)
        return actions.map((item) => {
          const id = `${parent}/${encodeURIComponent(item.id)}`
          if (item.run !== undefined) callbacks.set(id, item.run)
          return { ...item, id }
        })
      })
    }).catch(() => { items = [] })
    const source = obs<readonly ResolvedMenuItem[]>([])
    // Keep the observable live for callers reading after ready.
    const liveSource: Obs<readonly ResolvedMenuItem[]> = {
      getSnapshot: () => items,
      subscribe: (listener) => {
        void ready.then(() => { listener() })
        return () => { }
      },
    }
    void source
    return {
      source: liveSource,
      ready: ready.then(() => { }),
      select: (id: string) => {
        selections.push(id)
        const run = callbacks.get(id)
        if (run !== undefined) void run()
      },
      dispose: () => { lifetime.abort() },
    }
  }
  const contextMenus: FakeMenuHost = {
    contributions,
    selections,
    resolvedTargets,
    opener,
    register: (contribution) => {
      contributions.push(contribution)
      return () => { }
    },
    resolve: (target) => resolveTarget(target.kind, target.value),
    resolveAll: async (kind, value) => {
      const occurrence = resolveTarget(kind, value)
      await occurrence.ready
      return {
        items: occurrence.source.getSnapshot(),
        select: occurrence.select,
      }
    },
  }

  const effects: Array<() => void> = []
  const workspaceItems = options.workspaceItems ?? []
  const workspacesSnapshot = {
    phase: 'loading',
    state: 'loading',
    items: workspaceItems,
    archivedSessionIds: [] as string[],
    pinnedSessionIds: [] as string[],
  }
  const workspacesList = obs<WorkspaceSnapshot>(workspacesSnapshot as unknown as WorkspaceSnapshot)
  const workspaces = {
    list: workspacesList,
    rename: async () => { },
    delete: async () => { },
    insertBefore: async () => { },
    create: async () => ({}),
  }
  const sessionsList = obs<SessionListState>({ phase: 'loading', ids: [], byId: {} } as unknown as SessionListState)
  const sessions: Record<string, unknown> = {
    list: sessionsList,
    searchResultLimit: 20,
    search: async () => ({ ok: true, value: { items: [], hasMore: false } }),
    retain: () => ({ release: () => { } }),
    subagentAddress: () => undefined,
  }
  const sessionStatus = obs(new Map())
  const markStatus = async (): Promise<void> => { }
  const uiSession = { sessionStatus: { ...sessionStatus, mark: markStatus } }
  const uiWorkspace: FakeSessionTreeCtx['uiWorkspace'] = {
    openSession: () => { },
    archiveAllSessions: async () => [],
    startSession: () => { },
    unarchiveSession: async () => { },
    forkSession: async () => { },
    archiveSession: async () => { },
    ...(options.officialViewActions === undefined ? {} : { view: { actions: options.officialViewActions } }),
  }
  const remoteAccess: FakeSessionTreeCtx['remoteAccess'] = {
    source: () => obs(true),
  }
  const locality = {
    register: () => () => { },
    bind: () => (key: string) => key,
  }
  const remote = {
    directoryPicker: {},
    $host: { home: '/home/test' },
  }
  const shortcuts = {
    catalog: obs([]),
    config: obs({ revision: 'rev-1' }),
  }
  const layout = {
    beginNavigation: () => new AbortController().signal,
    selectPanel: () => { },
  }
  const services: Record<string, unknown> = {
    sessions,
    workspaces,
    uiWorkspace,
    productAnalytics: undefined,
  }
  const ctx: Record<string, unknown> = {
    slots,
    contextMenus,
    effect: (fn: () => (() => void) | void) => {
      const dispose = fn()
      if (typeof dispose === 'function') effects.push(dispose)
      return dispose
    },
    on: () => () => { },
    emit: () => { },
    get: (name: string) => services[name],
    remote,
    remoteAccess,
    locale: locality,
    shortcuts,
    uiSession,
    layout,
    waterfall: async (_event: string, _id: unknown, next: () => Promise<unknown>) => next(),
  }
  return {
    ctx,
    slots,
    contextMenus,
    effects,
    workspacesSnapshot,
    workspaces,
    sessions,
    uiWorkspace,
    remoteAccess,
    locality,
    markStatus,
  }
}
