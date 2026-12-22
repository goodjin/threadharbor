/**
 * Registration-level coverage for `applySessionTree` (review B1 + B3).
 *
 * - B1: the client entry's cordis `inject` list contains every service the
 *   copied browser reads (including `remote.directoryPicker`, `uiSession`,
 *   `uiSession.sessionStatus`), and calling `applySessionTree` actually leaves
 *   an occupant in the `threadharbor.sidebar.sessionTree` hole.
 * - B3: the workspace menu is ONE proxy contribution on the copy's own target
 *   kind — the official `workspace` kind gets no extra registration; resolving
 *   the copy's kind forwards every official/third-party item with its original
 *   id (open-in-app, ...), and only rename/delete open the copy's dialogs.
 *
 * @vitest-environment jsdom
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', async () => await import('./stubs/ui-primitives-client.ts'))
import { inject } from '../src/client/index.ts'
import {
  apply as applySessionTree,
  resolveWorkspaceMenuProxy,
  workspaceMenuActionName,
  SESSION_TREE_SLOT,
  SESSION_TREE_SOURCES_SLOT,
} from '../src/sidebar-fork/session-tree/register.ts'
import { WorkspaceBrowser } from '../src/sidebar-fork/session-tree/browser/WorkspaceBrowser.tsx'
import { createFakeSessionTreeCtx } from './helpers/fake-session-tree-ctx.ts'

beforeEach(() => {
  window.localStorage.clear()
})

describe('B1: client inject 列表与注册面', () => {
  it('inject 包含复制件读取的全部服务（含 remote.directoryPicker / uiSession / uiSession.sessionStatus）', () => {
    const required = [
      'contextMenus', 'slots', 'sessions', 'workspaces', 'locale', 'remote',
      'remote.directoryPicker', 'layout', 'shortcuts', 'remoteAccess',
      'uiSession', 'uiSession.sessionStatus',
    ]
    for (const service of required) {
      expect(inject, `inject 缺少 ${service}`).toContain(service)
    }
  })

  it('applySessionTree 之后 threadharbor.sidebar.sessionTree 孔有占用者（WorkspaceBrowser）且声明数据源孔', () => {
    const host = createFakeSessionTreeCtx()
    expect(() => applySessionTree(host.ctx as never)).not.toThrow()
    const browserEntries = host.slots.entriesBySlot.get(SESSION_TREE_SLOT) ?? []
    expect(browserEntries).toHaveLength(1)
    expect(browserEntries[0]!.component).toBe(WorkspaceBrowser)
    // The data-source hole is declared as a child so producers can mount.
    expect(browserEntries[0]!.options.children?.[SESSION_TREE_SOURCES_SLOT]).toEqual({ kind: 'list', scope: 'root' })
    // Row-toast overlay entry also carries its keyed toast hole.
    const rowToast = host.slots.registrations.find(entry => entry.options.name === 'shell.overlay' && entry.options.id === 'threadharbor.row-toast')
    expect(rowToast).toBeDefined()
    expect(rowToast!.options.children?.['threadharbor.sessionTree.toast']).toEqual({ kind: 'keyed', scope: 'root' })
  })
})

describe('B3: 工作区菜单代理贡献（菜单注册表层）', () => {
  const PROXY_ID = 'threadharbor.workspace.menu'
  /** Official projection: `<encodeURIComponent(providerId)>/<encodeURIComponent(actionId)>`. */
  const projected = (providerId: string, actionId: string): string =>
    `${encodeURIComponent(providerId)}/${encodeURIComponent(actionId)}`
  /** Outer projection applied by the registry to our proxy's returned views. */
  const outerId = (innerId: string): string => `${PROXY_ID}/${encodeURIComponent(innerId)}`
  /** Decode one outer view id back to the nested view id our proxy returned. */
  const innerOf = (outer: string): string => decodeURIComponent(outer.slice(outer.indexOf('/') + 1))

  /** Register the official + third-party `workspace` contributions before the copy applies. */
  function registerOfficialWorkspaceMenus(host: ReturnType<typeof createFakeSessionTreeCtx>, officialRan: string[]): void {
    const contributions = [
      // Real official provider/action pairs: the registry projects the views to
      // workspace.rename/rename, workspace.delete/delete, ...
      { id: 'workspace.rename', target: 'workspace', order: 100, actionId: 'rename' },
      { id: 'open-in-app.workspace', target: 'workspace', order: 150, actionId: 'open' },
      { id: 'third.party.workspace', target: 'workspace', order: 200, actionId: 'open' },
      { id: 'workspace.archiveAllSessions', target: 'workspace', order: 250, actionId: 'archiveAllSessions' },
      { id: 'workspace.delete', target: 'workspace', order: 300, actionId: 'delete' },
    ]
    for (const contribution of contributions) {
      const innerId = projected(contribution.id, contribution.actionId)
      host.contextMenus.register({
        id: contribution.id,
        target: 'workspace',
        order: contribution.order,
        resolve: () => [{
          id: contribution.actionId,
          label: contribution.actionId,
          run: () => { officialRan.push(innerId) },
        }],
      })
    }
  }

  /** Read the copy's own workspace-action request store through the browser inject face. */
  function readActionRequest(host: ReturnType<typeof createFakeSessionTreeCtx>): unknown {
    const entry = host.slots.entriesBySlot.get(SESSION_TREE_SLOT)![0]!
    const injected = (entry.options.inject as () => {
      hooks: { workspaceActionRequest: { getSnapshot(): unknown } }
    })()
    return injected.hooks.workspaceActionRequest.getSnapshot()
  }

  it('官方 workspace 种类上没有新增注册；自有种类上恰好一条代理贡献', () => {
    const host = createFakeSessionTreeCtx()
    const officialRan: string[] = []
    registerOfficialWorkspaceMenus(host, officialRan)
    const workspaceBefore = host.contextMenus.contributions.filter(c => c.target === 'workspace')
    applySessionTree(host.ctx as never)
    const workspaceAfter = host.contextMenus.contributions.filter(c => c.target === 'workspace')
    // No new 'workspace' registration — the official list is untouched.
    expect(workspaceAfter).toEqual(workspaceBefore)
    // Exactly one proxy contribution on the copy's own kind.
    const proxy = host.contextMenus.contributions.filter(c => c.target === 'threadharborWorkspace')
    expect(proxy).toHaveLength(1)
    expect(proxy[0]!.id).toBe(PROXY_ID)
  })

  it('回归：真实投影 id（workspace.rename/rename、workspace.delete/delete）命中复制件请求，官方 run 不执行', async () => {
    const host = createFakeSessionTreeCtx({
      workspaceItems: [{ workspaceId: 'ws-1', title: '项目A', path: '/tmp/ws-1', sessionIds: [] }],
    })
    const officialRan: string[] = []
    registerOfficialWorkspaceMenus(host, officialRan)
    applySessionTree(host.ctx as never)
    const resolution = await host.contextMenus.resolveAll('threadharborWorkspace', {
      workspaceId: 'ws-1', path: '/tmp/ws-1', displayTitle: '项目A',
    })
    // Projected ids: outer proxy wraps the nested official projections.
    expect(resolution.items.map(item => innerOf(item.id))).toEqual([
      'workspace.rename/rename',
      'open-in-app.workspace/open',
      'third.party.workspace/open',
      'workspace.archiveAllSessions/archiveAllSessions',
      'workspace.delete/delete',
    ])
    expect(readActionRequest(host)).toBeNull()

    // Select rename → the copy's dialog request store is written; official run untouched.
    resolution.select(outerId('workspace.rename/rename'))
    expect(readActionRequest(host)).toMatchObject({ action: 'rename', workspaceId: 'ws-1', displayTitle: '项目A' })
    expect(officialRan).toEqual([])
    expect(host.contextMenus.selections).not.toContain('workspace.rename/rename')

    // Select delete → copy request replaced with delete; official run untouched.
    resolution.select(outerId('workspace.delete/delete'))
    expect(readActionRequest(host)).toMatchObject({ action: 'delete', workspaceId: 'ws-1', displayTitle: '项目A' })
    expect(officialRan).toEqual([])
    expect(host.contextMenus.selections).not.toContain('workspace.delete/delete')
  })

  it('自有种类解析出且仅一份菜单：含 open-in-app 等其它贡献、id 沿用原视图、rename/delete 走复制件', async () => {
    const host = createFakeSessionTreeCtx({
      workspaceItems: [{ workspaceId: 'ws-1', title: '项目A', path: '/tmp/ws-1', sessionIds: [] }],
    })
    const officialRan: string[] = []
    registerOfficialWorkspaceMenus(host, officialRan)
    applySessionTree(host.ctx as never)

    const resolution = await host.contextMenus.resolveAll('threadharborWorkspace', {
      workspaceId: 'ws-1', path: '/tmp/ws-1', displayTitle: '项目A',
    })
    // Exactly one proxy contributed; every official/third-party item forwarded once,
    // its original (nested projected) id preserved inside the outer projection.
    const innerIds = resolution.items.map(item => innerOf(item.id))
    expect(innerIds).toEqual([
      'workspace.rename/rename',
      'open-in-app.workspace/open',
      'third.party.workspace/open',
      'workspace.archiveAllSessions/archiveAllSessions',
      'workspace.delete/delete',
    ])
    expect(resolution.items.map(item => item.id)).toEqual(innerIds.map(outerId))
    // Resolved official target carries the full workspace value (path included).
    expect(host.contextMenus.resolvedTargets.some(target =>
      target.kind === 'workspace' && target.value?.workspaceId === 'ws-1' && target.value?.path === '/tmp/ws-1')).toBe(true)

    // Other contributions forward through the nested resolution's select.
    resolution.select(outerId('open-in-app.workspace/open'))
    resolution.select(outerId('third.party.workspace/open'))
    resolution.select(outerId('workspace.archiveAllSessions/archiveAllSessions'))
    expect(officialRan).toEqual([
      'open-in-app.workspace/open',
      'third.party.workspace/open',
      'workspace.archiveAllSessions/archiveAllSessions',
    ])

    // rename/delete go to the copy's own request (never the official run / nested select).
    resolution.select(outerId('workspace.rename/rename'))
    expect(readActionRequest(host)).toMatchObject({ action: 'rename' })
    resolution.select(outerId('workspace.delete/delete'))
    expect(readActionRequest(host)).toMatchObject({ action: 'delete' })
    expect(officialRan).not.toContain('workspace.rename/rename')
    expect(officialRan).not.toContain('workspace.delete/delete')
    expect(host.contextMenus.selections).not.toContain('workspace.rename/rename')
    expect(host.contextMenus.selections).not.toContain('workspace.delete/delete')
  })

  it('代理纯函数：按解码末段动作名匹配 rename/delete，原 id 保留，其它项走 resolution.select', async () => {
    const selected: string[] = []
    const request = vi.fn()
    const resolution = {
      source: { getSnapshot: () => [
        { id: 'workspace.rename/rename', label: 'rename' },
        { id: 'open-in-app.workspace/open', label: 'open' },
        { id: 'workspace.delete/delete', label: 'del', danger: true },
        { id: 'workspace.rename/%72ename', label: 'encoded rename' },
      ] },
      ready: Promise.resolve(),
      select: (id: string) => { selected.push(id) },
      dispose: vi.fn(),
    }
    const contextMenus = { resolve: vi.fn(() => resolution) }
    const items = await resolveWorkspaceMenuProxy(
      contextMenus,
      { workspaceId: 'ws-1', path: '/tmp/ws-1', displayTitle: '项目A' },
      request,
    )
    expect(contextMenus.resolve).toHaveBeenCalledWith({
      kind: 'workspace',
      value: { workspaceId: 'ws-1', path: '/tmp/ws-1', displayTitle: '项目A' },
    })
    // Returned actions keep the original view ids.
    expect(items.map(item => item.id)).toEqual([
      'workspace.rename/rename', 'open-in-app.workspace/open', 'workspace.delete/delete', 'workspace.rename/%72ename',
    ])
    items[0]!.run!()
    expect(request).toHaveBeenCalledWith('ws-1', '项目A', 'rename')
    items[2]!.run!()
    expect(request).toHaveBeenCalledWith('ws-1', '项目A', 'delete')
    items[3]!.run!()
    expect(request).toHaveBeenCalledWith('ws-1', '项目A', 'rename')
    items[1]!.run!()
    expect(selected).toEqual(['open-in-app.workspace/open'])
    expect(request).toHaveBeenCalledTimes(3)
    // Decoded last segment matching (direct unit).
    expect(workspaceMenuActionName('workspace.rename/rename')).toBe('rename')
    expect(workspaceMenuActionName('workspace.rename/%72ename')).toBe('rename')
    expect(workspaceMenuActionName('rename')).toBe('rename')
  })

  it('卸载（signal abort）时释放嵌套解析', async () => {
    const dispose = vi.fn()
    const resolution = {
      source: { getSnapshot: () => [] },
      ready: Promise.resolve(),
      select: () => { },
      dispose,
    }
    const controller = new AbortController()
    const items = await resolveWorkspaceMenuProxy(
      { resolve: () => resolution },
      { workspaceId: 'ws-1', path: '/tmp/ws-1', displayTitle: '项目A' },
      () => { },
      controller.signal,
    )
    expect(items).toEqual([])
    controller.abort()
    expect(dispose).toHaveBeenCalledOnce()
  })
})
