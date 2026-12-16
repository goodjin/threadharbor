/**
 * 嵌框握手允许的父源（src/sidebar-fork/embed.ts）：同主机任意端口
 * （端口模式各节点是同一 hostname 的不同 origin）与 loopback 本机壳，
 * 其余外站来源一律拒绝。
 */
import { describe, expect, it } from 'vitest'
import { allowedParent } from '../src/sidebar-fork/embed.ts'

describe('embed allowedParent', () => {
  const self = 'https://dsh.agentlab.fun:29915'

  it.each([
    'https://dsh.agentlab.fun:29915',
    'https://dsh.agentlab.fun',
    'https://dsh.agentlab.fun:29519',
    'http://dsh.agentlab.fun:29915',
  ])('同 hostname（自身 origin 或任意端口）：%s 允许', origin => {
    expect(allowedParent(origin, self)).toBe(true)
  })

  it.each([
    'http://127.0.0.1:60350',
    'http://localhost:3000',
    'http://[::1]:49247',
    'https://127.0.0.1:8443',
  ])('loopback 本机父源：%s 允许', origin => {
    expect(allowedParent(origin, self)).toBe(true)
  })

  it.each([
    'https://evil.example',
    'https://evil.example:29915',
    'https://dsh.agentlab.fun.evil.example:29915',
    'https://127.0.0.1.invalid',
    'null',
    'https://dsh.agentlab.fun:29915/path',
    'javascript:alert(1)',
    'file:///tmp/index.html',
    'not-a-url',
  ])('外站、非 origin 或非 http(s)：%s 拒绝', origin => {
    expect(allowedParent(origin, self)).toBe(false)
  })
})
