/** @vitest-environment jsdom */
import { beforeAll, it, expect, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { BotList } from '../src/sidebar-fork/BotList.tsx'
import { botSessions } from '../src/sidebar-fork/botSessions.ts'
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// jsdom 不实现 <dialog> 的模态方法；这里只补测试所需的最小行为。
beforeAll(() => {
  const proto = ((globalThis as { HTMLDialogElement?: typeof HTMLElement }).HTMLDialogElement ?? HTMLElement).prototype as unknown as Record<string, unknown>
  if (typeof proto.showModal !== 'function')
    proto.showModal = function (this: HTMLElement) { this.setAttribute('open', '') }
  if (typeof proto.close !== 'function')
    proto.close = function (this: HTMLElement) { this.removeAttribute('open'); this.dispatchEvent(new Event('close')) }
})

const flush = () => act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })

it('opens canonical Bot and task sessions, excludes only the Bot from ordinary rows', async () => {
  const div = document.createElement('div'),
    root = createRoot(div),
    open = vi.fn()
  vi.stubGlobal('fetch', async () => ({
    ok: true,
    json: async () => ({
      spaces: [],
      bots: [
        {
          id: 'bot',
          name: '小智',
          sid: 'main',
          tasks: [{ id: '1', title: '检查', state: '执行中', sid: 'work' }],
        },
      ],
    }),
  }))
  try {
    await act(async () => root.render(createElement(BotList, { open })))
    await flush()
    expect([...botSessions.snapshot()]).toEqual(['main'])
    const click = (label: string) =>
      act(() => {
        Array.from(div.querySelectorAll('button'))
          .find((b) => b.textContent?.includes(label))!
          .click()
      })
    await click('小智')
    await click('1')
    await click('检查')
    expect(open.mock.calls).toEqual([['main'], ['work']])
  } finally {
    act(() => root.unmount())
    vi.unstubAllGlobals()
  }
  expect(botSessions.snapshot().size).toBe(0)
})

it('uses the two Bot dot presets and keeps the original action icons', async () => {
  const div = document.createElement('div')
  const root = createRoot(div)
  vi.stubGlobal('fetch', async () => ({
    ok: true,
    json: async () => ({ spaces: [], bots: [{ id: 'bot', name: '小智', sid: 'main', tasks: [] }] }),
  }))
  try {
    await act(async () => root.render(createElement(BotList, { open: vi.fn() })))
    await flush()
    const header = div.querySelector('button[aria-expanded]')!
    const face = 'svg[aria-hidden="true"][viewBox="0 0 20 20"][fill="currentColor"]'
    expect(header.querySelectorAll(`${face}[width="20"][height="20"] > circle[fill-opacity]`)).toHaveLength(17)
    expect(div.querySelectorAll(`[role="listitem"] ${face}[width="16"][height="16"] > circle[fill-opacity]`)).toHaveLength(13)
    expect(header.querySelector('svg[viewBox="0 0 16 16"] > path')).not.toBeNull()
    expect(div.querySelector('[title="创建 Bot"] svg > path')).not.toBeNull()
    expect(div.querySelector('[title="关闭"] svg > path')).not.toBeNull()
    expect(div.querySelectorAll('[title="管理 Bot"] svg > circle')).toHaveLength(3)
  } finally {
    act(() => root.unmount())
    vi.unstubAllGlobals()
  }
})

it('keeps the Bot column visible while the service is unavailable and enables create once it answers', async () => {
  for (const status of [200, 503, 404]) {
    const div = document.createElement('div'),
      root = createRoot(div)
    vi.stubGlobal('fetch', async () => ({
      ok: status === 200,
      status,
      json: async () => ({ spaces: [], bots: [] }),
    }))
    try {
      await act(async () => root.render(createElement(BotList, { open: vi.fn() })))
      await flush()
      // 栏目始终在：标题行与创建按钮都在，只有服务可用时创建按钮可点、有提示可见
      expect(div.querySelector('section[aria-label="Bot"]')).not.toBeNull()
      const add = div.querySelector('[title="创建 Bot"], [aria-label="创建 Bot"]') as HTMLButtonElement
      expect(add).not.toBeNull()
      expect(add.disabled).toBe(status !== 200)
      expect(!!div.querySelector('[role="alert"]')).toBe(status !== 200)
      expect(div.querySelector('[role="list"]')).toBeNull()
    } finally {
      act(() => root.unmount())
      vi.unstubAllGlobals()
    }
  }
})

