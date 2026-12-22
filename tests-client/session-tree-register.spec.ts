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
  /** Register the official + third-party `workspace` contributions before the copy applies. */
  function registerOfficialWorkspaceMenus(host: ReturnType<typeof createFakeSessionTreeCtx>, officialRan: string[]): void {
    const contributions = [
      { id: 'workspace.rename', target: 'workspace', order: 100, itemId: 'rename' },
      { id: 'open-in-app.workspace', target: 'workspace', order: 150, itemId: 'open-in-app' },
      { id: 'third.party.workspace', target: 'workspace', order: 200, itemId: 'third-party' },
      { id: 'workspace.archiveAllSessions', target: 'workspace', order: 250, itemId: 'archiveAllSessions' },
      { id: 'workspace.delete', target: 'workspace', order: 300, itemId: 'delete' },
    ]
    for (const contribution of contributions) {
      host.contextMenus.register({
        id: contribution.id,
        target: 'workspace',
        order: contribution.order,
        resolve: () => [{
          id: contribution.itemId,
          label: contribution.itemId,
          run: () => { officialRan.push(contribution.itemId) },
        }],
      })
    }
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
    expect(proxy[0]!.id).toBe('threadharbor.workspace.menu')
  })

  it('自有种类解析出且仅一份菜单：含 open-in-app 等其它贡献、id 沿用原视图、重命名/删除走复制件', async () => {
    const host = createFakeSessionTreeCtx({
      workspaceItems: [{ workspaceId: 'ws-1', title: '项目A', path: '/tmp/ws-1', sessionIds: [] }],
    })
    const officialRan: string[] = []
    registerOfficialWorkspaceMenus(host, officialRan)
    applySessionTree(host.ctx as never)

    const resolution = await host.contextMenus.resolveAll('threadharborWorkspace', {
      workspaceId: 'ws-1', path: '/tmp/ws-1', displayTitle: '项目A',
    })
    // Exactly one proxy contributed; every official/third-party item forwarded once with original ids.
    expect(resolution.items.map(item => item.id)).toEqual([
      'rename', 'open-in-app', 'third-party', 'archiveAllSessions', 'delete',
    ])
    // Resolved official target carries the full workspace value (path included).
    expect(host.contextMenus.resolvedTargets.some(target =>
      target.kind === 'workspace' && target.value?.workspaceId === 'ws-1' && target.value?.path === '/tmp/ws-1')).toBe(true)

    // Other contributions forward through the nested resolution's select.
    resolution.select('open-in-app')
    resolution.select('third-party')
    resolution.select('archiveAllSessions')
    expect(officialRan).toEqual(['open-in-app', 'third-party', 'archiveAllSessions'])
    // The proxy forwards non-rename/delete items through nested resolution.select.
    expect([...new Set(host.contextMenus.selections)]).toEqual(['open-in-app', 'third-party', 'archiveAllSessions'])

    // rename/delete do NOT go through the official resolution (they open copy dialogs).
    const rename = resolution.items.find(item => item.id === 'rename')!
    const del = resolution.items.find(item => item.id === 'delete')!
    rename.run?.()
    del.run?.()
    expect(officialRan).not.toContain('rename')
    expect(officialRan).not.toContain('delete')
  })

  it('代理纯函数：rename/delete 调复制件请求回调并传原实参，其它项走 resolution.select', async () => {
    const selected: string[] = []
    const request = vi.fn()
    const resolution = {
      source: { getSnapshot: () => [
        { id: 'rename', label: 'rename' },
        { id: 'open-in-app', label: 'open' },
        { id: 'delete', label: 'del', danger: true },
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
    expect(items.map(item => item.id)).toEqual(['rename', 'open-in-app', 'delete'])
    items[0]!.run!()
    expect(request).toHaveBeenCalledWith('ws-1', '项目A', 'rename')
    items[2]!.run!()
    expect(request).toHaveBeenCalledWith('ws-1', '项目A', 'delete')
    items[1]!.run!()
    expect(selected).toEqual(['open-in-app'])
    expect(request).toHaveBeenCalledTimes(2)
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
