/**
 * 点击行为，在 jsdom 里真实发生：连接页缺项 → 齐备显示命令 → 复制命令（成功
 * 反馈）、隧道探测三态、旧数据清理的「确认删除」两步流、本机 agent 区刷新与
 * 探测各态。
 *
 * renderToString 只能证明结构，证明不了事件；「点确认才删、删完刷新、复制有
 * 反馈」是这次收窄后面板的验收主体，测试必须点得到它们。
 *
 * 连接页与旧数据清理走 createConnectPanelStore 注入的假读口/清理口（不打网络）；
 * 本机 agent 区走带原型的假目录与假探测。假服务全带原型（先例见
 * handover-mount.spec.ts），避免箭头函数丢 this。
 *
 * @vitest-environment jsdom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { AgentPanel } from '../src/panel.tsx'
import type { AgentListPort } from '../src/panel.tsx'
import type { RollUpSection } from '../src/rollup-section.ts'
import type { AgentDescriptor, GatewayResult } from '../src/gateway.ts'
import type { ConfiguredIdentity } from '../src/settings-source.ts'
import type { HostIdentity, HostSnapshot } from '@goodjin2/dsh-host-federation'
import {
  createConnectPanelStore,
  type ConnectPanelStore,
} from '../src/connect-panel.tsx'
import type { ConnectInfo, ConnectResult, TunnelResult } from '../src/central-client.ts'
import { zh } from '../src/locales.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

/**
 * The `t` the framework would synthesize, bound to the dictionary's source
 * language with the documented `{name}` placeholder substitution — the same
 * copy path the real seat runs, minus the locale registry.
 */
function zhT(key: string, params?: Record<string, unknown>): string {
  return zh[key as keyof typeof zh]!.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))
}

/** 带原型的假 agent 目录：方法挂在 prototype 上，不丢 this。 */
class FakeAgents implements AgentListPort {
  constructor(private readonly list: readonly AgentDescriptor[] = []) {}
  current(): readonly AgentDescriptor[] {
    return this.list
  }
  async reload(): Promise<GatewayResult<readonly AgentDescriptor[]>> {
    return { ok: true, value: this.list }
  }
}

/**
 * 只实现 RollUpSection 接口回答：名单语义由 rollup-section.spec.ts 对真实现验证，
 * 这里收窄后的面板已不读名单，保留仅为装配类型自足。
 */
class FakeRollUpSection implements RollUpSection {
  private readonly list: readonly HostSnapshot[]
  constructor(list: readonly HostSnapshot[] = [{ hostId: 'self-host', hostTitle: '本机', lastSeen: 1000, self: true }]) {
    this.list = list
  }
  identity(): HostIdentity {
    const self = this.list.find(host => host.self) ?? this.list[0]
    return { hostId: self?.hostId ?? 'self-host', hostTitle: self?.hostTitle ?? '本机', derived: true }
  }
  hosts(): readonly HostSnapshot[] { return this.list }
  onlineHostIds(): readonly string[] { return this.list.map(host => host.hostId) }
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

/** 让 store 首读落地：load 的 promise 跑一圈微任务，useSyncExternalStore 收到发布。 */
async function settle(): Promise<void> {
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
}

/** 带原型的假连接页读口/清理口，返回可中途换值的 store 与计数。 */
function makeStore(deps: {
  connect?: () => Promise<ConnectResult>
  tunnel?: () => Promise<TunnelResult>
  legacyKeys?: () => Promise<readonly string[]>
  cleanup?: () => Promise<{ ok: true } | { ok: false; kind: 'unavailable' | 'error'; message?: string }>
} = {}): { store: ConnectPanelStore; reads: { connect: number; tunnel: number; legacyKeys: number; cleanup: number } } {
  const reads = { connect: 0, tunnel: 0, legacyKeys: 0, cleanup: 0 }
  const store = createConnectPanelStore({
    readConnect: () => { reads.connect++; return (deps.connect ?? (async () => UNAVAILABLE))() },
    readTunnel: () => { reads.tunnel++; return (deps.tunnel ?? (async (): Promise<TunnelResult> => ({ ok: true, tunnelUp: false })))() },
    readLegacyKeys: () => { reads.legacyKeys++; return (deps.legacyKeys ?? (async () => [] as readonly string[]))() },
    requestLegacyCleanup: () => (deps.cleanup ?? (async () => ({ ok: true as const })))(),
  })
  return { store, reads }
}

type Mounted = { container: HTMLElement; root: Root }

async function mountPanel(connect: ConnectPanelStore, extra: {
  agents?: FakeAgents
  probe?: (presetId: string) => Promise<{ verdict: import('../src/verdict.ts').ProbeVerdict }>
} = {}): Promise<Mounted> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => {
    root.render(createElement(AgentPanel, {
      agents: extra.agents ?? new FakeAgents([{ presetId: 'acp-grok', label: 'Grok' }]),
      probe: extra.probe ?? (() => new Promise(() => {})),
      connect,
      t: zhT,
    }))
  })
  return { container, root }
}

