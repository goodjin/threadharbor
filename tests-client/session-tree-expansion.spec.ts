/**
 * Tree expansion state machine (design §4.6, v3 baseline rule).
 *
 * Pure state-machine coverage: default collapse, the R0 baseline instant that
 * separates "data arrived late" from "a new child really arrived", R1
 * auto-expand for the selected session's post-baseline children, R2 ancestor
 * opening for a hidden selection, manual-collapse persistence across selection
 * changes and data retract+re-push.
 *
 * The store takes a clock seam (`__now`) so baseline instants are deterministic.
 *
 * @vitest-environment jsdom
 */

import { describe, expect, it } from 'vitest'
import { createTreeExpansionStore } from '../src/sidebar-fork/session-tree/browser/expansion-store.ts'

/** Children map helper: parent → [{ id, createdAt }]. */
function kids(entries: ReadonlyArray<readonly [string, ReadonlyArray<readonly [string, number]>]>): Map<string, readonly { id: string; createdAt: number }[]> {
  return new Map(entries.map(([parent, children]) => [parent, children.map(([id, createdAt]) => ({ id, createdAt }))]))
}

/** A store whose baseline clock is pinned to `now`. */
function makeStore(now: number) {
  const store = createTreeExpansionStore()
  // Override the clock seam so R0 baseline instants are deterministic.
  ;(store as unknown as { __now: () => number }).__now = () => now
  return store
}

