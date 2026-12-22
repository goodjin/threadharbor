/**
 * ⌘K / ⌘O key compensation (design §4.4 C3, N1/N2).
 *
 * Two delivery paths:
 * - web / Linux desktop: a window bubbling `keydown` listener matches the live
 *   catalog's effective bindings. The official registry (window bubbling, runs
 *   before us) calls preventDefault when it handles the command — the copy
 *   must still run once. A local control that already handled the event must
 *   suppress the copy.
 * - desktop macOS/Windows: the native keyboard bridge. Only `kind === 'keyboard'`
 *   messages with the current config revision are processed; `repeat` is
 *   ignored; dispose unsubscribes. A Linux desktop keeps the bridge but the host
 *   uses the DOM path, so the copy listens on DOM keydown there too.
 *
 * @vitest-environment jsdom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', async () => await import('./stubs/ui-primitives-client.ts'))
import {
  installWorkspaceShortcutKeys,
  type WorkspaceShortcutKeyHandlers,
} from '../src/sidebar-fork/session-tree/browser/shortcuts.ts'

type Row = {
  readonly id: string
  readonly binding: { readonly code: string; readonly modifiers: readonly string[] } | null
  readonly issue: unknown
  readonly conflicts: readonly string[]
}

/** Live catalog: primary+K = session.search, primary+O = workspace.add. */
function catalog(): readonly Row[] {
  return [
    { id: 'session.search', binding: { code: 'KeyK', modifiers: ['primary'] }, issue: null, conflicts: [] },
    { id: 'workspace.add', binding: { code: 'KeyO', modifiers: ['primary'] }, issue: null, conflicts: [] },
  ]
}

function makeHandlers(overrides: Partial<WorkspaceShortcutKeyHandlers> = {}): WorkspaceShortcutKeyHandlers {
  return {
    search: vi.fn(),
    add: vi.fn(),
    hasDirectoryFlow: () => true,
    directoryBusy: () => false,
    catalog,
    configRevision: () => 'rev-1',
    ...overrides,
  }
}

function keydown(init: KeyboardEventInit, target: EventTarget = document.body): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

let dispose: (() => void) | undefined

beforeEach(() => {
  delete document.documentElement.dataset.platform
  delete (window as { dshDesktop?: unknown }).dshDesktop
  document.body.innerHTML = ''
})

afterEach(() => {
  dispose?.()
  dispose = undefined
  delete document.documentElement.dataset.platform
  delete (window as { dshDesktop?: unknown }).dshDesktop
  document.body.innerHTML = ''
})

describe('⌘K / ⌘O 网页路径（真实 keydown 派发）', () => {
  it('Ctrl+K 触发一次搜索请求；Ctrl+O 触发一次添加工作区', () => {
    const handlers = makeHandlers()
    dispose = installWorkspaceShortcutKeys(handlers)
    keydown({ code: 'KeyK', ctrlKey: true })
    expect(handlers.search).toHaveBeenCalledTimes(1)
    keydown({ code: 'KeyO', ctrlKey: true })
    expect(handlers.add).toHaveBeenCalledTimes(1)
  })

  it('一次按键只触发一次搜索请求', () => {
    const handlers = makeHandlers()
    dispose = installWorkspaceShortcutKeys(handlers)
    keydown({ code: 'KeyK', ctrlKey: true })
    expect(handlers.search).toHaveBeenCalledTimes(1)
    expect(handlers.add).not.toHaveBeenCalled()
  })

  it('官方监听先 preventDefault（注册在复制件之前）→ 复制件仍执行一次', () => {
    const handlers = makeHandlers()
    const official = (event: KeyboardEvent): void => { event.preventDefault() }
    window.addEventListener('keydown', official)
    try {
      dispose = installWorkspaceShortcutKeys(handlers)
      const event = keydown({ code: 'KeyK', ctrlKey: true })
      expect(event.defaultPrevented).toBe(true)
      expect(handlers.search).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener('keydown', official)
    }
  })

  it('本地控件已处理（目标节点 preventDefault）→ 复制件不执行', () => {
    const handlers = makeHandlers()
    dispose = installWorkspaceShortcutKeys(handlers)
    const local = document.createElement('button')
    local.addEventListener('keydown', (event) => { event.preventDefault() })
    document.body.append(local)
    const event = keydown({ code: 'KeyK', ctrlKey: true }, local)
    expect(event.defaultPrevented).toBe(true)
    expect(handlers.search).not.toHaveBeenCalled()
  })

  it('repeat 事件忽略；catalog 里冲突或带 issue 的行不匹配', () => {
    const handlers = makeHandlers()
    dispose = installWorkspaceShortcutKeys(handlers)
    keydown({ code: 'KeyK', ctrlKey: true, repeat: true })
    expect(handlers.search).not.toHaveBeenCalled()

    dispose()
    const blocked = makeHandlers({
      catalog: () => [
        { id: 'session.search', binding: { code: 'KeyK', modifiers: ['primary'] }, issue: 'conflict', conflicts: [] },
        { id: 'workspace.add', binding: { code: 'KeyO', modifiers: ['primary'] }, issue: null, conflicts: ['session.search'] },
      ],
    })
    dispose = installWorkspaceShortcutKeys(blocked)
    keydown({ code: 'KeyK', ctrlKey: true })
    keydown({ code: 'KeyO', ctrlKey: true })
    expect(blocked.search).not.toHaveBeenCalled()
    expect(blocked.add).not.toHaveBeenCalled()
  })

  it('无目录流程或目录流程正忙时 ⌘O 不打开对话框', () => {
    const noFlow = makeHandlers({ hasDirectoryFlow: () => false })
    dispose = installWorkspaceShortcutKeys(noFlow)
    keydown({ code: 'KeyO', ctrlKey: true })
    expect(noFlow.add).not.toHaveBeenCalled()
    dispose()

    const busy = makeHandlers({ directoryBusy: () => true })
    dispose = installWorkspaceShortcutKeys(busy)
    keydown({ code: 'KeyO', ctrlKey: true })
    expect(busy.add).not.toHaveBeenCalled()
  })

  it('用户改键后按 catalog 的新按键触发（⌥ 组合）', () => {
    const handlers = makeHandlers({
      catalog: () => [
        { id: 'session.search', binding: { code: 'KeyK', modifiers: ['alt', 'primary'] }, issue: null, conflicts: [] },
        { id: 'workspace.add', binding: { code: 'KeyO', modifiers: ['primary'] }, issue: null, conflicts: [] },
      ],
    })
    dispose = installWorkspaceShortcutKeys(handlers)
    keydown({ code: 'KeyK', ctrlKey: true })
    expect(handlers.search).not.toHaveBeenCalled()
    keydown({ code: 'KeyK', ctrlKey: true, altKey: true })
    expect(handlers.search).toHaveBeenCalledTimes(1)
  })

  it('非侧栏弹层打开时不触发；侧栏弹层打开时照常触发', () => {
    const handlers = makeHandlers()
    dispose = installWorkspaceShortcutKeys(handlers)
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    dialog.dataset.shortcutModal = 'other'
    document.body.append(dialog)
    keydown({ code: 'KeyK', ctrlKey: true })
    expect(handlers.search).not.toHaveBeenCalled()

    dialog.dataset.shortcutModal = 'sidebar'
    keydown({ code: 'KeyK', ctrlKey: true })
    expect(handlers.search).toHaveBeenCalledTimes(1)
  })

  it('卸载后不再触发', () => {
    const handlers = makeHandlers()
    dispose = installWorkspaceShortcutKeys(handlers)
    dispose()
    dispose = undefined
    keydown({ code: 'KeyK', ctrlKey: true })
    expect(handlers.search).not.toHaveBeenCalled()
  })
})

