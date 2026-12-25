/**
 * Tree expansion state machine (design §4.6, membership-change baseline).
 *
 * Pure state-machine coverage: default collapse, the R0 member-set baseline
 * that separates "data arrived late" from "a new child really arrived", R1
 * auto-expand for a new member of the selected session, R2 ancestor opening
 * only on selection change and only when no collapsed ancestor is manually
 * collapsed, manual-collapse persistence across selection changes and data
 * retract + re-push.
 *
 * The baseline is the member set itself, not a timestamp (N3): dsh-router's
 * `createdAt` is the assignment record's time and cannot order children
 * against a baseline instant.
 *
 * @vitest-environment jsdom
 */

import { describe, expect, it } from 'vitest'
import { createTreeExpansionStore } from '../src/sidebar-fork/session-tree/browser/expansion-store.ts'

/** Children map helper: parent → [childId]. */
function kids(entries: ReadonlyArray<readonly [string, ReadonlyArray<string>]>): Map<string, readonly { id: string }[]> {
  return new Map(entries.map(([parent, children]) => [parent, children.map(id => ({ id }))]))
}

describe('createTreeExpansionStore — 默认收起与 R0 成员基线', () => {
  it('首帧：选中会话已有 3 个子会话 → 全部收起（R0 记成员基线，不算新增）', () => {
    const store = createTreeExpansionStore()
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', ['w1', 'w2', 'w3']]]),
      parentOf: new Map([['w1', 'root'], ['w2', 'root'], ['w3', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(false)
  })

  it('首帧无数据、数据晚到（选中会话下 3 个子会话）→ 不展开（R0 第一次从空变成有，记成员基线）', () => {
    const store = createTreeExpansionStore()
    store.reconcile({ selectedSessionId: 'root', childrenByParent: new Map(), parentOf: new Map() })
    expect(store.isExpanded('root')).toBe(false)
    // 数据晚到：仍算第一次基线，成员都在基线里，不展开。
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', ['w1', 'w2', 'w3']]]),
      parentOf: new Map([['w1', 'root'], ['w2', 'root'], ['w3', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(false)
  })

  it('数据晚到之后又来新成员（父会话是选中会话）→ 展开（R1：成员变化，不依赖 createdAt）', () => {
    const store = createTreeExpansionStore()
    store.reconcile({ selectedSessionId: 'root', childrenByParent: new Map(), parentOf: new Map() })
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', ['w1']]]),
      parentOf: new Map([['w1', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(false)
    // 基线成员是 {w1}；w2 是新出现的成员 → 展开（与记录时间戳无关）。
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', ['w1', 'w2']]]),
      parentOf: new Map([['w1', 'root'], ['w2', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(true)
  })
})

describe('createTreeExpansionStore — 父会话变空与手动收起保持', () => {
  it('父会话的子会话全部消失再出现：消失时保留 manualCollapse，再出现不自动展开', () => {
    const store = createTreeExpansionStore()
    // root 原是展开的（例如 R1 自动展开或用户手动展开过），用户手动收起。
    store.cycle('root') // 展开
    expect(store.isExpanded('root')).toBe(true)
    store.cycle('root') // 收起
    expect(store.isExpanded('root')).toBe(false)
    // 子会话消失（数据源撤回：父会话从 map 里消失）。
    store.reconcile({ selectedSessionId: 'other', childrenByParent: new Map(), parentOf: new Map() })
    // 子会话重新出现（同一次会话）→ 记新基线，不展开，手动收起保持。
    store.reconcile({
      selectedSessionId: 'other',
      childrenByParent: kids([['root', ['w1']]]),
      parentOf: new Map([['w1', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(false)
  })

  it('数据源撤回再重推（父会话曾被手动收起）→ 手动收起保持，不展开', () => {
    const store = createTreeExpansionStore()
    store.cycle('root') // 展开
    store.cycle('root') // 收起
    store.reconcile({ selectedSessionId: 'other', childrenByParent: new Map(), parentOf: new Map() })
    store.reconcile({
      selectedSessionId: 'other',
      childrenByParent: kids([['root', ['w1', 'w2']]]),
      parentOf: new Map([['w1', 'root'], ['w2', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(false)
  })

  it('父会话以空数组出现再重推 → 同样记新基线，不自动展开', () => {
    const store = createTreeExpansionStore()
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', ['w1']]]),
      parentOf: new Map([['w1', 'root']]),
    })
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', []]]),
      parentOf: new Map([['w1', 'root']]),
    })
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', ['w1', 'w2']]]),
      parentOf: new Map([['w1', 'root'], ['w2', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(false)
  })
})

describe('createTreeExpansionStore — R1 选中会话自动展开', () => {
  it('选中会话派生出第 1 个子会话 → 先记基线不展开；再来一个新成员 → 展开并保持', () => {
    const store = createTreeExpansionStore()
    store.reconcile({ selectedSessionId: 'root', childrenByParent: new Map(), parentOf: new Map() })
    // 基线（空 → 有一个，记成员基线）。
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', ['w1']]]),
      parentOf: new Map([['w1', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(false)
    // 新成员出现 → 展开。
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', ['w1', 'w2']]]),
      parentOf: new Map([['w1', 'root'], ['w2', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(true)
  })

  it('选中会话此前手动收起，之后派生新子会话 → 自动展开并清手动标记（R1 原语义）', () => {
    const store = createTreeExpansionStore()
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', ['w1']]]),
      parentOf: new Map([['w1', 'root']]),
    })
    // 来一个新成员 → 自动展开（active）。
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', ['w1', 'w1b']]]),
      parentOf: new Map([['w1', 'root'], ['w1b', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(true)
    // 用户手动收起（active → all → collapsed，记 manualCollapse）。
    store.cycle('root') // active → all
    store.cycle('root') // all → collapsed
    expect(store.isExpanded('root')).toBe(false)
    expect(store.isManuallyCollapsed('root')).toBe(true)
    // 之后又来一个新成员 → 自动展开（active）并清掉手动标记。
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', ['w1', 'w1b', 'w2']]]),
      parentOf: new Map([['w1', 'root'], ['w1b', 'root'], ['w2', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(true)
    expect(store.isManuallyCollapsed('root')).toBe(false)
  })

  it('非选中父会话派生新子会话 → 不展开（R1 只作用于选中会话）', () => {
    const store = createTreeExpansionStore()
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['other', ['o1']]]),
      parentOf: new Map([['o1', 'other']]),
    })
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['other', ['o1', 'o2']]]),
      parentOf: new Map([['o1', 'other'], ['o2', 'other']]),
    })
    expect(store.isExpanded('other')).toBe(false)
  })
})

describe('createTreeExpansionStore — R2 选中变化打开祖先链', () => {
  it('首帧：选中的是一个第二层子会话，祖先是根 → 根展开、第一层父展开、选中行可见', () => {
    const store = createTreeExpansionStore()
    store.reconcile({
      selectedSessionId: 'w2',
      childrenByParent: new Map(),
      parentOf: new Map([['w1', 'root'], ['w2', 'w1']]),
    })
    expect(store.isExpanded('root')).toBe(true)
    expect(store.isExpanded('w1')).toBe(true)
  })

  it('手动收起祖先 G，之后选中 G 下面的子会话 → G 仍收起（R2 尊重手动标记）', () => {
    const store = createTreeExpansionStore()
    store.reconcile({
      selectedSessionId: 'w1',
      childrenByParent: new Map(),
      parentOf: new Map([['w1', 'root']]),
    })
    store.cycle('root') // 手动收起根
    // 选中 root 下的子会话 w1：root 是手动收起的，R2 不打开它。
    store.reconcile({
      selectedSessionId: 'w1',
      childrenByParent: new Map(),
      parentOf: new Map([['w1', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(false)
  })

  it('cycle 三态：collapsed → all → collapsed，手动标记随之清除/记录', () => {
    const store = createTreeExpansionStore()
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', ['w1']]]),
      parentOf: new Map([['w1', 'root']]),
    })
    // 初始：collapsed
    expect(store.modeOf('root')).toBe('collapsed')
    // cycle → all（清手动标记）
    store.cycle('root')
    expect(store.modeOf('root')).toBe('all')
    expect(store.isManuallyCollapsed('root')).toBe(false)
    // cycle → collapsed（记手动标记）
    store.cycle('root')
    expect(store.modeOf('root')).toBe('collapsed')
    expect(store.isManuallyCollapsed('root')).toBe(true)
    // 再 cycle → all（清手动标记）
    store.cycle('root')
    expect(store.modeOf('root')).toBe('all')
    expect(store.isManuallyCollapsed('root')).toBe(false)
  })

  it('active 下按展开按钮进 all（显示全部），再按回 collapsed', () => {
    const store = createTreeExpansionStore()
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', ['w1']]]),
      parentOf: new Map([['w1', 'root']]),
    })
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', ['w1', 'w2']]]),
      parentOf: new Map([['w1', 'root'], ['w2', 'root']]),
    })
    // R1 进入 active（自动展开，只显示活跃子会话）
    expect(store.modeOf('root')).toBe('active')
    // active 下按按钮 → all（显示全部，含不活跃的）
    store.cycle('root')
    expect(store.modeOf('root')).toBe('all')
    // all 下再按 → collapsed（记手动收起）
    store.cycle('root')
    expect(store.modeOf('root')).toBe('collapsed')
    expect(store.isManuallyCollapsed('root')).toBe(true)
  })

  it('R1 手动收起标记在三态循环后清除（all → collapsed → all）', () => {
    const store = createTreeExpansionStore()
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', ['w1']]]),
      parentOf: new Map([['w1', 'root']]),
    })
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', ['w1', 'w2']]]),
      parentOf: new Map([['w1', 'root'], ['w2', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(true)
    store.cycle('root') // active → all
    store.cycle('root') // all → collapsed（手动）
    expect(store.isManuallyCollapsed('root')).toBe(true)
    store.cycle('root') // collapsed → all（手动标记清掉）
    expect(store.isExpanded('root')).toBe(true)
    expect(store.isManuallyCollapsed('root')).toBe(false)
    // 再来新成员：R1 直接进 active，不再被手动标记挡住。
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: kids([['root', ['w1', 'w2', 'w3']]]),
      parentOf: new Map([['w1', 'root'], ['w2', 'root'], ['w3', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(true)
  })

  it('祖先链里有手动收起的祖先 → 整条链都不动（R2 设计口径）', () => {
    const store = createTreeExpansionStore()
    // 先选中 w1，让 root 展开；再手动收起 root。
    store.reconcile({
      selectedSessionId: 'w1',
      childrenByParent: new Map(),
      parentOf: new Map([['w1', 'root'], ['w2', 'w1']]),
    })
    expect(store.isExpanded('root')).toBe(true)
    store.cycle('root') // active → all
    store.cycle('root') // 手动收起 root
    // 此时 w1 处于收起（非手动）。选中 w2：祖先链 root(手动收起) + w1(收起)。
    // 有一个收起的祖先是手动收起的 → 什么都不动：w1 也不能被打开。
    store.reconcile({
      selectedSessionId: 'w2',
      childrenByParent: new Map(),
      parentOf: new Map([['w1', 'root'], ['w2', 'w1']]),
    })
    expect(store.isExpanded('root')).toBe(false)
    expect(store.isExpanded('w1')).toBe(false)
  })

  it('非手动收起的祖先 G 处于收起（如初始状态），选中 G 下面的子会话 → G 展开（R2）', () => {
    const store = createTreeExpansionStore()
    // 初始：root 是 w1 的父，w1 是选中会话，但 root 未被展开过。
    store.reconcile({
      selectedSessionId: 'w1',
      childrenByParent: new Map(),
      parentOf: new Map([['w1', 'root']]),
    })
    expect(store.isExpanded('root')).toBe(true)
  })

  it('R2 只在选中变化时执行：同一选中下祖先因数据撤回被清掉，不再被重新打开', () => {
    const store = createTreeExpansionStore()
    store.reconcile({
      selectedSessionId: 'w2',
      childrenByParent: kids([['w1', ['w2']]]),
      parentOf: new Map([['w1', 'root'], ['w2', 'w1']]),
    })
    expect(store.isExpanded('root')).toBe(true)
    expect(store.isExpanded('w1')).toBe(true)
    // w1 的子会话全部撤回：w1 的展开被清掉（非手动）。
    store.reconcile({
      selectedSessionId: 'w2',
      childrenByParent: new Map(),
      parentOf: new Map([['w1', 'root'], ['w2', 'w1']]),
    })
    expect(store.isExpanded('w1')).toBe(false)
    // 选中没有变化（仍是 w2）：R2 不重跑，w1 保持收起。
    store.reconcile({
      selectedSessionId: 'w2',
      childrenByParent: new Map(),
      parentOf: new Map([['w1', 'root'], ['w2', 'w1']]),
    })
    expect(store.isExpanded('w1')).toBe(false)
  })

  it('手动收起 S，点一下别的会话再点回 S → S 仍收起（R2/R3 不清手动标记）', () => {
    const store = createTreeExpansionStore()
    store.reconcile({
      selectedSessionId: 'root',
      childrenByParent: new Map(),
      parentOf: new Map([['w1', 'root']]),
    })
    store.cycle('root') // 展开
    store.cycle('root') // 收起（手动收起，记 manualCollapse）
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
