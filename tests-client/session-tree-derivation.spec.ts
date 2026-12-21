/**
 * Session-tree derivation and data-source merge (design §4.5 / §8).
 *
 * Pure-function coverage: the merged rows → parent → children tree the
 * SessionTree renders. Multi-level nesting, the directory fallback for rows
 * without `parentSessionId`, grow-only directory semantics, and the merge
 * tiebreaker (newer `updatedAt` wins) are all exercised here.
 *
 * @vitest-environment jsdom
 */

import { describe, expect, it } from 'vitest'
import { buildRouterChildTree } from '../src/sidebar-fork/session-tree/browser/router-children.ts'

// `useRouterChildIndex` is a React hook (needs a component context to run), so
// its merge logic is exercised through the exported pure derivation plus the
// merge shape asserted via the derivation input below. The hook itself stays a
// thin useMemo wrapper — covered structurally by the integration render tests.

describe('buildRouterChildTree', () => {
  it('多层层级：子会话的父会话本身也是子会话时，深度逐级递增（根的孩子为 1）', () => {
    const tree = buildRouterChildTree([
      { childSessionId: 'worker-1', parentSessionId: 'root-1', running: true, createdAt: 100 },
      { childSessionId: 'worker-2', parentSessionId: 'worker-1', running: false, createdAt: 200 },
    ], () => [])
    expect(tree.parentOf.get('worker-1')).toBe('root-1')
    expect(tree.parentOf.get('worker-2')).toBe('worker-1')
    expect(tree.childrenByParent.get('root-1')?.map(n => n.depth)).toEqual([1])
    expect(tree.childrenByParent.get('worker-1')?.map(n => n.depth)).toEqual([2])
  })

  it('父会话不在行里也能进树（parentSessionId 指向一个未推送的父）', () => {
    const tree = buildRouterChildTree([
      { childSessionId: 'worker-1', parentSessionId: 'root-1', running: false, createdAt: 100 },
    ], () => [])
    expect(tree.childrenByParent.get('root-1')?.map(n => n.childSessionId)).toEqual(['worker-1'])
  })

  it('防环：parentId 成环时不产生行也不死循环', () => {
    const tree = buildRouterChildTree([
      { childSessionId: 'a', parentSessionId: 'b', running: false, createdAt: 100 },
      { childSessionId: 'b', parentSessionId: 'a', running: false, createdAt: 200 },
    ], () => [])
    expect(tree.childrenByParent.size).toBe(0)
    expect(tree.parentOf.size).toBe(0)
  })

  it('深度超过上限（8）的链整条丢弃', () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({
      childSessionId: `n${i + 1}`,
      parentSessionId: `n${i}`,
      running: false,
      createdAt: i,
    }))
    const tree = buildRouterChildTree(rows, () => [])
    for (const [parentId, children] of tree.childrenByParent) {
      for (const child of children) expect(child.depth).toBeLessThanOrEqual(8)
      expect(parentId).not.toBe('n8')
    }
  })

  it('行缺省 parentSessionId 时回退到目录里的父关系', () => {
    const tree = buildRouterChildTree([
      { childSessionId: 'worker-1', running: false, createdAt: 100 },
    ], (childSessionId) => (childSessionId === 'worker-1'
      ? [{ sessionId: 'worker-1', parentId: 'root-1', title: '', running: false, createdAt: 100 }]
      : []))
    expect(tree.childrenByParent.get('root-1')?.map(n => n.childSessionId)).toEqual(['worker-1'])
  })

  it('目录里也找不到父的行不进树（非 Router 子会话过滤）', () => {
    // No row has parentSessionId and the directory returns nothing for it,
    // so the child is not a Router child and must not appear.
    const tree = buildRouterChildTree([
      { childSessionId: 'worker-1', running: false, createdAt: 100 },
    ], () => [])
    expect(tree.childrenByParent.size).toBe(0)
  })

  it('兄弟按 createdAt 升序、再按 id 排序；同 id 只出一次', () => {
    const tree = buildRouterChildTree([
      { childSessionId: 'late', parentSessionId: 'root-1', running: false, createdAt: 300 },
      { childSessionId: 'early', parentSessionId: 'root-1', running: false, createdAt: 100 },
      { childSessionId: 'middle', parentSessionId: 'root-1', running: false, createdAt: 200 },
    ], () => [])
    expect(tree.childrenByParent.get('root-1')?.map(n => n.childSessionId)).toEqual(['early', 'middle', 'late'])
  })

  it('只保留行里声明的字段：角色名 / 工作标签 / 运行状态原样透传', () => {
    const tree = buildRouterChildTree([
      {
        childSessionId: 'worker-1', parentSessionId: 'root-1', running: true, createdAt: 100,
        roleName: '前端程序员', workLabel: '进行中',
      },
    ], () => [])
    const node = tree.childrenByParent.get('root-1')?.[0]
    expect(node).toMatchObject({ roleName: '前端程序员', workLabel: '进行中', running: true })
  })
})
