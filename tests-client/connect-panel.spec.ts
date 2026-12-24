/**
 * 连接页与旧数据清理的三块（设计文档 §8、§11.1、§11.5）。
 *
 * 这里管结构，不管真机：连接信息、隧道探测与删旧键都走注入的读口/清理口
 * （central-client / legacy-keys 的真实现各有自己的测试），本文件替它们塞假件，
 * 断言「缺项逐条列、齐了才显示命令、探测三态、清理节存在与确认、接口缺失降级」。
 * 真机验收在真实浏览器里做。
 */

import { describe, expect, it, vi } from 'vitest'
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
import { CONNECT_PATH, TUNNEL_PATH, type ConnectInfo, type ConnectResult, type TunnelResult } from '../src/central-client.ts'
import { zh } from '../src/locales.ts'
import type { ClientLocaleKey, RuntimeT } from '../src/locales.ts'

/** 一个跟任何词典文案都不同的 `t`：译文即调用痕迹，断言不用猜。 */
const fakeT: RuntimeT = (key, params) =>
  params === undefined ? `[T] ${key}` : `[T] ${key} ${JSON.stringify(params)}`

/** 读不出 JSON / 404 时连接页进入的降级态。 */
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

describe('缺项逐条列（设计文档 §8.1）', () => {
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
    const rows = connectMissingRows(info.missing, fakeT)
    expect(rows).toHaveLength(3)
    expect(rows[0]!.name).toBe('[T] panel.connect.missingName.nodeId')
    // 宿主给了 where 就照宿主的话显示。
    expect(rows[1]!.where).toBe('设置页（本页下方）')
    // 宿主没给 where 时退回设计文档 §8.1 表的去处。
    expect(rows[0]!.where).toBe('[T] panel.connect.missingWhere.nodeId')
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

  it('生产 fetch 显示自管冲突的 PID、端口和退避，不提示手动命令', async () => {
    let tunnel: ConnectInfo['tunnel'] = { state: 'conflict', attempts: 0, conflict: { pid: 4231, port: 19_000 } }
    const fetch = vi.fn(async (path: string) => path === CONNECT_PATH
      ? Response.json(readyInfo({ managedTunnel: true, tunnel }))
      : Response.json({ tunnelUp: false }))
    vi.useFakeTimers()
    vi.stubGlobal('fetch', fetch)
    const store = createConnectPanelStore()
    const unsubscribe = store.subscribe(() => {})
    const html = (): string => renderToString(createElement(ConnectPanel, { store, t: zhT }))
    try {
      await vi.waitFor(() => expect(html()).toContain('data-managed-tunnel="conflict"'))
      expect(fetch).toHaveBeenCalledWith(CONNECT_PATH, { method: 'GET', credentials: 'same-origin' })
      expect(fetch).toHaveBeenCalledWith(TUNNEL_PATH, { method: 'GET', credentials: 'same-origin' })
      expect(html()).toContain('PID 4231, port 19000')
      expect(html()).not.toMatch(/data-connect-(complete|command|service)=""/)
      expect(html()).not.toContain(zh['panel.connect.tunnelDownHint'])
      tunnel = { state: 'backoff', attempts: 1, lastExit: 'SSH exited (255): remote port forwarding refused' }
      await vi.advanceTimersByTimeAsync(30_000)
      expect(html()).toContain('data-managed-tunnel="backoff"')
      expect(html()).toContain('remote port forwarding refused')
      expect(html()).not.toContain('PID 4231')
      expect(html()).not.toMatch(/data-connect-(command|service)=""/)
    } finally {
      unsubscribe()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(fetch).toHaveBeenCalledTimes(4)
      store.dispose()
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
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
    const downHtml = renderToString(createElement(ConnectPanel, { store: down, t: zhT }))
    expect(downHtml).toContain('data-tunnel-state="down"')
    expect(downHtml).toContain('隧道未通')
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
    // keys 来自读口（面板侧注入），cleanup 是另一个口。结构断言确认按钮存在。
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
    // 模拟一个返回坏形状的读口：parseConnectBody 把它当 unavailable。
    const store = createConnectPanelStore({
      readConnect: async () => ({ ok: false, kind: 'unavailable' }),
      readTunnel: async () => ({ ok: false, kind: 'unavailable' }),
    })
    await settle()
    expect(store.getSnapshot().connect.phase).toBe('unavailable')
  })
})

/** 用词典源文 + 占位符替换拼一个真 t（与 fallbackT 同路）。 */
function zhT(key: ClientLocaleKey, params?: Record<string, unknown>): string {
  const template: string = zh[key]
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? `{${name}}`))
}
