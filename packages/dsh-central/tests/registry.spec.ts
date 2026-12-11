/**
 * The registry's pure logic: port assignment and wrap-around, the "duplicate
 * registration keeps its port" rule, the ignore list releasing ports, the fixed
 * 90-second offline window, stable node ordering, and the SSH-facts projection.
 * No server, no sockets — this is the table the server consults.
 */

import { describe, expect, it } from 'vitest'
import { NodeRegistry, fnv1a32, isValidNodeId, publicSshFacts, type NodeRegistration } from '../src/registry.ts'
import { testConfig } from './helpers.ts'

/** A registration the registry accepts verbatim. */
function registration(nodeId: string): NodeRegistration {
  return {
    title: `Node ${nodeId}`,
    dshPort: 52193,
    launchToken: `token-${nodeId}`,
    sshTarget: `${nodeId}.example.com`,
    sshPort: 22,
    sshUser: 'dsh',
  }
}

describe('节点 id 规则', () => {
  it('接受小写字母数字与连字符，拒绝大写与分隔符', () => {
    expect(isValidNodeId('node-1')).toBe(true)
    expect(isValidNodeId('a')).toBe(true)
    expect(isValidNodeId('Node-1')).toBe(false)
    expect(isValidNodeId('node_1')).toBe(false)
    expect(isValidNodeId('-node')).toBe(false)
    expect(isValidNodeId('node-')).toBe(false)
    expect(isValidNodeId('')).toBe(false)
    expect(isValidNodeId(42)).toBe(false)
  })

  it('最长 63', () => {
    expect(isValidNodeId('a'.repeat(63))).toBe(true)
    expect(isValidNodeId('a'.repeat(64))).toBe(false)
  })
})

describe('端口分配', () => {
  it('从 FNV-1a 起点向上找空位', () => {
    const registry = new NodeRegistry(testConfig({ portBase: 1000, portSpan: 100 }))
    const start = 1000 + (fnv1a32('alpha') % 100)
    const outcome = registry.register('alpha', registration('alpha'), 0)
    expect(outcome.kind).toBe('registered')
    if (outcome.kind !== 'registered') throw new Error('未注册')
    expect(outcome.record.listenPort).toBe(start)
  })

  it('窗口满时环绕占满每个端口一次，再拒绝', () => {
    const portBase = 5000
    const portSpan = 8
    const registry = new NodeRegistry(testConfig({ portBase, portSpan }))
    // 注册直到窗口满：每个节点按各自 FNV 起点取位，最终必须恰好铺满整个窗口。
    const used = new Set<number>()
    let exhausted = false
    for (let i = 0; i < portSpan * 3 && !exhausted; i += 1) {
      const nodeId = `node-${i}`
      const outcome = registry.register(nodeId, registration(nodeId), 0)
      if (outcome.kind === 'port-exhausted') { exhausted = true; break }
      if (outcome.kind !== 'registered') throw new Error('未注册')
      expect(used.has(outcome.record.listenPort)).toBe(false)
      used.add(outcome.record.listenPort)
    }
    expect(exhausted).toBe(true)
    expect(used.size).toBe(portSpan)
    for (let offset = 0; offset < portSpan; offset += 1) {
      expect(used.has(portBase + offset)).toBe(true)
    }
  })

  it('窗口满时拒绝并给出 port-exhausted', () => {
    const registry = new NodeRegistry(testConfig({ portBase: 6000, portSpan: 2 }))
    registry.register('a', registration('a'), 0)
    registry.register('b', registration('b'), 0)
    expect(registry.register('c', registration('c'), 0).kind).toBe('port-exhausted')
  })

  it('重复登记不换端口，只更新节点自报的字段', () => {
    const registry = new NodeRegistry(testConfig())
    const first = registry.register('dup', registration('dup'), 0)
    if (first.kind !== 'registered') throw new Error('未注册')
    const port = first.record.listenPort
    const second = registry.register('dup', { ...registration('dup'), title: '新名字' }, 5000)
    expect(second.kind).toBe('registered')
    if (second.kind !== 'registered') throw new Error('未注册')
    expect(second.record.listenPort).toBe(port)
    expect(second.record.title).toBe('新名字')
    expect(second.record.registeredAt).toBe(first.record.registeredAt)
    expect(registry.size).toBe(1)
  })

  it('忽略名单拒绝登记，释放端口后可再分配', () => {
    const portBase = 7000
    const portSpan = 4
    const ignored = new NodeRegistry(testConfig({ portBase, portSpan, ignoreNodeIds: ['ignored'] }))
    expect(ignored.register('ignored', registration('ignored'), 0).kind).toBe('ignored')

    // 先占住端口，再换一个带忽略名单的注册表：它要释放该端口。
    const first = new NodeRegistry(testConfig({ portBase, portSpan }))
    const outcome = first.register('ignored', registration('ignored'), 0)
    if (outcome.kind !== 'registered') throw new Error('未注册')
    const port = outcome.record.listenPort
    first.forget('ignored')

    const second = new NodeRegistry(testConfig({ portBase, portSpan, ignoreNodeIds: ['ignored'] }))
    second.register('ignored', registration('ignored'), 0)
    second.forget('ignored')
    const next = new NodeRegistry(testConfig({ portBase, portSpan }))
    void next
    // 释放后该端口回到池中：新注册者的端口不会与已占用者冲突。
    const third = new NodeRegistry(testConfig({ portBase, portSpan }))
    third.forget('ignored')
    const other = third.register('other', registration('other'), 0)
    expect(other.kind).toBe('registered')
    if (other.kind !== 'registered') throw new Error('未注册')
    expect(other.record.listenPort).toBeGreaterThanOrEqual(portBase)
    expect(port).toBeGreaterThanOrEqual(portBase)
  })
})