it('edits Feishu app info per Bot and sends it with the edit request', async () => {
  const div = document.createElement('div'),
    root = createRoot(div)
  const bot = {
    id: 'bot-1', sid: 'main', name: '小智', duty: '助理', keep: 20, budget: 76000, peers: 1, paused: 0, scope: null,
    feishu: { appId: 'cli_old123456', brand: 'feishu', sender: 'ou_me', chat: '' }, channel: '飞书在线', tasks: [],
  }
  const posts: Array<Record<string, unknown>> = []
  vi.stubGlobal('fetch', async (_url: string, init?: { method?: string; body?: string }) => {
    if (init?.body) posts.push(JSON.parse(init.body) as Record<string, unknown>)
    return { ok: true, status: 200, json: async () => ({ spaces: [], bots: [bot], feishuAvailable: true }) }
  })
  try {
    await act(async () => root.render(createElement(BotList, { open: vi.fn() })))
    await flush()
    await act(async () => {
      ;(div.querySelector('[aria-label="管理 小智"]') as HTMLButtonElement).click()
    })
    const dialog = div.querySelector('dialog')!
    expect(dialog.hasAttribute('open')).toBe(true)
    const field = (name: string) => dialog.querySelector(`[name="${name}"]`) as HTMLInputElement
    expect(field('feishuEnabled').checked).toBe(true)
    expect(field('feishuAppId').value).toBe('cli_old123456')
    expect(field('feishuSecret').type).toBe('password')
    expect(field('feishuSecret').placeholder).toContain('留空')
    // 修改允许用户；Secret 留空表示沿用
    field('feishuSender').value = 'ou_other'
    await act(async () => {
      dialog.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flush()
    expect(posts).toHaveLength(1)
    expect(posts[0]!.action).toBe('edit')
    expect(posts[0]!.feishu).toEqual({
      appId: 'cli_old123456', appSecret: '', brand: 'feishu', sender: 'ou_other', chat: '',
    })
  } finally {
    act(() => root.unmount())
    vi.unstubAllGlobals()
  }
})

it('shows the default workspace as 默认工作区 and submits an empty selection for the server to default', async () => {
  const div = document.createElement('div'),
    root = createRoot(div)
  const bot = {
    id: 'bot-1', sid: 'main', name: '小智', duty: '', keep: 20, budget: 76000, peers: 1, paused: 0,
    scope: ['dsh-default'], tasks: [],
  }
  const spaces = [
    { id: 'dsh-default', title: 'default-workspace', path: '/Users/x/Documents/default-workspace' },
    { id: 'w1', title: '项目', path: '/p' },
  ]
  const posts: Array<Record<string, unknown>> = []
  vi.stubGlobal('fetch', async (_url: string, init?: { body?: string }) => {
    if (init?.body) posts.push(JSON.parse(init.body) as Record<string, unknown>)
    return { ok: true, status: 200, json: async () => ({ spaces, defaultSpaceId: 'dsh-default', bots: [bot], feishuAvailable: true }) }
  })
  try {
    await act(async () => root.render(createElement(BotList, { open: vi.fn() })))
    await flush()
    await act(async () => {
      ;(div.querySelector('[aria-label="管理 小智"]') as HTMLButtonElement).click()
    })
    const dialog = div.querySelector('dialog')!
    await act(async () => {
      ;(dialog.querySelectorAll('details')[0]!.querySelector('summary') as HTMLElement).click()
    })
    const details = dialog.querySelectorAll('details')[0]!
    expect(details.textContent).toContain('默认工作区')
    expect(details.textContent).not.toContain('default-workspace')
    expect(details.textContent).toContain('没有勾选任何工作区时')
    const field = (name: string) => dialog.querySelector(`[name="${name}"]`) as HTMLInputElement
    // 取消「所有本机工作区」并全部取消勾选 → 提交空选择，由服务端给默认工作区
    field('all').checked = false
    for (const box of details.querySelectorAll<HTMLInputElement>('input[name="space"]')) box.checked = false
    await act(async () => {
      dialog.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flush()
    expect(posts).toHaveLength(1)
    expect(posts[0]!.scope).toEqual([])
  } finally {
    act(() => root.unmount())
    vi.unstubAllGlobals()
  }
})

it('hides Bot sessions from both the flat list and their workspace membership', async () => {
  const { withoutBotSessions } = await import('../src/sidebar-fork/botSessions.ts')
  const list = {
    ids: ['a', 'bot', 'b'],
    byId: { a: { id: 'a' }, bot: { id: 'bot' }, b: { id: 'b' } },
    phase: 'ready',
  } as const
  const filtered = withoutBotSessions(list as never, new Set(['bot'])) as unknown as {
    ids: string[]
    byId: Record<string, unknown>
    phase: string
  }
  expect(filtered.ids).toEqual(['a', 'b'])
  expect(Object.keys(filtered.byId)).toEqual(['a', 'b'])
  expect(filtered.phase).toBe('ready')
  // 输入不被修改；没有 Bot 时原样返回
  expect(list.ids).toEqual(['a', 'bot', 'b'])
  expect(withoutBotSessions(list as never, new Set())).toBe(list)
})
