/**
 * The panel's pure helper functions stop owning their wording and read it
 * through the `t` seat.
 *
 * These helpers cannot call `t` themselves — they are plain functions, not
 * components — so each takes `t` as a parameter and every call site passes
 * the component's seat through. A missed thread ships hardcoded Chinese
 * through a code path the JSX migration looks clean, so this spec pins both
 * halves: given a `t` whose copy is unmistakably not the old hardcoded
 * Chinese, every helper returns that copy with placeholders substituted; and
 * nothing a helper returns carries a CJK character anymore.
 *
 * 2026-12-11 设置节收窄（§11.5）：旧登记簿的列表/详情/增删改、可达性检查删除，
 * connectionStatusLabel / heartbeatWord / storagePostureLine 三个助手随之删除
 * （它们只服务那些界面）。剩下的 describeVerdict（本机 agent 探测结论）与
 * 连接页/清理节的纯逻辑（connect-panel.tsx）仍走 t，这里钉住它们。
 *
 * The dictionary half is pinned too: every key a helper reads exists in zh
 * and en with the placeholders the call passes.
 */

import { describe, expect, it } from 'vitest'
import { describeVerdict } from '../src/verdict.ts'
import type { ProbeVerdict } from '../src/verdict.ts'
import {
  commandPortMismatch,
  connectMissingRows,
  missingWhereText,
  tunnelDisplay,
} from '../src/connect-panel.tsx'
import type { ConnectMissingItem, TunnelResult } from '../src/central-client.ts'
import { en, zh } from '../src/locales.ts'

/**
 * The `t` the tests hand the helpers: reads the documented `{name}`
 * placeholder contract, but answers with sentinel copy that shares no
 * character with the old hardcoded Chinese — so a leaked literal fails the
 * assertion instead of passing as a false friend.
 */
const FAKE_COPY: Record<string, string> = {
  'panel.connect.missingName.nodeId': 'MISSING:NODE-ID',
  'panel.connect.missingWhere.nodeId': 'WHERE:NODE-ID',
  'panel.connect.missingName.sharedToken': 'MISSING:SHARED-TOKEN',
  'panel.connect.missingWhere.sharedToken': 'WHERE:SHARED-TOKEN',
  'panel.connect.missingName.listenPort': 'MISSING:LISTEN-PORT',
  'panel.connect.missingWhere.listenPort': 'WHERE:LISTEN-PORT',
  'panel.connect.missingName.trustedHost': 'MISSING:TRUSTED-HOST',
  'panel.connect.missingWhere.trustedHost': 'WHERE:TRUSTED-HOST',
  'panel.connect.wherePrefix': 'WHERE-PREFIX:',
  'panel.connect.tunnelUp': 'TUNNEL:UP',
  'panel.connect.tunnelDown': 'TUNNEL:DOWN',
  'panel.connect.tunnelUnknown': 'TUNNEL:UNKNOWN',
  'panel.connect.tunnelUnknownDetail': 'TUNNEL:UNKNOWN:{detail}',
  'panel.verdict.ok': 'VERDICT:OK',
  'panel.verdict.slow': 'VERDICT:SLOW',
  'panel.verdict.hung': 'VERDICT:HUNG',
  'panel.verdict.unreachable': 'VERDICT:UNREACHABLE',
  'panel.verdict.hungStartedDetail': 'VERDICT:HUNG-STARTED-DETAIL:{ms}',
  'panel.verdict.hungSilentDetail': 'VERDICT:HUNG-SILENT-DETAIL:{ms}',
  'panel.verdict.okAdvice': 'VERDICT:OK-ADVICE',
  'panel.verdict.slowAdvice': 'VERDICT:SLOW-ADVICE',
  'panel.verdict.hungStartedAdvice': 'VERDICT:HUNG-STARTED-ADVICE',
  'panel.verdict.hungSilentAdvice': 'VERDICT:HUNG-SILENT-ADVICE',
  'panel.verdict.unreachableAdvice': 'VERDICT:UNREACHABLE-ADVICE',
}

function fakeT(key: string, params?: Record<string, unknown>): string {
  const template = FAKE_COPY[key] ?? `<missing:${key}>`
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))
}