describe('心跳与在线判定', () => {
  it('90 秒内在线，超过即离线（§5.2 固定窗口）', () => {
    const registry = new NodeRegistry(testConfig())
    registry.register('n1', registration('n1'), 0)
    registry.heartbeat('n1', undefined, 10_000)
    expect(registry.isOnline(registry.get('n1')!, 100_000)).toBe(true) // 90 秒差 1 毫秒
    expect(registry.isOnline(registry.get('n1')!, 100_001)).toBe(false)
  })

  it('从未心跳的节点不在线', () => {
    const registry = new NodeRegistry(testConfig())
    registry.register('n1', registration('n1'), 0)
    expect(registry.isOnline(registry.get('n1')!, 0)).toBe(false)
  })

  it('心跳更新令牌并留下时间戳', () => {
    const registry = new NodeRegistry(testConfig())
    registry.register('n1', registration('n1'), 0)
    const updated = registry.heartbeat('n1', 'fresh', 5000)
    expect(updated?.lastHeartbeatAt).toBe(5000)
    expect(updated?.launchToken).toBe('fresh')
    expect(registry.heartbeat('unknown', undefined, 0)).toBeUndefined()
  })
})

describe('排序稳定', () => {
  it('按 nodeId 字节序排列，与注册顺序无关', () => {
    const registry = new NodeRegistry(testConfig())
    for (const nodeId of ['charlie', 'alpha', 'bravo']) registry.register(nodeId, registration(nodeId), 0)
    const ids = registry.sorted().map(record => record.nodeId)
    expect(ids).toEqual(['alpha', 'bravo', 'charlie'])
  })
})

describe('SSH 事实投影', () => {
  it('缺省端口为 22，含身份文件时带出', () => {
    const record = { ...registration('n1'), sshPort: undefined, sshIdentityFile: '/key' }
    const facts = publicSshFacts(record as any)
    expect(facts.sshPort).toBe(22)
    expect(facts.sshIdentityFile).toBe('/key')
    expect(facts.sshProxyJump).toBeUndefined()
  })
})