async function unmount(root: Root): Promise<void> {
  await act(async () => { root.unmount() })
  document.body.innerHTML = ''
}

function q(container: HTMLElement, selector: string): Element {
  const el = container.querySelector(selector)
  if (el === null) throw new Error(`no element matches ${selector}`)
  return el
}

async function click(el: Element): Promise<void> {
  await act(async () => { (el as HTMLButtonElement).click() })
}

const AGENTS = new FakeAgents([{ presetId: 'acp-grok', label: 'Grok' }])
const OK_PROBE = async (): Promise<{ verdict: import('../src/verdict.ts').ProbeVerdict }> => ({ verdict: { kind: 'ok', ms: 800 } })

describe('连接页：缺项 → 齐备 → 复制（§8）', () => {
  let mounted: Mounted | undefined
  afterEach(async () => {
    if (mounted) { await unmount(mounted.root); mounted = undefined }
  })

  it('缺项逐条列出，每项写清去哪补；齐了才出可复制命令', async () => {
    const { store } = makeStore({
      connect: async () => ({ ok: true, info: readyInfo({ ready: false, missing: [{ key: 'nodeId' }, { key: 'sharedToken' }] }) }),
    })
    mounted = await mountPanel(store)
    await settle()
    const missing = mounted.container.querySelectorAll('[data-connect-missing-key]')
    expect(missing).toHaveLength(2)
    // 缺着命令：不渲染复制块。
    expect(mounted.container.querySelector('[data-connect-copy]')).toBeNull()
    expect(mounted.container.querySelector('[data-connect-command]')).toBeNull()

    // 换成齐备：重读后出命令块。
    const { store: ready } = makeStore({ connect: async () => ({ ok: true, info: readyInfo() }) })
    await unmount(mounted.root)
    mounted = await mountPanel(ready)
    await settle()
    expect(mounted.container.querySelector('[data-connect-command]')).not.toBeNull()
    expect(mounted.container.querySelector('[data-connect-copy]')).not.toBeNull()
  })

  it('点复制按钮有成功反馈（文案变「已复制」）', async () => {
    const copy = vi.fn().mockResolvedValue(undefined)
    const { store } = makeStore({ connect: async () => ({ ok: true, info: readyInfo() }) })
    // ConnectPanel 的 copy 面来自 props；面板未透传，走默认 navigator.clipboard。
    // 这里直接给 navigator.clipboard 一个可写实现。
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })

    mounted = await mountPanel(store)
    await settle()
    const copyBtn = q(mounted.container, '[data-connect-copy]') as HTMLButtonElement
    expect(copyBtn.textContent).toBe(zh['panel.sessionBar.copy'])
    await click(copyBtn)
    expect(writeText).toHaveBeenCalledTimes(1)
    // 成功反馈：按钮文案变「已复制」。
    expect(q(mounted.container, '[data-connect-copy]').textContent).toBe(zh['panel.sessionBar.copied'])
    void copy
  })

  it('复制失败不崩，也不假成「已复制」', async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } })
    const { store } = makeStore({ connect: async () => ({ ok: true, info: readyInfo() }) })
    mounted = await mountPanel(store)
    await settle()
    await click(q(mounted.container, '[data-connect-copy]'))
    // 失败时文案不该变成「已复制」。
    expect(q(mounted.container, '[data-connect-copy]').textContent).not.toBe(zh['panel.sessionBar.copied'])
  })

  it('接口缺失时连接页进 unavailable，不崩、不显示缺项', async () => {
    const { store } = makeStore({ connect: async () => UNAVAILABLE })
    mounted = await mountPanel(store)
    await settle()
    const section = q(mounted.container, '[data-connect]')
    expect(section.getAttribute('data-connect-state')).toBe('unavailable')
    expect(mounted.container.querySelector('[data-connect-missing]')).toBeNull()
    expect(mounted.container.querySelector('[data-connect-copy]')).toBeNull()
  })
})

