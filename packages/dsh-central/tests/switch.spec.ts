/**
 * §5.8 switch grants, marker cookies, and cookie-header helpers.
 *
 * No network: these are the pieces the server composes. The cases are the rules the
 * design fixes — a grant is bound to one node, works once, and dies after its
 * minute; a marker is an HMAC over the node id and expiry, path-limited, and never
 * accepted for a different node.
 */

import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  cookieHeaderFromSetCookie,
  MarkerSigner,
  mergeCookieHeader,
  parseCookieHeader,
  SwitchGrants,
} from '../src/switch.ts'

const NOW = 1_700_000_000_000

describe('SwitchGrants', () => {
  it('一次有效：同一凭据第二次核销失败', () => {
    const grants = new SwitchGrants(60)
    const issued = grants.issue('b', NOW)
    expect(grants.consume(issued.grant, 'b', NOW + 1000)).toBe(true)
    expect(grants.consume(issued.grant, 'b', NOW + 1000)).toBe(false)
    expect(grants.size).toBe(0)
  })

  it('绑死目标节点：拿去核销别的节点失败，而且凭据也作废', () => {
    const grants = new SwitchGrants(60)
    const issued = grants.issue('b', NOW)
    expect(grants.consume(issued.grant, 'c', NOW + 1000)).toBe(false)
    expect(grants.consume(issued.grant, 'b', NOW + 1000)).toBe(false)
  })

  it('60 秒后过期，过期的不会再被签出', () => {
    const grants = new SwitchGrants(60)
    const issued = grants.issue('b', NOW)
    expect(grants.consume(issued.grant, 'b', NOW + 60_000)).toBe(false)
    const fresh = grants.issue('b', NOW + 60_000)
    expect(fresh.expiresAt).toBe(NOW + 120_000)
  })

  it('未知凭据直接失败', () => {
    const grants = new SwitchGrants(60)
    expect(grants.consume('nope', 'b', NOW)).toBe(false)
  })
})

describe('MarkerSigner', () => {
  const signer = new MarkerSigner(604800)

  it('本进程签出的标记能通过校验', () => {
    const value = signer.sign('mini', NOW)
    expect(signer.verify(value, 'mini', NOW + 1000)).toBe(true)
  })

  it('过期、换节点、篡改、空值都不通过', () => {
    const value = signer.sign('mini', NOW)
    expect(signer.verify(value, 'mini', NOW + 604_800_000)).toBe(false)
    expect(signer.verify(value, 'other', NOW)).toBe(false)
    expect(signer.verify(`${value}x`, 'mini', NOW)).toBe(false)
    expect(signer.verify('', 'mini', NOW)).toBe(false)
    expect(signer.verify(undefined, 'mini', NOW)).toBe(false)
  })

  it('两个实例（模拟进程重启）互不认对方标记', () => {
    const other = new MarkerSigner(604800)
    expect(signer.verify(other.sign('mini', NOW), 'mini', NOW)).toBe(false)
    expect(other.verify(signer.sign('mini', NOW), 'mini', NOW)).toBe(false)
  })

  it('旧的 sharedToken 当 HMAC key 伪造的标记被拒绝', () => {
    const body = Buffer.from(JSON.stringify({ nodeId: 'mini', expiresAt: NOW + 60_000 }), 'utf8').toString('base64url')
    const sig = createHmac('sha256', 'shared-token').update(body).digest('base64url')
    expect(signer.verify(`v1.${body}.${sig}`, 'mini', NOW)).toBe(false)
  })

  it('cookie 行路径限定到 /h/<id>/，HttpOnly、Strict、Secure、7 天；embed 时 SameSite=None', () => {
    const line = signer.cookie('mini', 'v1.x.y')
    expect(line).toBe('th_slot=v1.x.y; Path=/h/mini/; Max-Age=604800; HttpOnly; SameSite=Strict; Secure')
    expect(signer.cookie('mini', 'v1.x.y', true))
      .toBe('th_slot=v1.x.y; Path=/h/mini/; Max-Age=604800; HttpOnly; SameSite=None; Secure')
    expect(signer.cookie('mini', 'v1.x.y', false))
      .toBe('th_slot=v1.x.y; Path=/h/mini/; Max-Age=604800; HttpOnly; SameSite=Strict; Secure')
  })
})

describe('Cookie 头工具', () => {
  it('解析 Cookie 头，忽略没有等号的段', () => {
    const cookies = parseCookieHeader('a=1; b=2=3; junk; c=')
    expect(cookies.get('a')).toBe('1')
    expect(cookies.get('b')).toBe('2=3')
    expect(cookies.get('c')).toBe('')
    expect(cookies.has('junk')).toBe(false)
    expect(parseCookieHeader(undefined).size).toBe(0)
  })

  it('从 Set-Cookie 行取 name=value，丢掉属性', () => {
    expect(cookieHeaderFromSetCookie([
      'session=abc; Path=/; HttpOnly; SameSite=Lax',
      'other=x=y; Secure',
      'broken',
    ])).toBe('session=abc; other=x=y')
  })

  it('新 cookie 覆盖浏览器同名的，保留其余', () => {
    expect(mergeCookieHeader('a=1; session=old; b=2', 'session=new; c=3')).toBe('a=1; session=new; b=2; c=3')
    expect(mergeCookieHeader(undefined, 'a=1')).toBe('a=1')
    expect(mergeCookieHeader('a=1', '')).toBe('a=1')
  })
})
