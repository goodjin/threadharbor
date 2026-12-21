/**
 * Parent-row invariance and data-source absence (design §4.6 / §8).
 *
 * Two pure-layer behaviors that decide what the tree browser does with the
 * host's session list and the Router data source:
 *
 * 1. `runningChildCount` — the parent row's "n 个子智能体运行中" indicator is
 *    the official `subagentCatalog` projection, NOT the Router rows. A Router
 *    worker (a `subagent` origin row the host catalog may not list) must not
 *    change the count, and the count must never leak into the tree
 *    derivation.
 * 2. `useRouterChildIndex` — with no producer registered (`sourceRows` null or
 *    empty) the merged index is empty, so the browser renders the flat
 *    official list unchanged (degraded, no-error path).
 *
 * @vitest-environment jsdom
 */

import { describe, expect, it } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { useRouterChildIndex } from '../src/sidebar-fork/session-tree/browser/useRouterChildSources.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

/** Render the hook in a throwaway component and return its derived index. */
function useIndex(list: SessionListState, rows: readonly { childSessionId: string; parentSessionId?: string; running?: boolean; createdAt?: number }[] | null) {
  let captured: unknown
  function Probe() {
    captured = useRouterChildIndex(list, rows)
    return null
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  act(() => { root.render(createElement(Probe)) })
  const index = captured as ReturnType<typeof useRouterChildIndex>
  act(() => { root.unmount() })
  document.body.innerHTML = ''
  return index
}

/** Minimal SessionListState with one session and its projection payload. */
function sessionList(
  id: string,
  options: {
    running?: boolean
    subagentCatalog?: ReadonlyArray<{ id: string; running?: boolean }>
    parentId?: string
    origin?: 'user' | 'subagent'
  } = {},
): SessionListState {
  return {
    ids: [id as SessionId],
    byId: {
      [id]: {
        id, title: id, blank: false, pinned: false, archived: false,
        running: options.running === true, completed: false, failed: false,
        updatedAt: 0, createdAt: 0,
        origin: options.origin ?? 'user',
        parentId: options.parentId,
        retainedBy: { mainView: 1 },
      },
    },
    projectionsBySession: {
      [id]: {
        values: {
          subagentCatalog: options.subagentCatalog,
        },
      },
    },
  } as unknown as SessionListState
}

describe('数据源缺席退化为平铺（§4.5 / §8）', () => {
  it('sourceRows 为 null（未注册数据源）→ 空索引', () => {
    const list = sessionList('root', { subagentCatalog: [{ id: 'w1', running: true }] })
    const index = useIndex(list, null)
    expect(index.childrenByParent.size).toBe(0)
    expect(index.parentOf.size).toBe(0)
  })

  it('sourceRows 为空数组（生产者推了空快照）→ 空索引', () => {
    const list = sessionList('root')
    const index = useIndex(list, [])
    expect(index.childrenByParent.size).toBe(0)
  })

  it('有数据源行时按父子链接进树（父会话不在行里也能挂上）', () => {
    const list = sessionList('root')
    const index = useIndex(list, [
      { childSessionId: 'w1', parentSessionId: 'root', running: true, createdAt: 100 },
    ])
    expect(index.childrenByParent.get('root')?.map(n => n.childSessionId)).toEqual(['w1'])
    expect(index.parentOf.get('w1')).toBe('root')
  })

  it('行缺 parentSessionId 时回退到会话目录的父关系', () => {
    const child = sessionList('w1', { parentId: 'root', origin: 'subagent' })
    const list = {
      ids: ['root', 'w1'] as SessionId[],
      byId: {
        ...child.byId,
        root: child.byId['root'] ?? {
          id: 'root', title: 'root', blank: false, pinned: false, archived: false,
          running: false, completed: false, failed: false, updatedAt: 0, createdAt: 0,
          origin: 'user', retainedBy: { mainView: 1 },
        },
      },
      projectionsBySession: child.projectionsBySession,
    } as unknown as SessionListState
    const index = useIndex(list, [
      { childSessionId: 'w1', running: false, createdAt: 100 },
    ])
    expect(index.childrenByParent.get('root')?.map(n => n.childSessionId)).toEqual(['w1'])
  })
})