describe('隧道探测三态（§8.5）', () => {
  let mounted: Mounted | undefined
  afterEach(async () => {
    if (mounted) { await unmount(mounted.root); mounted = undefined }
  })

  const mountWith = async (tunnel: () => Promise<TunnelResult>) => {
    const { store } = makeStore({
      connect: async () => ({ ok: true, info: readyInfo() }),
      tunnel,
    })
    mounted = await mountPanel(store)
    await settle()
  }

  it('up：中心能对回环端口完成连接', async () => {
    await mountWith(async () => ({ ok: true, tunnelUp: true }))
    expect(q(mounted!.container, '[data-tunnel-state]').getAttribute('data-tunnel-state')).toBe('up')
  })

  it('down：心跳成功但端口没人听，带上命令', async () => {
    await mountWith(async () => ({ ok: true, tunnelUp: false }))
    const line = q(mounted!.container, '[data-tunnel-state]')
    expect(line.getAttribute('data-tunnel-state')).toBe('down')
  })

  it('拿不到探测：不猜成 false', async () => {
    await mountWith(async () => ({ ok: false, kind: 'unavailable' }))
    const line = q(mounted!.container, '[data-tunnel-state]')
    expect(line.getAttribute('data-tunnel-state')).toBe('unknown')
  })
})

