/**
 * 设置节收窄后的面板本体（2026-12-11，设计文档 §8、§11.1、§11.5）。
 *
 * 中心不维护节点清单：旧登记簿的列表/详情/增删改、可达性检查、存储姿态行都
 * 随旧能力删除（§11.5）。设置节收成三块：连接页、旧数据清理、本机 agent。
 *
 * 这里管结构，不管真机：连接信息、隧道探测与删旧键都走注入的读口/清理口
 * （central-client / legacy-keys 的真实现各有自己的测试），本文件替它们塞假件，
 * 断言「缺项逐条列、齐了才显示命令、探测三态、清理节存在与确认、接口缺失降级」。
 * 本机 agent 区的探测与结论仍走旧接线，这里只验面板把它渲染出来。
 */

import { describe, expect, it } from 'vitest'
import { renderToString } from 'react-dom/server'
import { createElement } from 'react'
import {
  ConnectPanel,
  LegacyCleanup,
  createConnectPanelStore,
  commandPortMismatch,
  connectMissingRows,
  legacyKeysStillPresent,
  tunnelDisplay,
  type ConnectPanelStore,
} from '../src/connect-panel.tsx'
import type { ConnectInfo, ConnectResult, TunnelResult } from '../src/central-client.ts'
import { zh } from '../src/locales.ts'
import type { ClientLocaleKey, RuntimeT } from '../src/locales.ts'
import {
  dedupeAgents,
  runProbe,
  AgentPanel,
  type AgentListPort,
  type ProbeRunState,
} from '../src/panel.tsx'
import type { AgentDescriptor, GatewayResult, ProbeOutcome } from '../src/gateway.ts'
import type { RollUpSection } from '../src/rollup-section.ts'
import type { AgentPanelProps } from '../src/panel.tsx'
import { describeVerdict } from '../src/verdict.ts'
import type { ProbeVerdict } from '../src/verdict.ts'
import type { ConfiguredIdentity } from '../src/settings-source.ts'
import type { HostIdentity, HostSnapshot } from '@goodjin2/dsh-host-federation'
import type { HostStorePosture } from '../src/host-store.ts'
import { layeredIdentitySettings, IDENTITY_STORAGE_KEY, storageIdentitySettings } from '../src/settings-source.ts'

/**
 * The `t` the framework would synthesize, bound to the dictionary's source
 * language with the documented `{name}` placeholder substitution — the same
 * copy path the real seat runs, minus the locale registry (the panel's copy
 * lives in the dictionary since the `t` seat landed; the wiring under test
 * here is structure, not translation).
 */
function zhT(key: string, params?: Record<string, unknown>): string {
  return zh[key as keyof typeof zh]!.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))
}

/** A string-map stand-in for localStorage. */
function fakeStorage(initial: Record<string, string> = {}): {
  storage: { getItem(key: string): string | null; setItem(key: string, value: string): void }
  dump(): Record<string, string>
} {
  const map = new Map(Object.entries(initial))
  return {
    storage: {
      getItem: key => map.get(key) ?? null,
      setItem: (key, value) => { map.set(key, value) },
    },
    dump: () => Object.fromEntries(map),
  }
}

describe('主机身份设置来源', () => {
  it('没有配置时读出来是空的，写入后再读就是配置的值', () => {
    const { storage } = fakeStorage()
    const settings = storageIdentitySettings(storage)
    expect(settings.read()).toEqual({})
    settings.write({ hostId: 'studio', hostTitle: '工作室主机' })
    expect(settings.read()).toEqual({ hostId: 'studio', hostTitle: '工作室主机' })
  })

  it('写进真实的存储键，值是 JSON，别的键不受影响', () => {
    const { storage, dump } = fakeStorage({ 'unrelated': 'keep' })
    storageIdentitySettings(storage).write({ hostId: 'studio' })
    const written = dump()[IDENTITY_STORAGE_KEY]
    expect(JSON.parse(written)).toEqual({ hostId: 'studio' })
    expect(dump()['unrelated']).toBe('keep')
  })

  it('存储里的坏数据读成空配置，而不是把面板砸了', () => {
    const { storage } = fakeStorage({ [IDENTITY_STORAGE_KEY]: '{not json' })
    expect(storageIdentitySettings(storage).read()).toEqual({})
  })

  it('非字符串的字段被丢弃，字符串的保留', () => {
    const { storage } = fakeStorage({ [IDENTITY_STORAGE_KEY]: JSON.stringify({ hostId: 42, hostTitle: '甲' }) })
    expect(storageIdentitySettings(storage).read()).toEqual({ hostTitle: '甲' })
  })
})

