/** @vitest-environment jsdom */
import { it, expect, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { BotList } from '../src/sidebar-fork/BotList.tsx'
import { botSessions } from '../src/sidebar-fork/botSessions.ts'
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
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
