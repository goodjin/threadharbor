/**
 * Full cookie prefix translation for the port gateway: request filtering and
 * Set-Cookie conversion (attributes, deletion cookies, unsafe names).
 */

import { describe, expect, it } from 'vitest'
import {
  convertSetCookie,
  convertSetCookies,
  convertSetCookieHeader,
  prefixCookieName,
  upstreamRequestCookie,
} from '../src/gateway-cookie.ts'

describe('gateway-cookie：请求侧', () => {
  it('只保留当前节点前缀并去掉前缀，其他节点/旧 cookie/普通 cookie 全丢', () => {
    const header = [
      'thn.mini.dsh-auth-aaa=abc',
      'thn.mini.biz=keep%20me',
      'thn.other.dsh-auth-bbb=other',
      'dsh-auth-aaa--mini=old',
      'th_slot=marker',
      'plain=1',
    ].join('; ')
    expect(upstreamRequestCookie(header, 'mini')).toBe('dsh-auth-aaa=abc; biz=keep%20me')
  })

  it('前缀关系节点 a / a-b 互相隔离，旧 thn- 前缀被忽略', () => {
    const header = [
      'thn.a-b.secret=from-b',
      'thn.a.b-x=from-a',
      'thn-a-b-secret=old-b',
      'thn-a-b-x=old-a',
      'thn.ab.other=nope',
    ].join('; ')
    expect(upstreamRequestCookie(header, 'a')).toBe('b-x=from-a')
    expect(upstreamRequestCookie(header, 'a-b')).toBe('secret=from-b')
    expect(upstreamRequestCookie('thn-a-b-secret=old-b', 'a')).toBeUndefined()
    expect(upstreamRequestCookie('thn-a-b-secret=old-b', 'a-b')).toBeUndefined()
  })

  it('a 设置名为 b-x 的 cookie 与 a-b 的 x 前缀后互不碰撞', () => {
    const fromA = convertSetCookie('b-x=from-a; Path=/', 'a', { embed: false })!
    const fromB = convertSetCookie('x=from-b; Path=/', 'a-b', { embed: false })!
    const nameA = fromA.split('=', 1)[0]!
    const nameB = fromB.split('=', 1)[0]!
    expect(nameA).toBe('thn.a.b-x')
    expect(nameB).toBe('thn.a-b.x')
    expect(nameA).not.toBe(nameB)
    const jar = `${nameA}=from-a; ${nameB}=from-b`
    expect(upstreamRequestCookie(jar, 'a')).toBe('b-x=from-a')
    expect(upstreamRequestCookie(jar, 'a-b')).toBe('x=from-b')
  })

  it('没有本节点前缀或头部为空时返回 undefined', () => {
    expect(upstreamRequestCookie(undefined, 'mini')).toBeUndefined()
    expect(upstreamRequestCookie('  ', 'mini')).toBeUndefined()
    expect(upstreamRequestCookie('thn.other.a=1; plain=2', 'mini')).toBeUndefined()
    expect(upstreamRequestCookie('thn.mini.=1; thn.mini.bad=2', 'mini')).toBe('bad=2')
  })
})

describe('gateway-cookie：Set-Cookie 前缀与属性', () => {
  it('名字加 thn.<node>. 前缀；删 Domain/Partitioned，补 Secure/Path，保留 HttpOnly/Expires/Max-Age 与 Strict', () => {
    const line = 'dsh-auth-aaa=xyz; Domain=.example.com; Path=/app; Max-Age=2592000; Expires=Wed, 21 Oct 2026 07:28:00 GMT; HttpOnly; SameSite=Strict; Partitioned'
    expect(convertSetCookie(line, 'bridge1', { embed: false })).toBe(
      'thn.bridge1.dsh-auth-aaa=xyz; Path=/app; SameSite=Strict; Max-Age=2592000; Expires=Wed, 21 Oct 2026 07:28:00 GMT; HttpOnly; Secure',
    )
  })

  it('缺 Path 时补 Path=/；embed 请求强制 SameSite=None', () => {
    const line = 'dsh-auth-aaa=xyz; SameSite=Strict; HttpOnly'
    expect(convertSetCookie(line, 'mini', { embed: true })).toBe(
      'thn.mini.dsh-auth-aaa=xyz; Path=/; SameSite=None; HttpOnly; Secure',
    )
  })

  it('删除型 cookie（空值/Max-Age=0）同样加前缀并可删除本节点旧值', () => {
    const line = 'dsh-auth-old=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict'
    expect(convertSetCookie(line, 'mini', { embed: false })).toBe(
      'thn.mini.dsh-auth-old=; Path=/; SameSite=Strict; Max-Age=0; HttpOnly; Secure',
    )
  })

  it('恶意名字、__Host-/__Secure- 名字丢弃；其余合法名保留', () => {
    expect(convertSetCookie('bad name=x; Path=/', 'mini', { embed: false })).toBeUndefined()
    expect(convertSetCookie('=x; Path=/', 'mini', { embed: false })).toBeUndefined()
    expect(convertSetCookie('__Host-auth=x; Path=/; Secure', 'mini', { embed: false })).toBeUndefined()
    expect(convertSetCookie('__Secure-auth=x; Path=/; Secure', 'mini', { embed: false })).toBeUndefined()
    const result = convertSetCookies([
      'ok=1; Path=/',
      '__Host-bad=2; Path=/',
      'bad name=3; Path=/',
    ], 'mini', { embed: false })
    expect(result.kept).toEqual(['thn.mini.ok=1; Path=/; Secure'])
    expect(result.dropped).toBe(2)
    expect(convertSetCookieHeader(['a=1', 'b=2'], 'mini', { embed: false })).toEqual([
      'thn.mini.a=1; Path=/; Secure',
      'thn.mini.b=2; Path=/; Secure',
    ])
  })

  it('prefixCookieName 校验节点 id 与名字字符集', () => {
    expect(prefixCookieName('sid', 'mini')).toEqual({ ok: true, name: 'thn.mini.sid' })
    expect(prefixCookieName('bad name', 'mini')).toEqual({ ok: false })
    expect(() => prefixCookieName('sid', 'BAD')).toThrow()
  })
})