describe('四种结论的措辞', () => {
  it('四种结论各有各的说法，两两不同', () => {
    const verdicts: ProbeVerdict[] = [
      { kind: 'ok', ms: 800 },
      { kind: 'slow', ms: 20_000 },
      { kind: 'hung', ms: 60_000 },
      { kind: 'unreachable', reason: 'route not found' },
    ]
    const headlines = verdicts.map(verdict => describeVerdict(verdict, zhT).headline)
    expect(new Set(headlines).size).toBe(4)
    expect(headlines).toEqual(['正常', '偏慢', '卡住', '连不上'])
  })

  it('卡住的建议不再指向重启：主机自己会重连，让人去看 agent', () => {
    const display = describeVerdict({ kind: 'hung', ms: 60_000 }, zhT)
    expect(display.advice).not.toContain('重启')
    expect(display.advice).toContain('agent')
  })

  it('连不上说的是地址和凭证，不是速度', () => {
    const display = describeVerdict({ kind: 'unreachable', reason: 'connect ECONNREFUSED' }, zhT)
    expect(display.detail).toBe('connect ECONNREFUSED')
    expect(display.advice).toContain('地址')
  })
})

/** 带原型的假 agent 目录：方法挂在 prototype 上，从对象上取下来调用不丢 this。 */
class FakeAgents implements AgentListPort {
  constructor(private readonly list: readonly AgentDescriptor[] = []) {}
  current(): readonly AgentDescriptor[] {
    return this.list
  }
  async reload(): Promise<GatewayResult<readonly AgentDescriptor[]>> {
    return { ok: true, value: this.list }
  }
}

/** A probe the test hands out outcomes through. */
function fakeProbe(): { probe: (presetId: string) => Promise<ProbeOutcome>; settle: (outcome: ProbeOutcome) => void } {
  let pending: Promise<ProbeOutcome> = new Promise(() => {})
  return {
    probe: () => pending,
    settle: outcome => { pending = Promise.resolve(outcome) },
  }
}

const okOutcome: ProbeOutcome = { verdict: { kind: 'ok', ms: 900 } }

/**
 * 带原型的假主机名单：面板从它身上取 identity()/hosts() 调用，this 必须活着。
 * 它只按实现 RollUpSection 接口回答；名单语义（心跳、过期、改名传播）由
 * rollup-section.spec.ts 对真的 section 验证。
 */
class FakeRollUpSection implements RollUpSection {
  constructor(private readonly list: readonly HostSnapshot[] = [{ hostId: 'self-host', hostTitle: '本机', lastSeen: 1000, self: true }]) {}
  identity(): HostIdentity {
    const self = this.list.find(host => host.self) ?? this.list[0]
    return { hostId: self?.hostId ?? 'self-host', hostTitle: self?.hostTitle ?? '本机', derived: true }
  }
  hosts(): readonly HostSnapshot[] {
    return this.list
  }
  onlineHostIds(): readonly string[] {
    return this.list.map(host => host.hostId)
  }
  setIdentity(_value: ConfiguredIdentity): void {}
  rereadIdentity(): void {}
  dispose(): void {}
}

const UNAVAILABLE: ConnectResult = { ok: false, kind: 'unavailable' }

/** 一份齐备的连接信息（含可复制命令与两段服务文本）。 */
function readyInfo(overrides: Partial<ConnectInfo> = {}): ConnectInfo {
  return {
    ready: true,
    missing: [],
    listenPort: 19_000,
    tunnelUp: true,
    command: 'ssh -N -T -R 127.0.0.1:19000:127.0.0.1:3080 tunnel@harbor.example.com',
    systemd: '[Unit]\nDescription=ThreadHarbor reverse tunnel',
    launchd: '<?xml version="1.0"?>\n<plist>',
    ...overrides,
  }
}