describe('⌘K / ⌘O 桌面原生键盘桥路径', () => {
  function installBridge(): {
    emit: (message: unknown) => void
    subscribe: ReturnType<typeof vi.fn>
    unsubscribe: ReturnType<typeof vi.fn>
  } {
    let listener: ((message: unknown) => void) | undefined
    const unsubscribe = vi.fn()
    const subscribe = vi.fn((l: (message: unknown) => void) => {
      listener = l
      return unsubscribe
    })
    ;(window as { dshDesktop?: unknown }).dshDesktop = { keyboard: { subscribe } }
    return {
      emit: (message) => { listener?.(message) },
      subscribe,
      unsubscribe,
    }
  }

  beforeEach(() => {
    // Desktop macOS: data-platform drives runtime + platform detection.
    document.documentElement.dataset.platform = 'darwin'
  })

  it('只处理 kind === "keyboard" 且 revision 等于当前配置的消息', () => {
    const handlers = makeHandlers()
    const bridge = installBridge()
    dispose = installWorkspaceShortcutKeys(handlers)
    expect(bridge.subscribe).toHaveBeenCalledOnce()
    // Correct keyboard message (primary = meta on macOS).
    bridge.emit({ kind: 'keyboard', code: 'KeyK', meta: true, revision: 'rev-1' })
    expect(handlers.search).toHaveBeenCalledTimes(1)
    // Non-keyboard kinds ignored.
    bridge.emit({ kind: 'menu', code: 'KeyK', meta: true, revision: 'rev-1' })
    bridge.emit({ kind: 'webview', code: 'KeyK', meta: true, revision: 'rev-1' })
    bridge.emit({ kind: 'iframe', code: 'KeyK', meta: true, revision: 'rev-1' })
    // Stale / missing revision ignored.
    bridge.emit({ kind: 'keyboard', code: 'KeyK', meta: true, revision: 'rev-old' })
    bridge.emit({ kind: 'keyboard', code: 'KeyK', meta: true })
    expect(handlers.search).toHaveBeenCalledTimes(1)
    // workspace.add with the right revision.
    bridge.emit({ kind: 'keyboard', code: 'KeyO', meta: true, revision: 'rev-1' })
    expect(handlers.add).toHaveBeenCalledTimes(1)
  })

  it('repeat 与 composing 消息忽略', () => {
    const handlers = makeHandlers()
    const bridge = installBridge()
    dispose = installWorkspaceShortcutKeys(handlers)
    bridge.emit({ kind: 'keyboard', code: 'KeyK', meta: true, revision: 'rev-1', repeat: true })
    bridge.emit({ kind: 'keyboard', code: 'KeyK', meta: true, revision: 'rev-1', composing: true })
    expect(handlers.search).not.toHaveBeenCalled()
  })

  it('卸载时取消桥订阅', () => {
    const handlers = makeHandlers()
    const bridge = installBridge()
    dispose = installWorkspaceShortcutKeys(handlers)
    dispose()
    dispose = undefined
    expect(bridge.unsubscribe).toHaveBeenCalledOnce()
  })

  it('Linux 桌面即便有桥也走 DOM 路径（官方 native=false），不订阅桥', () => {
    document.documentElement.dataset.platform = 'linux'
    const handlers = makeHandlers()
    const bridge = installBridge()
    dispose = installWorkspaceShortcutKeys(handlers)
    expect(bridge.subscribe).not.toHaveBeenCalled()
    // Linux primary = control.
    keydown({ code: 'KeyK', ctrlKey: true })
    expect(handlers.search).toHaveBeenCalledTimes(1)
  })
})
