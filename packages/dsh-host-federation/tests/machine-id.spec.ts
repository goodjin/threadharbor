/**
 * Machine fingerprint utility: deterministic domain-separated SHA-256, cache,
 * and host-store override handling. Raw platform identifiers never leak.
 */

import { describe, expect, it } from 'vitest'
import {
  computeMachineId,
  hashMachineSource,
  machineSource,
  resetMachineIdCache,
} from '../src/machine-id.ts'

describe('machineId', () => {
  it('域分隔 sha256 稳定输出，且不含原始平台值', () => {
    const source = machineSource()
    expect(source.length).toBeGreaterThan(0)
    const id = computeMachineId()
    expect(id).toMatch(/^[0-9a-f]{64}$/)
    expect(id).toBe(hashMachineSource(source))
    expect(id).not.toContain(source)
    expect(hashMachineSource(source)).not.toBe(hashMachineSource(`other:${source}`))
  })

  it('进程内缓存与重置', () => {
    resetMachineIdCache()
    const first = computeMachineId()
    const second = computeMachineId()
    expect(second).toBe(first)
    resetMachineIdCache()
    expect(computeMachineId()).toBe(first)
  })

  it('host-store 覆盖值同样哈希，不同覆盖产生不同 id', () => {
    const base = computeMachineId()
    const override = computeMachineId('vm-clone-1')
    expect(override).toMatch(/^[0-9a-f]{64}$/)
    expect(override).toBe(hashMachineSource('override:vm-clone-1'))
    expect(override).not.toBe(base)
    expect(computeMachineId('  vm-clone-1  ')).toBe(override)
    expect(computeMachineId('')).toBe(base)
  })
})