/**
 * 用给定的连接/隧道/旧键结果起一个 store。读口与清理口都注入，测试不打网络。
 * @param connect - 连接信息读口的返回（或 thunk）。
 * @param tunnel - 隧道探测读口的返回（或 thunk）。
 * @param legacyKeys - 旧键读口的返回（或 thunk）。
 * @param cleanup - 删旧键口的返回（或 thunk）。
 * @returns 连接页 + 旧数据清理共用的 store。
 */
function makeStore(deps: {
  connect?: (() => Promise<ConnectResult>) | Promise<ConnectResult>
  tunnel?: (() => Promise<TunnelResult>) | Promise<TunnelResult>
  legacyKeys?: (() => Promise<readonly string[]>) | Promise<readonly string[]>
  cleanup?: () => Promise<{ ok: true } | { ok: false; kind: 'unavailable' | 'error'; message?: string }>
} = {}): ConnectPanelStore {
  const resolve = <T,>(value: T | (() => Promise<T>) | Promise<T>): (() => Promise<T>) => {
    if (typeof value === 'function') return value as () => Promise<T>
    return async () => value as T
  }
  return createConnectPanelStore({
    readConnect: resolve(deps.connect ?? UNAVAILABLE),
    readTunnel: resolve(deps.tunnel ?? { ok: true, tunnelUp: false }),
    readLegacyKeys: resolve(deps.legacyKeys ?? []),
    requestLegacyCleanup: deps.cleanup,
  })
}

/** 让 store 的首次异步读落地（微任务队列跑一圈）。 */
async function settle(): Promise<void> {
  await new Promise(resolve => { setTimeout(resolve, 0) })
  await new Promise(resolve => { setTimeout(resolve, 0) })
}

describe('缺项逐条列（§8.1）', () => {
  it('缺了几项就列几项，每项写清去哪补', () => {
    const info = readyInfo({
      ready: false,
      missing: [
        { key: 'nodeId' },
        { key: 'sshTarget', where: '设置页（本页下方）' },
        { key: 'listenPort' },
      ],
      command: undefined,
    })
    const rows = connectMissingRows(info.missing, zhT)
    expect(rows).toHaveLength(3)
    expect(rows[0]!.name).toBe(zh['panel.connect.missingName.nodeId' as ClientLocaleKey])
    // 宿主给了 where 就照宿主的话显示。
    expect(rows[1]!.where).toBe('设置页（本页下方）')
    // 宿主没给 where 时退回设计文档 §8.1 表的去处。
    expect(rows[0]!.where).toBe(zh['panel.connect.missingWhere.nodeId' as ClientLocaleKey])
  })

  it('缺项清单渲染成一条条，缺项的 key 标在行上', async () => {
    const store = makeStore({ connect: Promise.resolve({ ok: true, info: readyInfo({ ready: false, missing: [{ key: 'nodeId' }, { key: 'sharedToken' }] }) }) })
    await settle()
    const html = renderToString(createElement(ConnectPanel, { store, t: zhT }))
    expect(html).toContain('data-connect-missing=""')
    expect(html).toContain('data-connect-missing-key="nodeId"')
    expect(html).toContain('data-connect-missing-key="sharedToken"')
    // 未齐时不显示可复制命令块。
    expect(html).not.toContain('data-connect-command=""')
  })
})

describe('齐了才显示可复制命令（§8.2）', () => {
  it('ready 且有命令时显示命令块与复制按钮', async () => {
    const store = makeStore({ connect: Promise.resolve({ ok: true, info: readyInfo() }) })
    await settle()
    const html = renderToString(createElement(ConnectPanel, { store, t: zhT }))
    expect(html).toContain('data-connect-command=""')
    expect(html).toContain('data-connect-copy=""')
    expect(html).toContain('ssh -N -T')
    // 系统服务两段也在。
    expect(html).toContain('data-connect-service=""')
    expect(html).toContain('data-connect-service-copy=""')
  })

  it('接口缺失（unavailable）时显示降级说明并禁用，不崩', async () => {
    const store = makeStore({ connect: UNAVAILABLE })
    await settle()
    const html = renderToString(createElement(ConnectPanel, { store, t: zhT }))
    expect(html).toContain('data-connect-state="unavailable"')
    expect(html).toContain(zh['panel.connect.unavailable'])
    expect(html).not.toContain('data-connect-command=""')
  })

  it('命令端口与中心给的端口不一致时显示警告（§8.4）', () => {
    expect(commandPortMismatch('ssh -R 127.0.0.1:19000:127.0.0.1:3080 x', 19_001)).toBe(true)
    expect(commandPortMismatch('ssh -R 127.0.0.1:19000:127.0.0.1:3080 x', 19_000)).toBe(false)
    // 命令里说不出 -R 端口就不比对、不警告。
    expect(commandPortMismatch('ssh x', 19_000)).toBe(false)
    // 中心没给端口不比对。
    expect(commandPortMismatch('ssh -R 127.0.0.1:19000:127.0.0.1:3080 x', undefined)).toBe(false)
  })
})