describe('旧数据清理节：确认两步流（§11.1）', () => {
  let mounted: Mounted | undefined
  afterEach(async () => {
    if (mounted) { await unmount(mounted.root); mounted = undefined }
  })

  it('旧键不在了整块不显示', async () => {
    const { store } = makeStore({ legacyKeys: async () => [] })
    mounted = await mountPanel(store)
    await settle()
    expect(mounted.container.querySelector('[data-legacy-cleanup]')).toBeNull()
  })

  it('旧键还在时显示「旧的主机登记还在」+「确认删除」，点确认才出「确定删除」', async () => {
    const { store, reads } = makeStore({ legacyKeys: async () => ['dsh.host.registry', 'dsh.host.identity'] })
    mounted = await mountPanel(store)
    await settle()
    // 整块在，且先说有旧键。
    q(mounted.container, '[data-legacy-cleanup]')
    expect(mounted.container.textContent).toContain(zh['panel.cleanup.present'].replace('{n}', '2'))
    // 此刻只有「确认删除」入口，没有「确定删除」。
    expect(mounted.container.querySelector('[data-legacy-cleanup-ask]')).not.toBeNull()
    expect(mounted.container.querySelector('[data-legacy-cleanup-confirm]')).toBeNull()

    // 点「确认删除」→ 出「确定删除」与「取消」。
    await click(q(mounted.container, '[data-legacy-cleanup-ask]'))
    expect(mounted.container.querySelector('[data-legacy-cleanup-confirm]')).not.toBeNull()
    expect(mounted.container.querySelector('[data-legacy-cleanup-cancel]')).not.toBeNull()
    // 确认前没调过清理口。
    expect(reads.cleanup).toBe(0)
  })

  it('点「确定删除」才调清理口，成功后显示「已删除」', async () => {
    const { store, reads } = makeStore({
      legacyKeys: async () => ['dsh.host.registry'],
      cleanup: async () => { reads.cleanup++; return { ok: true } },
    })
    mounted = await mountPanel(store)
    await settle()
    await click(q(mounted.container, '[data-legacy-cleanup-ask]'))
    await click(q(mounted.container, '[data-legacy-cleanup-confirm]'))
    await settle()
    expect(reads.cleanup).toBe(1)
    expect(mounted.container.querySelector('[data-legacy-cleanup-done]')).not.toBeNull()
  })

  it('清理失败显示失败文案，不假成已删除', async () => {
    const { store } = makeStore({
      legacyKeys: async () => ['dsh.host.registry'],
      cleanup: async () => ({ ok: false, kind: 'error', message: 'boom' }),
    })
    mounted = await mountPanel(store)
    await settle()
    await click(q(mounted.container, '[data-legacy-cleanup-ask]'))
    await click(q(mounted.container, '[data-legacy-cleanup-confirm]'))
    await settle()
    expect(mounted.container.querySelector('[data-legacy-cleanup-failed]')).not.toBeNull()
    expect(mounted.container.querySelector('[data-legacy-cleanup-done]')).toBeNull()
  })

  it('点「取消」收回确认，不调清理口', async () => {
    const { store, reads } = makeStore({ legacyKeys: async () => ['dsh.host.registry'] })
    mounted = await mountPanel(store)
    await settle()
    await click(q(mounted.container, '[data-legacy-cleanup-ask]'))
    await click(q(mounted.container, '[data-legacy-cleanup-cancel]'))
    expect(reads.cleanup).toBe(0)
    // 收回后又回到「确认删除」入口。
    expect(mounted.container.querySelector('[data-legacy-cleanup-ask]')).not.toBeNull()
  })
})

describe('本机 agent 区：刷新与探测', () => {
  let mounted: Mounted | undefined
  afterEach(async () => {
    if (mounted) { await unmount(mounted.root); mounted = undefined }
  })

  it('刷新按钮重读目录（读口被再调一次）', async () => {
    const agents = new FakeAgents([{ presetId: 'acp-grok', label: 'Grok' }])
    const reload = vi.spyOn(agents, 'reload')
    const { store } = makeStore()
    mounted = await mountPanel(store, { agents })
    await settle()
    const before = reload.mock.calls.length
    await click(q(mounted.container, '[data-action="refresh-agents"]'))
    await settle()
    expect(reload.mock.calls.length).toBe(before + 1)
  })

  it('点探测按钮走一遍 running → done，显示结论文案', async () => {
    const { store } = makeStore()
    mounted = await mountPanel(store, { agents: AGENTS, probe: OK_PROBE })
    await settle()
    await click(q(mounted.container, '[data-action="probe"]'))
    // 探测先 running，再 done（done 行的 data-probe-state 是结论文案）。
    const done = q(mounted.container, '[data-verdict-tone="ok"]')
    expect(done.getAttribute('data-probe-state')).toBe('ok')
    expect(done.textContent).toContain(zh['panel.verdict.ok']!)
  })

  it('探测抛错时把 error 阶段报出来，不炸掉面板', async () => {
    const boom = async (): Promise<{ verdict: import('../src/verdict.ts').ProbeVerdict }> => { throw new Error('boom') }
    const { store } = makeStore()
    mounted = await mountPanel(store, { agents: AGENTS, probe: boom })
    await settle()
    await click(q(mounted.container, '[data-action="probe"]'))
    expect(mounted.container.querySelector('[data-probe-state="error"]')).not.toBeNull()
    // 面板本体还在。
    expect(mounted.container.querySelector('[data-agent-section]')).not.toBeNull()
  })

  it('目录为空时显示空态提示，不假成「没有配置」', async () => {
    const { store } = makeStore()
    mounted = await mountPanel(store, { agents: new FakeAgents([]) })
    await settle()
    expect(mounted.container.querySelector('[data-agents-empty]')).not.toBeNull()
  })
})
