/**
 * 会话导航走官方 `uiWorkspace` 服务（设计 §4.4 C7；2026-12-23 现场的回归）。
 *
 * 现场：复制件曾自己 `new` 一份 `UiWorkspaceService`，点击行时它只放掉自己
 * 持有的 main-view 引用，官方那份（启动恢复时攥住的）永远在；主区按
 * `retainedBy.mainView` 的引用计数判定「当前会话」，于是点任何会话都切不过去。
 *
 * 这里钉住的不变量：
 * 1. 复制件在注册期与点击时都**不**调用 `sessions.retain`——它不恢复启动选择、
 *    不持有任何 main-view 引用，官方服务是唯一的持有者；
 * 2. 复制件发起的导航（打开 / 新建 / 取消归档）逐个落到官方
 *    `uiWorkspace` 服务的同名方法，实参原样透传；
 * 3. 行内双击改名的确认与官方 `renameSession` 同款：一次 `workspaceOperation`
 *    retain 包住 `session.rename`，Host 拒绝时抛错；
 * 4. 官方服务缺席时注册层直接报错，绝不悄悄退回私有实例；
 * 5. 复制件只注册自己的改名对话框与提示条两个 overlay，不注册归档确认框。
 *
 * @vitest-environment jsdom
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', async () => await import('./stubs/ui-primitives-client.ts'))
import {
  apply as applySessionTree,
  SESSION_TREE_SLOT,
} from '../src/sidebar-fork/session-tree/register.ts'
import type { WorkspaceBrowserInjected } from '../src/sidebar-fork/session-tree/browser/contract/slots.ts'
import { createFakeSessionTreeCtx } from './helpers/fake-session-tree-ctx.ts'

beforeEach(() => {
  window.localStorage.clear()
})

/** The browser registration's inject face: what the copied rows call. */
function browserInjectedOf(host: ReturnType<typeof createFakeSessionTreeCtx>): WorkspaceBrowserInjected {
  const entries = host.slots.entriesBySlot.get(SESSION_TREE_SLOT) ?? []
  expect(entries).toHaveLength(1)
  const inject = entries[0]!.options.inject as () => WorkspaceBrowserInjected
  return inject()
}

/** overlay entries the copy registered, by id. */
function overlayIdsOf(host: ReturnType<typeof createFakeSessionTreeCtx>): string[] {
  return host.slots.registrations
    .filter(entry => entry.options.name === 'shell.overlay')
    .map(entry => entry.options.id ?? '')
    .sort()
}

describe('注册期：复制件不是第二个 main-view 持有者', () => {
  it('apply 全程不调用 sessions.retain（没有启动恢复，没有私有服务实例）', () => {
    const host = createFakeSessionTreeCtx()
    const retain = vi.fn(() => ({ release: () => { } }))
    host.sessions.retain = retain

    applySessionTree(host.ctx as never)

    expect(retain).not.toHaveBeenCalled()
  })

  it('官方 uiWorkspace 服务缺席时注册层报错，不退回私有实例', () => {
    const host = createFakeSessionTreeCtx()
    const originalGet = host.ctx.get as (name: string) => unknown
    host.ctx.get = (name: string) => (name === 'uiWorkspace' ? undefined : originalGet(name))

    expect(() => applySessionTree(host.ctx as never)).toThrow(/official uiWorkspace service is required/)
  })
})

describe('复制件发起的导航逐个落到官方服务', () => {
  it('点击会话行 → 官方 openSession，且不经 sessions.retain', () => {
    const host = createFakeSessionTreeCtx()
    const openSession = vi.fn()
    const retain = vi.fn(() => ({ release: () => { } }))
    host.uiWorkspace.openSession = openSession
    host.sessions.retain = retain
    applySessionTree(host.ctx as never)

    browserInjectedOf(host).open('s2' as never)

    expect(openSession).toHaveBeenCalledOnce()
    expect(openSession).toHaveBeenCalledWith('s2')
    expect(retain).not.toHaveBeenCalled()
  })

  it('工作区里新建会话 → 官方 startSession（实参原样透传）', () => {
    const host = createFakeSessionTreeCtx()
    const startSession = vi.fn()
    host.uiWorkspace.startSession = startSession
    applySessionTree(host.ctx as never)

    const options = { agentPreset: 'dsh-router' }
    browserInjectedOf(host).startSession('ws-1' as never, options)

    expect(startSession).toHaveBeenCalledOnce()
    expect(startSession).toHaveBeenCalledWith('ws-1', options)
  })

  it('取消归档 → 官方 unarchiveSession', async () => {
    const host = createFakeSessionTreeCtx()
    const unarchiveSession = vi.fn().mockResolvedValue(undefined)
    host.uiWorkspace.unarchiveSession = unarchiveSession
    applySessionTree(host.ctx as never)

    await browserInjectedOf(host).unarchiveSession('s9' as never)

    expect(unarchiveSession).toHaveBeenCalledOnce()
    expect(unarchiveSession).toHaveBeenCalledWith('s9')
  })
})

describe('行内双击改名：与官方 renameSession 同款', () => {
  /** The rename dialog overlay's inject face. */
  function renameDialogInjectedOf(host: ReturnType<typeof createFakeSessionTreeCtx>): {
    renameSession: (sessionId: string, title: string) => Promise<void>
  } {
    const entry = host.slots.registrations.find(row => row.options.name === 'shell.overlay' && row.options.id === 'threadharbor.session-rename')
    expect(entry).toBeDefined()
    return (entry!.options.inject as () => { renameSession: (sessionId: string, title: string) => Promise<void> })()
  }

  it('确认改名 = 一次 workspaceOperation retain 包住 session.rename', async () => {
    const host = createFakeSessionTreeCtx()
    const rename = vi.fn().mockResolvedValue(undefined)
    const using = vi.fn(async (_id: unknown, _options: unknown, operation: (reference: unknown) => unknown) => {
      await operation({ binding: { session: { rename } } })
      return { ok: true }
    })
    host.sessions.using = using
    applySessionTree(host.ctx as never)

    await renameDialogInjectedOf(host).renameSession('s1', '新标题')

    expect(rename).toHaveBeenCalledOnce()
    expect(rename).toHaveBeenCalledWith('新标题')
    const [id, options] = using.mock.calls[0]!
    expect(id).toBe('s1')
    // A short operation retain — never a main-view reference.
    expect(options).toEqual({ source: 'workspaceOperation' })
  })

  it('Host 拒绝时抛出 Host 给的错误信息', async () => {
    const host = createFakeSessionTreeCtx()
    host.sessions.using = vi.fn(async () => ({ ok: false, error: new Error('session/rename-refused') }))
    applySessionTree(host.ctx as never)

    await expect(renameDialogInjectedOf(host).renameSession('s1', 'x')).rejects.toThrow('session/rename-refused')
  })
})

describe('overlay 注册面', () => {
  it('只注册改名对话框与提示条；归档确认框只有官方那一份', () => {
    const host = createFakeSessionTreeCtx()
    applySessionTree(host.ctx as never)

    expect(overlayIdsOf(host)).toEqual(['threadharbor.row-toast', 'threadharbor.session-rename'])
  })
})