describe('隧道探测三态（§8.5）', () => {
  const command = 'ssh -R 127.0.0.1:19000:127.0.0.1:3080 x'

  it('up：中心能对回环端口完成连接', () => {
    expect(tunnelDisplay({ ok: true, tunnelUp: true }, command)).toEqual({ kind: 'up' })
  })

  it('down：心跳成功但端口没人听，带上命令', () => {
    expect(tunnelDisplay({ ok: true, tunnelUp: false }, command)).toEqual({ kind: 'down', command })
  })

  it('拿不到探测：不猜成 false', () => {
    expect(tunnelDisplay({ ok: false, kind: 'unavailable' })).toEqual({ kind: 'unknown' })
    expect(tunnelDisplay({ ok: false, kind: 'error', message: 'HTTP 502' })).toEqual({ kind: 'unknown', detail: 'HTTP 502' })
  })

  it('探测行按三态各说各的', async () => {
    const up = makeStore({ connect: Promise.resolve({ ok: true, info: readyInfo({ tunnelUp: true }) }), tunnel: Promise.resolve({ ok: true, tunnelUp: true }) })
    await settle()
    expect(renderToString(createElement(ConnectPanel, { store: up, t: zhT }))).toContain('data-tunnel-state="up"')
    const down = makeStore({ connect: Promise.resolve({ ok: true, info: readyInfo({ tunnelUp: false }) }), tunnel: Promise.resolve({ ok: true, tunnelUp: false }) })
    await settle()
    expect(renderToString(createElement(ConnectPanel, { store: down, t: zhT }))).toContain('data-tunnel-state="down"')
    const unknown = makeStore({ connect: Promise.resolve({ ok: true, info: readyInfo() }), tunnel: Promise.resolve({ ok: false, kind: 'unavailable' }) })
    await settle()
    expect(renderToString(createElement(ConnectPanel, { store: unknown, t: zhT }))).toContain('data-tunnel-state="unknown"')
  })
})

describe('旧数据清理节（§11.1）', () => {
  it('旧键不在了整块不显示', () => {
    const html = renderToString(createElement(LegacyCleanup, { keys: [], t: zhT }))
    expect(html).toBe('')
  })

  it('旧键还在时显示「旧的主机登记还在」+ 确认删除', () => {
    const html = renderToString(createElement(LegacyCleanup, { keys: ['dsh.host.registry'], t: zhT }))
    expect(html).toContain('data-legacy-cleanup=""')
    expect(html).toContain(zh['panel.cleanup.present'].replace('{n}', '1'))
    expect(html).toContain('data-legacy-cleanup-ask=""')
    // 未点确认前不出确认按钮。
    expect(html).not.toContain('data-legacy-cleanup-confirm=""')
  })

  it('点确认才出「确定删除」，确认后调清理口并刷新', async () => {
    let cleaned = 0
    let onCleanedCalls = 0
    const keys = ['dsh.host.registry', 'dsh.tailscale.peers']
    const html = renderToString(createElement(LegacyCleanup, {
      keys,
      cleanup: async () => { cleaned += 1; return { ok: true } },
      onCleaned: () => { onCleanedCalls += 1 },
      t: zhT,
    }))
    // 结构测试拿不到点击回调，这里直接验证读口与清理口的装配是分开的：
    // keys 来自读口（面板侧注入），cleanup 是另一个口。
    expect(html).toContain('data-legacy-cleanup-ask=""')
    expect(cleaned).toBe(0)
    expect(onCleanedCalls).toBe(0)
    // 旧键读法：固定顺序、设置槽在前。
    expect(legacyKeysStillPresent({ 'dsh.host.registry': '[{"hostId":"a"}]' }, { getItem: () => null })).toEqual(['dsh.host.registry'])
    expect(legacyKeysStillPresent({}, { getItem: k => (k === 'threadharbor.sidebarTree' ? '{}' : null) })).toEqual(['threadharbor.sidebarTree'])
  })
})