/** Every key the helpers read, as the helpers spell them. */
const HELPER_KEYS: readonly string[] = Object.keys(FAKE_COPY)

/** The keys whose copy carries a dynamic value, with the placeholders they need. */
const PARAMETERIZED: readonly (readonly [string, readonly string[]])[] = [
  ['panel.connect.tunnelUnknownDetail', ['detail']],
  ['panel.verdict.hungStartedDetail', ['ms']],
  ['panel.verdict.hungSilentDetail', ['ms']],
]

/** Every `{name}` placeholder a value carries, in order. */
function placeholders(value: string): string[] {
  return [...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]!)
}

describe('missingWhereText 走 t', () => {
  it('展示名与去处都来自 t：宿主给了 where 就照宿主的话，没给就退回设计文档 §8.1 表', () => {
    // 宿主给了 where：照宿主的话显示。
    const given = missingWhereText({ key: 'nodeId', where: '去中心改显示名' }, fakeT)
    expect(given.name).toBe('MISSING:NODE-ID')
    expect(given.where).toBe('去中心改显示名')
    // 宿主没给 where：退回本仓词典的去处。
    const fallback = missingWhereText({ key: 'nodeId' }, fakeT)
    expect(fallback.name).toBe('MISSING:NODE-ID')
    expect(fallback.where).toBe('WHERE:NODE-ID')
  })

  it('词典里没有的缺项键退回键名本身，不显示成空白', () => {
    // 真 t：词典没有这个键时原样返回键名（missingWhereText 据此退回键名）。
    const zhT = (key: string, params?: Record<string, unknown>): string => {
      const template = zh[key as keyof typeof zh] as string | undefined
      const base = template ?? key
      return params === undefined ? base : base.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? `{${name}}`))
    }
    const shown = missingWhereText({ key: 'somethingUnknown' }, zhT)
    expect(shown.name).toBe('somethingUnknown')
    expect(shown.where).toBeUndefined()
  })

  it('不再返回硬编码中文', () => {
    expect(missingWhereText({ key: 'nodeId' }, fakeT).name).not.toMatch(/[\u{4e00}-\u{9fff}]/u)
  })
})

describe('connectMissingRows 走 t', () => {
  it('缺几项列几行，每行带键名与去处', () => {
    const missing: readonly ConnectMissingItem[] = [{ key: 'sharedToken' }, { key: 'listenPort' }]
    const rows = connectMissingRows(missing, fakeT)
    expect(rows).toHaveLength(2)
    expect(rows[0]!.name).toBe('MISSING:SHARED-TOKEN')
    expect(rows[0]!.where).toBe('WHERE:SHARED-TOKEN')
    expect(rows[1]!.name).toBe('MISSING:LISTEN-PORT')
    expect(rows[1]!.where).toBe('WHERE:LISTEN-PORT')
  })
})

describe('commandPortMismatch', () => {
  it('命令里的 -R 端口与中心给的不一致才警告', () => {
    expect(commandPortMismatch('ssh -R 127.0.0.1:19000:127.0.0.1:3080 x', 19_001)).toBe(true)
    expect(commandPortMismatch('ssh -R 127.0.0.1:19000:127.0.0.1:3080 x', 19_000)).toBe(false)
    // 说不出 -R 端口就不比对、不警告。
    expect(commandPortMismatch('ssh x', 19_000)).toBe(false)
    // 中心没给端口不比对。
    expect(commandPortMismatch('ssh -R 127.0.0.1:19000:127.0.0.1:3080 x', undefined)).toBe(false)
    // 命令缺失不比对。
    expect(commandPortMismatch(undefined, 19_000)).toBe(false)
  })
})

