/**
 * Workspace context-menu target kinds (design §4.4 C4 / §8).
 *
 * The copied browser keeps the shared official menu as the only menu and only
 * supplies the rename/delete targets that open its own dialogs. The pure
 * `resolveWorkspaceMenuItems` (register.ts) is the contribution body: it
 * returns exactly one entry with the original view id when the remote-access
 * gate is open, and nothing when it is closed — the official stale rename/
 * delete items (whose targets no longer resolve under this fork) never appear,
 * so no duplicate is possible.
 *
 * @vitest-environment jsdom
 */

import { describe, expect, it, vi } from 'vitest'
// register.ts reaches the copied browser chain, which imports the
// `/client` subpath of dsh-client-ui-primitives — a rolldown bundle that
// self-bootstraps through `window.__ModuleLoader__.load` on evaluation. Mock it
// away so the import resolves without running that bootstrap (same pattern as
// session-tree-archived-sync.spec.ts).
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', async () => await import('./stubs/ui-primitives-client.ts'))
import { resolveWorkspaceMenuItems } from '../src/sidebar-fork/session-tree/register.ts'

describe('工作区菜单目标种类（§4.4 C4 / §8）', () => {
  it('rename 门开时贡献一项，id 沿用原视图的 rename', () => {
    const run = vi.fn()
    const items = resolveWorkspaceMenuItems({ kind: 'rename', workspaceId: 'w1', displayTitle: 'W', label: '重命名', canRun: true, run })
    expect(items).toHaveLength(1)
    expect(items[0].id).toBe('rename')
    expect(items[0].icon.key).toBe('workspace.rename')
    expect(items[0].danger).toBeUndefined()
    items[0].run()
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('delete 门开时贡献一项，带 danger 与 separatorBefore，id 为 delete', () => {
    const items = resolveWorkspaceMenuItems({ kind: 'delete', workspaceId: 'w1', displayTitle: 'W', label: '删除工作区', canRun: true, run: vi.fn() })
    expect(items).toHaveLength(1)
    expect(items[0].id).toBe('delete')
    expect(items[0].danger).toBe(true)
    expect(items[0].separatorBefore).toBe(true)
    expect(items[0].icon.key).toBe('workspace.delete')
  })

  it('门关时不贡献任何项（官方失效项不出现，也就不会重复）', () => {
    expect(resolveWorkspaceMenuItems({ kind: 'rename', workspaceId: 'w1', displayTitle: 'W', label: '重命名', canRun: false, run: vi.fn() })).toEqual([])
    expect(resolveWorkspaceMenuItems({ kind: 'delete', workspaceId: 'w1', displayTitle: 'W', label: '删除', canRun: false, run: vi.fn() })).toEqual([])
  })

  it('一次只贡献 rename/delete 两类，不含官方的归档等其它项（那些由官方共用菜单照常贡献）', () => {
    const kinds = (['rename', 'delete'] as const)
      .map(kind => resolveWorkspaceMenuItems({ kind, workspaceId: 'w1', displayTitle: 'W', label: kind, canRun: true, run: vi.fn() }).map(i => i.id))
      .flat()
    expect(kinds.sort()).toEqual(['delete', 'rename'])
  })
})