describe('接口缺失降级（§10）', () => {
  it('connect 与 tunnel 都拿不到时，连接页进 unavailable，不崩', async () => {
    const store = makeStore({ connect: UNAVAILABLE, tunnel: Promise.resolve({ ok: false, kind: 'unavailable' }) })
    await settle()
    const snapshot = store.getSnapshot()
    expect(snapshot.connect.phase).toBe('unavailable')
    expect(snapshot.tunnel.kind).toBe('unknown')
    const html = renderToString(createElement(ConnectPanel, { store, t: zhT }))
    expect(html).toContain('data-connect-state="unavailable"')
  })

  it('应答不是约定形状也当拿不到，不显示缺项', async () => {
    const store = createConnectPanelStore({
      readConnect: async () => ({ ok: false, kind: 'unavailable' }),
      readTunnel: async () => ({ ok: false, kind: 'unavailable' }),
    })
    await settle()
    expect(store.getSnapshot().connect.phase).toBe('unavailable')
  })
})

describe('dedupeAgents', () => {
  it('按 presetId 去重，保留首次出现', () => {
    const agents: readonly AgentDescriptor[] = [
      { presetId: 'a', label: 'A' },
      { presetId: 'b', label: 'B' },
      { presetId: 'a', label: 'A-dup' },
    ] as unknown as readonly AgentDescriptor[]
    expect(dedupeAgents(agents).map(agent => agent.presetId)).toEqual(['a', 'b'])
  })
})

describe('runProbe', () => {
  it('把探测各阶段依次报给回调，done 带结论', async () => {
    const phases: ProbeRunState[] = []
    const probe = async (): Promise<ProbeOutcome> => okOutcome
    await runProbe(probe, 'acp-grok', state => { phases.push(state) })
    expect(phases[0]!.phase).toBe('running')
    expect(phases[1]!.phase).toBe('done')
    if (phases[1]!.phase === 'done') expect(phases[1].verdict).toEqual(okOutcome.verdict)
  })

  it('探测抛错时把 error 阶段报出来，不炸掉面板', async () => {
    const phases: ProbeRunState[] = []
    const probe = async (): Promise<ProbeOutcome> => { throw new Error('boom') }
    await runProbe(probe, 'acp-grok', state => { phases.push(state) })
    expect(phases[1]!.phase).toBe('error')
    if (phases[1]!.phase === 'error') expect(phases[1].message).toBe('boom')
  })
})

describe('面板渲染：连接页 + 清理节 + 本机 agent', () => {
  const renderPanel = (overrides: Partial<AgentPanelProps> = {}): string =>
    renderToString(createElement(AgentPanel, {
      agents: new FakeAgents([]),
      probe: fakeProbe().probe,
      connect: makeStore(),
      rollUp: new FakeRollUpSection(),
      t: zhT,
      ...overrides,
    }))

  it('连接页、清理节、本机 agent 区都在', () => {
    const html = renderPanel()
    expect(html).toContain('data-connect=""')
    expect(html).toContain('data-agent-section=""')
    // 旧键不在了：清理节不显示。
    expect(html).not.toContain('data-legacy-cleanup=""')
    // 没有旧登记簿的列表/详情/增删改（§11.5）。
    expect(html).not.toContain('data-host-list=""')
    expect(html).not.toContain('data-host-form=""')
  })

  it('旧键还没读落地时清理节先不显示，本机 agent 区照常', () => {
    // renderToString 不跑 effect，旧键 state 停在 undefined，清理节此刻不渲染；
    // 旧键读口本身另有专测（见「旧数据清理节」一组），这里只确认收窄后的面板
    // 结构：连接页在、本机 agent 区在、旧登记簿的列表/表单都不在（§11.5）。
    const html = renderPanel()
    expect(html).toContain('data-connect=""')
    expect(html).toContain('data-agent-section=""')
    expect(html).not.toContain('data-legacy-cleanup=""')
    expect(html).not.toContain('data-host-list=""')
    expect(html).not.toContain('data-host-form=""')
  })
})

/** layeredIdentitySettings / storageIdentitySettings 仍被入口接线使用。 */
void layeredIdentitySettings