describe('createTreeExpansionStore — 默认收起与 R0 基线', () => {
  it('首帧：选中会话已有 3 个子会话 → 全部收起（R0 记基线，不算新增）', () => {
    const store = makeStore(1000)
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', [['w1', 100], ['w2', 200], ['w3', 300]]]]),
      parentOf: new Map([['w1', 'root'], ['w2', 'root'], ['w3', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(false)
  })

  it('首帧无数据、数据晚到（选中会话下 3 个子会话）→ 不展开（R0 第一次从空变成有，记基线）', () => {
    const store = makeStore(1000)
    store.reconcile({ selectedSessionId: 'root', childrenByParent: new Map(), parentOf: new Map() })
    expect(store.isExpanded('root')).toBe(false)
    // 数据晚到：仍是同一次基线，不展开。
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', [['w1', 100], ['w2', 200], ['w3', 300]]]]),
      parentOf: new Map([['w1', 'root'], ['w2', 'root'], ['w3', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(false)
  })

  it('数据晚到之后又来新子会话（父会话是选中会话）→ 展开（R1：createdAt > baselineAt）', () => {
    const store = makeStore(1000)
    store.reconcile({ selectedSessionId: 'root', childrenByParent: new Map(), parentOf: new Map() })
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', [['w1', 100]]]]),
      parentOf: new Map([['w1', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(false)
    // 基线记于 now=1000；之后到达一个 createdAt 更大的新子会话 → 展开。
    ;(store as unknown as { __now: () => number }).__now = () => 5000
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', [['w1', 100], ['w2', 4000]]]]),
      parentOf: new Map([['w1', 'root'], ['w2', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(true)
  })
})

describe('createTreeExpansionStore — 父会话变空与手动收起保持', () => {
  it('父会话的子会话全部消失再出现：消失时保留 manualCollapse，再出现不自动展开', () => {
    const store = makeStore(1000)
    // root 原是展开的（例如 R1 自动展开或用户手动展开过），用户手动收起。
    store.toggle('root') // 展开
    expect(store.isExpanded('root')).toBe(true)
    store.toggle('root') // 收起
    expect(store.isExpanded('root')).toBe(false)
    // 子会话消失（数据源撤回）。
    store.reconcile({ selectedSessionId: 'other', childrenByParent: new Map(), parentOf: new Map() })
    // 子会话重新出现（同一次会话，createdAt 早于基线）→ 不展开，手动收起保持。
    store.reconcile({
      selectedSessionId: 'other',
      childrenByParent: kids([['root', [['w1', 100]]]]),
      parentOf: new Map([['w1', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(false)
  })

  it('数据源撤回再重推（父会话曾被手动收起）→ 手动收起保持，不展开', () => {
    const store = makeStore(1000)
    store.toggle('root') // 展开
    store.toggle('root') // 收起
    store.reconcile({ selectedSessionId: 'other', childrenByParent: new Map(), parentOf: new Map() })
    store.reconcile({
      selectedSessionId: 'other',
      childrenByParent: kids([['root', [['w1', 100], ['w2', 200]]]]),
      parentOf: new Map([['w1', 'root'], ['w2', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(false)
  })
})

describe('createTreeExpansionStore — R1 选中会话自动展开', () => {
  it('选中会话派生出第 1 个子会话 → 展开并保持', () => {
    const store = makeStore(1000)
    store.reconcile({ selectedSessionId: 'root', childrenByParent: new Map(), parentOf: new Map() })
    // 基线（空 → 有一个，记基线）。
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', [['w1', 100]]]]),
      parentOf: new Map([['w1', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(false)
    // 新子会话（createdAt 晚于基线）→ 展开。
    ;(store as unknown as { __now: () => number }).__now = () => 5000
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', [['w1', 100], ['w2', 4000]]]]),
      parentOf: new Map([['w1', 'root'], ['w2', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(true)
  })

  it('选中会话此前手动收起，之后派生新子会话 → 展开，手动标记清掉（R1）', () => {
    const store = makeStore(1000)
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', [['w1', 100]]]]),
      parentOf: new Map([['w1', 'root']]),
    })
    // 先让 root 展开（基线后来一个新子会话，触发 R1 自动展开）。
    ;(store as unknown as { __now: () => number }).__now = () => 5000
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', [['w1', 100], ['w1b', 4000]]]]),
      parentOf: new Map([['w1', 'root'], ['w1b', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(true)
    // 用户手动收起。
    store.toggle('root') // 收起
    expect(store.isExpanded('root')).toBe(false)
    // 之后又来一个晚于基线的新子会话 → 再次展开，手动标记清掉。
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', [['w1', 100], ['w1b', 4000], ['w2', 6000]]]]),
      parentOf: new Map([['w1', 'root'], ['w1b', 'root'], ['w2', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(true)
  })

  it('非选中父会话派生新子会话 → 不展开（R1 只作用于选中会话）', () => {
    const store = makeStore(1000)
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['other', [['o1', 100]]]]),
      parentOf: new Map([['o1', 'other']]),
    })
    ;(store as unknown as { __now: () => number }).__now = () => 5000
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['other', [['o1', 100], ['o2', 4000]]]]),
      parentOf: new Map([['o1', 'other'], ['o2', 'other']]),
    })
    expect(store.isExpanded('other')).toBe(false)
  })
})

describe('createTreeExpansionStore — R2 选中变化打开祖先链', () => {
  it('首帧：选中的是一个第二层子会话，祖先是根 → 根展开、第一层父展开、选中行可见', () => {
    const store = makeStore(1000)
    store.reconcile({
      selectedSessionId: 'w2',
      childrenByParent: new Map(),
      parentOf: new Map([['w1', 'root'], ['w2', 'w1']]),
    })
    expect(store.isExpanded('root')).toBe(true)
    expect(store.isExpanded('w1')).toBe(true)
  })

  it('手动收起祖先 G，之后选中 G 下面的子会话 → G 仍收起（R2 尊重手动标记）', () => {
    const store = makeStore(1000)
    store.reconcile({
      selectedSessionId: 'w1',
      childrenByParent: new Map(),
      parentOf: new Map([['w1', 'root']]),
    })
    store.toggle('root') // 手动收起根
    // 选中 root 下的子会话 w1：root 是手动收起的，R2 不打开它。
    store.reconcile({
      selectedSessionId: 'w1',
      childrenByParent: new Map(),
      parentOf: new Map([['w1', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(false)
  })

  it('非手动收起的祖先 G 处于收起（如初始状态），选中 G 下面的子会话 → G 展开（R2）', () => {
    const store = makeStore(1000)
    // 初始：root 是 w1 的父，w1 是选中会话，但 root 未被展开过。
    store.reconcile({
      selectedSessionId: 'w1',
      childrenByParent: new Map(),
      parentOf: new Map([['w1', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(true)
  })

  it('手动收起 S，点一下别的会话再点回 S → S 仍收起（R2/R3 不清手动标记）', () => {
    const store = makeStore(1000)
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: new Map(),
      parentOf: new Map([['w1', 'root']]),
    })
    store.toggle('root') // 展开
    store.toggle('root') // 收起（手动收起，记 manualCollapse）
    expect(store.isExpanded('root')).toBe(false)
    // 选中别的会话。
    store.reconcile({
      selectedSessionId: 'w1',
      childrenByParent: new Map(),
      parentOf: new Map([['w1', 'root']]),
    })
    // 再点回 root（root 现在是选中会话，但它不是任何会话的子会话，parentOf 无 root）。
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: new Map(),
      parentOf: new Map([['w1', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(false)
  })
})
