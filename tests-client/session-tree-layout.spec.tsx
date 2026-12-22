/**
 * Layout gates for the session tree (design §4.8 / §8, N12).
 *
 * - narrow rail (collapsed sidebar): the shell does not render the session
 *   tree hole at all, so neither parent nor child rows mount;
 * - viewing a remote host (the outer shell embeds the remote page): the shell
 *   likewise does not render the session tree hole.
 *
 * HostRow is replaced with a button that flips the shell's viewing state, so
 * the test drives the real ForkSidebar render conditions.
 *
 * @vitest-environment jsdom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'

vi.mock('../src/sidebar-fork/HostRow.tsx', () => ({
  HostRow: ({ onViewingChange }: { onViewingChange?: (viewing: boolean) => void }) =>
    createElement('button', {
      type: 'button',
      'data-testid': 'view-remote',
      onClick: () => { onViewingChange?.(true) },
    }, 'view remote'),
}))

import { ForkSidebar } from '../src/sidebar-fork/ForkSidebar.tsx'
import { zh } from '../src/locales.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

function t(key: string, params?: Record<string, unknown>): string {
  return zh[key as keyof typeof zh]!.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))
}

type Mounted = {
  container: HTMLDivElement
  root: Root
  slotNames: string[]
}

async function mount(options: { collapsed?: boolean } = {}): Promise<Mounted> {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const slotNames: string[] = []
  const props = {
    t,
    collapsed: options.collapsed ?? false,
    width: 284,
    startSession: vi.fn(),
    toggleSidebar: vi.fn(),
    selectPanel: vi.fn(),
    usePanels: () => [],
    usePanelInfo: () => false,
    useShortcuts: () => undefined,
    renderSlot: (name: string) => {
      slotNames.push(name)
      return createElement('span', { 'data-slot': name })
    },
  } as unknown as Parameters<typeof ForkSidebar>[0]
  await act(async () => { root.render(createElement(ForkSidebar, props)) })
  return { container, root, slotNames }
}

beforeEach(() => {
  document.body.innerHTML = ''
  window.history.replaceState({}, '', '/')
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('会话树的布局门禁（N12）', () => {
  it('展开态渲染 threadharbor.sidebar.sessionTree 孔', async () => {
    const mounted = await mount()
    expect(mounted.slotNames).toContain('threadharbor.sidebar.sessionTree')
    expect(mounted.container.querySelector('[data-slot="threadharbor.sidebar.sessionTree"]')).not.toBeNull()
    await act(async () => { mounted.root.unmount() })
  })

  it('窄轨折叠时不渲染会话树孔（父行/子行不会挂载）', async () => {
    const mounted = await mount({ collapsed: true })
    expect(mounted.slotNames).not.toContain('threadharbor.sidebar.sessionTree')
    expect(mounted.container.querySelector('[data-slot="threadharbor.sidebar.sessionTree"]')).toBeNull()
    await act(async () => { mounted.root.unmount() })
  })

  it('看远端（嵌入远端页面）时不渲染会话树孔', async () => {
    const mounted = await mount()
    expect(mounted.slotNames).toContain('threadharbor.sidebar.sessionTree')
    mounted.slotNames.length = 0
    const viewRemote = mounted.container.querySelector<HTMLButtonElement>('[data-testid="view-remote"]')
    expect(viewRemote).not.toBeNull()
    await act(async () => { viewRemote!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(mounted.slotNames).not.toContain('threadharbor.sidebar.sessionTree')
    expect(mounted.container.querySelector('[data-slot="threadharbor.sidebar.sessionTree"]')).toBeNull()
    await act(async () => { mounted.root.unmount() })
  })
})
