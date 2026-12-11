/**
 * The panel's locale keys.
 *
 * The dictionary is the one place product copy may live (the plugin's own run
 * of `verify-client-ui-i18n` holds the entry and the panel body to that
 * standard). zh and en must ship together with identical key domains —
 * `ctx.locale.register` refuses a one-sided dictionary, and a key that exists
 * in one language only renders a half-translated panel. Placeholders must
 * match too, or switching languages renders a broken sentence.
 *
 * This spec pins the key set the panel's JSX reads: if a key name and the
 * component drift apart, this test fails before the page does. SSH 部署、
 * Tailscale 选择器与跨机读取的键随旧能力删除（2026-12-11）。
 */

import { describe, expect, it } from 'vitest'
import { en, zh } from '../src/locales.ts'

/** Every key the panel's components read, spelled the way the components read
 *  them. */
const PANEL_KEYS: readonly string[] = [
  // Section titles and page headings.
  'panel.title.hosts',
  'panel.title.addHost',
  'panel.title.management',
  'panel.title.selfAgents',
  'panel.title.connectionCare',
  'panel.title.notes',
  // Buttons.
  'panel.button.probe',
  'panel.button.add',
  'panel.button.edit',
  'panel.button.save',
  'panel.button.cancel',
  'panel.button.back',
  'panel.button.backToList',
  'panel.button.deleteRegistration',
  'panel.button.confirmRemove',
  'panel.button.refresh',
  'panel.button.settings',
  'panel.button.copyLink',
  'panel.button.checkReach',
  // Status words: the row badge and the detail page's status line.
  'panel.status.self',
  'panel.status.online',
  'panel.status.offline',
  'panel.status.connected',
  'panel.status.checking',
  'panel.status.reachableUnsynced',
  'panel.status.undeployed',
  'panel.status.stopped',
  'panel.status.unknown',
  'panel.status.unchecked',
  // Probe states and the advice fold.
  'panel.probe.idle',
  'panel.probe.running',
  'panel.probe.error',
  'panel.verdict.advice',
  // Four verdicts and their advice (describeVerdict).
  'panel.verdict.ok',
  'panel.verdict.slow',
  'panel.verdict.hung',
  'panel.verdict.unreachable',
  'panel.verdict.hungStartedDetail',
  'panel.verdict.hungSilentDetail',
  'panel.verdict.okAdvice',
  'panel.verdict.slowAdvice',
  'panel.verdict.hungStartedAdvice',
  'panel.verdict.hungSilentAdvice',
  'panel.verdict.unreachableAdvice',
  // Form labels and placeholders.
  'panel.form.fieldName',
  'panel.form.fieldNamePlaceholder',
  'panel.form.fieldStatus',
  'panel.form.fieldIp',
  'panel.form.ipPlaceholder',
  'panel.form.addressRequired',
  'panel.form.addressEmptyNote',
  // Storage posture line (storagePostureLine).
  'panel.posture.host',
  'panel.posture.loading',
  'panel.posture.memoryRemotePage',
  'panel.posture.memoryNoChannel',
  'panel.posture.degraded',
  // Heartbeat wording (heartbeatWord).
  'panel.time.justNow',
  'panel.time.secondsAgo',
  'panel.time.minutesAgo',
  'panel.time.hoursAgo',
  // Host-reported facts (view mode).
  'panel.facts.selfLine',
  'panel.facts.status',
  'panel.facts.heartbeat',
  'panel.facts.offlineNote',
  'panel.facts.offlineIdsPrefix',
  'panel.facts.offlineEnd',
  'panel.facts.onlineIdsSeparator',
  'panel.facts.match',
  'panel.facts.idMismatch',
  'panel.facts.reportedTitle',
  // The remove-registration confirmation and the launch link.
  'panel.registry.removeNote',
  'panel.registry.launchLink',
  // The reach check under the registry actions.
  'panel.reach.probeTimeout',
  // The agent section on the self detail page.
  'panel.agents.loading',
  'panel.agents.failed',
  'panel.agents.empty',
  // JSX-rendered notices.
  'panel.notes.selfHeal',
  'panel.notes.onlineMeaning',
  'panel.notes.otherSource',
  // The list page's empty state.
  'panel.list.empty',
]

/** The keys whose copy carries a dynamic value, with the placeholders they need. */
const PARAMETERIZED: readonly (readonly [string, readonly string[]])[] = [
  ['panel.probe.error', ['message']],
  ['panel.posture.degraded', ['detail']],
  ['panel.time.secondsAgo', ['n']],
  ['panel.time.minutesAgo', ['n']],
  ['panel.time.hoursAgo', ['n']],
  ['panel.verdict.hungStartedDetail', ['ms']],
  ['panel.verdict.hungSilentDetail', ['ms']],
  ['panel.facts.status', ['status']],
  ['panel.facts.heartbeat', ['age']],
  ['panel.facts.reportedTitle', ['name']],
  ['panel.reach.probeTimeout', ['ms']],
  ['panel.agents.failed', ['message']],
]

/** Every `{name}` placeholder a value carries, in order. */
function placeholders(value: string): string[] {
  return [...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]!)
}

describe('panel 的 locale 键', () => {
  it('按钮键在两种语言里都落了成品文案', () => {
    expect(zh['panel.button.save']).toBe('保存')
    expect(en['panel.button.save']).toBe('Save')
  })

  it('状态模型的新词（连接状态）在两种语言里都有', () => {
    expect(zh['panel.status.connected']).toBe('已连接')
    expect(zh['panel.status.checking']).toBe('检测中')
    expect(zh['panel.status.reachableUnsynced']).toBe('可达未同步')
    expect(zh['panel.status.undeployed']).toBe('未部署')
    expect(zh['panel.status.stopped']).toBe('未启动')
    expect(zh['panel.status.unknown']).toBe('未知')
    expect(zh['panel.status.unchecked']).toBe('未验证')
    expect(en['panel.status.connected']).toBeDefined()
    expect(en['panel.status.reachableUnsynced']).toBeDefined()
  })

  it('面板 JSX 读的每个键在 zh 和 en 里都有', () => {
    for (const key of PANEL_KEYS) {
      expect(zh[key as keyof typeof zh], `zh[${key}]`).toBeDefined()
      expect((en as Record<string, string>)[key], `en[${key}]`).toBeDefined()
    }
  })

  it('zh 与 en 的键域完全一致', () => {
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
  })

  it('每个键在两种语言里用同一组占位符', () => {
    for (const [key, value] of Object.entries(zh)) {
      expect(placeholders((en as Record<string, string>)[key]!), `占位符不一致：${key}`)
        .toEqual(placeholders(value))
    }
  })

  it('带动态值的键带着自己的占位符', () => {
    for (const [key, expected] of PARAMETERIZED) {
      expect(placeholders(zh[key as keyof typeof zh]!), key).toEqual(expected)
      expect(placeholders((en as Record<string, string>)[key]!), key).toEqual(expected)
    }
  })

  it('离线时在线标识列表的分隔符是键，zh 值是「、」', () => {
    expect(zh['panel.facts.onlineIdsSeparator']).toBe('、')
    expect(en['panel.facts.onlineIdsSeparator']).toBeDefined()
  })

  it('探测超时的文案不在可达性原因改造里被挪动', () => {
    expect(zh['panel.reach.probeTimeout']).toBe('检测超时（{ms} ms）')
    expect(en['panel.reach.probeTimeout']).toBe('The check timed out ({ms} ms)')
  })
})