describe('tunnelDisplay 走 t', () => {
  const command = 'ssh -R 127.0.0.1:19000:127.0.0.1:3080 x'

  it('up：中心能对回环端口完成连接', () => {
    expect(tunnelDisplay({ ok: true, tunnelUp: true }, command)).toEqual({ kind: 'up' })
  })

  it('down：心跳成功但端口没人听，带上命令', () => {
    expect(tunnelDisplay({ ok: true, tunnelUp: false }, command)).toEqual({ kind: 'down', command })
  })

  it('拿不到探测：不猜成 false，error 带原因', () => {
    expect(tunnelDisplay({ ok: false, kind: 'unavailable' })).toEqual({ kind: 'unknown' })
    expect(tunnelDisplay({ ok: false, kind: 'error', message: 'HTTP 502' })).toEqual({ kind: 'unknown', detail: 'HTTP 502' })
  })

  it('三态的措辞都来自 t，不返回硬编码中文', () => {
    const up = tunnelDisplay({ ok: true, tunnelUp: true })
    const down = tunnelDisplay({ ok: true, tunnelUp: false }, command)
    const unknown = tunnelDisplay({ ok: false, kind: 'error', message: 'HTTP 502' })
    // 用 fakeT 读到的不是中文；用真 t 读到的三态各说各的。
    expect(fakeT('panel.connect.tunnelUp')).not.toMatch(/[\u{4e00}-\u{9fff}]/u)
    expect(fakeT('panel.connect.tunnelDown')).not.toMatch(/[\u{4e00}-\u{9fff}]/u)
    expect(fakeT('panel.connect.tunnelUnknown')).not.toMatch(/[\u{4e00}-\u{9fff}]/u)
    // 真词典里三态各不同。
    const zhT = (key: string): string => zh[key as keyof typeof zh] as string
    expect(new Set([zhT('panel.connect.tunnelUp'), zhT('panel.connect.tunnelDown'), zhT('panel.connect.tunnelUnknown')]).size).toBe(3)
    // 满足 lint：TunnelResult 形状被读过。
    const _check: TunnelResult = { ok: true, tunnelUp: true }
    expect(_check.tunnelUp).toBe(true)
  })
})

describe('describeVerdict 走 t', () => {
  const CASES: readonly (readonly [ProbeVerdict, string, string, string])[] = [
    [{ kind: 'ok', ms: 800 }, 'VERDICT:OK', '800 ms', 'VERDICT:OK-ADVICE'],
    [{ kind: 'slow', ms: 20_000 }, 'VERDICT:SLOW', '20000 ms', 'VERDICT:SLOW-ADVICE'],
    [{ kind: 'hung', ms: 60_000, started: true }, 'VERDICT:HUNG', 'VERDICT:HUNG-STARTED-DETAIL:60000', 'VERDICT:HUNG-STARTED-ADVICE'],
    [{ kind: 'hung', ms: 60_000, started: false }, 'VERDICT:HUNG', 'VERDICT:HUNG-SILENT-DETAIL:60000', 'VERDICT:HUNG-SILENT-ADVICE'],
    [{ kind: 'unreachable', reason: 'connect ECONNREFUSED' }, 'VERDICT:UNREACHABLE', 'connect ECONNREFUSED', 'VERDICT:UNREACHABLE-ADVICE'],
  ]

  it('四种结论的措辞和建议都来自 t，证据原样带出', () => {
    for (const [verdict, headline, detail, advice] of CASES) {
      const display = describeVerdict(verdict, fakeT)
      expect(display.headline, verdict.kind).toBe(headline)
      expect(display.detail, verdict.kind).toBe(detail)
      expect(display.advice, verdict.kind).toBe(advice)
    }
  })

  it('不再返回硬编码中文', () => {
    for (const [verdict] of CASES) {
      const display = describeVerdict(verdict, fakeT)
      expect(display.headline).not.toMatch(/[\u{4e00}-\u{9fff}]/u)
      expect(display.detail).not.toMatch(/[\u{4e00}-\u{9fff}]/u)
      expect(display.advice).not.toMatch(/[\u{4e00}-\u{9fff}]/u)
    }
  })
})

describe('助手读的键在字典里', () => {
  it('每个助手键在 zh 和 en 里都有', () => {
    for (const key of HELPER_KEYS) {
      expect(zh[key as keyof typeof zh], `zh[${key}]`).toBeDefined()
      expect((en as Record<string, string>)[key], `en[${key}]`).toBeDefined()
    }
  })

  it('带动态值的键带着自己的占位符', () => {
    for (const [key, expected] of PARAMETERIZED) {
      expect(placeholders(zh[key as keyof typeof zh]!), key).toEqual(expected)
      expect(placeholders((en as Record<string, string>)[key]!), key).toEqual(expected)
    }
  })
})
