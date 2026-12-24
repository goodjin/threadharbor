/**
 * 连接页与旧数据清理的界面（设计文档 §8、§11.1、§11.5）。
 *
 * 设置节里的三块：
 *
 * - 连接页（§8）：向本节点要连接信息（缺项、隧道探测、可复制的 `ssh -R`
 *   长命令、systemd / launchd 文本）。数据面只有一条同源 GET/POST
 *   （central-client.ts）：浏览器不直连中心域名，三条本机同源接口由宿主
 *   插件转发。缺项逐条列（§8.1）、齐了才显示命令（§8.2）、隧道探测三态
 *   （§8.5）、端口不一致警告（§8.4）；私钥正文与密码不在这页的任何字段里。
 * - 旧数据清理（§11.1）：升级前留下的旧主机登记还在这台机器上，告诉用户、
 *   等用户确认后才由本机插件删掉它们。旧键不在了整块不显示。
 * - 本机维护：本机 agent 的探测与结论（probes / verdict），与连接页同区。
 *
 * 降级（§10）：三条接口 404 或形状不对，一律显示「本机插件尚未提供连接信息」
 * 并禁用相关按钮，不把失败伪装成「没有缺项」或「隧道不通」，也不崩。
 *
 * 本文件只放界面需要的纯逻辑（缺项文案映射、命令拼装、探测三态）与组件；
 * 取数与删旧键的接线在 client/index.ts，走 central-client / legacy-keys 两个
 * 已有模块。
 */

import { createElement, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { CONNECT_PATH, LEGACY_CLEANUP_PATH, TUNNEL_PATH } from './central-client.ts'
import type { ConnectInfo, ConnectMissingItem, ConnectResult, LegacyCleanupResult, TunnelResult } from './central-client.ts'
import { legacyKeysPresent, LEGACY_DOCUMENT_KEYS, LEGACY_BROWSER_KEYS } from './legacy-keys.ts'
import { NAMESPACE } from './locales.ts'
import type { ClientLocaleKey, RuntimeT } from './locales.ts'
import styles from './panel.module.css'

/**
 * 缺项的稳定标识 → 该去哪补的 locale 键。
 *
 * 契约里的 `missing[].key` 是宿主给的稳定标识，`where` 是宿主自己写的去所
 * （可选）。设计文档 §8.1 的表是这几项的去处；宿主没给 `where` 时按这张表
 * 说，给了就照宿主的话显示——不猜、不覆盖。表里没列的键，退回只显示键名。
 */
const MISSING_WHERE: Readonly<Record<string, ClientLocaleKey>> = {
  'centralBaseUrl': 'panel.connect.missingWhere.centralBaseUrl',
  'sharedToken': 'panel.connect.missingWhere.sharedToken',
  'nodeId': 'panel.connect.missingWhere.nodeId',
  'dshPort': 'panel.connect.missingWhere.dshPort',
  'displayTitle': 'panel.connect.missingWhere.displayTitle',
  'sshTarget': 'panel.connect.missingWhere.sshTarget',
  'sshUser': 'panel.connect.missingWhere.sshUser',
  'sshPort': 'panel.connect.missingWhere.sshPort',
  'identityFile': 'panel.connect.missingWhere.identityFile',
  'proxyJump': 'panel.connect.missingWhere.proxyJump',
  'listenPort': 'panel.connect.missingWhere.listenPort',
  'trustedHost': 'panel.connect.missingWhere.trustedHost',
}

/** 缺项 `key` 的展示名与去处。展示名走词典，去处优先宿主给的 `where`。 */
export function missingWhereText(item: ConnectMissingItem, t: RuntimeT): { readonly name: string; readonly where?: string } {
  const nameKey = `panel.connect.missingName.${item.key}` as ClientLocaleKey
  const name = t(nameKey)
  // 词典没有这个缺项名时，退回键名本身（不显示成空白行）。
  const shownName = name === nameKey ? item.key : name
  if (item.where !== undefined && item.where !== '') return { name: shownName, where: item.where }
  const whereKey = MISSING_WHERE[item.key]
  if (whereKey === undefined) return { name: shownName }
  const where = t(whereKey)
  return where === whereKey ? { name: shownName } : { name: shownName, where }
}

/**
 * 把缺项清单归一成「一项一行」的行：键名 + 去处。空清单返回空数组。
 * @param missing - 契约给的缺项清单。
 * @param t - 读展示名与去处的词典席位。
 * @returns 按原顺序排好的行。
 */
export function connectMissingRows(missing: readonly ConnectMissingItem[], t: RuntimeT): readonly { readonly key: string; readonly name: string; readonly where?: string }[] {
  return missing.map(item => {
    const { name, where } = missingWhereText(item, t)
    return where === undefined ? { key: item.key, name } : { key: item.key, name, where }
  })
}

/**
 * 判断中心给的命令端口与本机能对上的端口是否一致（§8.4：连接页在「中心给出
 * 的端口和命令里的端口不一致」时显示警告）。命令里的端口以 `-R 127.0.0.1:<端口>`
 * 为准。说不出 `-R` 就不比对、不警告。
 * @param command - 中心给的可复制命令。
 * @param listenPort - 中心这次心跳记下的分配端口。
 * @returns 不一致时为 true（要显示警告）；一致或无法比对时为 false。
 */
export function commandPortMismatch(command: string | undefined, listenPort: number | undefined): boolean {
  if (command === undefined || listenPort === undefined) return false
  const match = /-R\s+127\.0\.0\.1:(\d+):/.exec(command)
  if (match === null) return false
  const inCommand = Number(match[1])
  return Number.isInteger(inCommand) && inCommand !== listenPort
}

/**
 * 隧道探测的展示态。三态来自 §8.5：
 * - `up`：中心能对回环端口完成 TCP 连接。显示「隧道已通」。
 * - `down`：心跳成功但端口没人听。显示「进程在线，隧道未通」+ 那条命令。
 * - 拿不到探测（心跳接口失败 / 404）：显示「中心不可达」或具体 error，不猜成 false。
 */
export type TunnelDisplay =
  | { readonly kind: 'up' }
  | { readonly kind: 'down'; readonly command?: string }
  | { readonly kind: 'unknown'; readonly detail?: string }

/**
 * 把隧道探测结果归成展示态。
 * @param tunnel - 隧道探测的结果（central-client 的 TunnelResult）。
 * @param command - 当前连接信息里的命令，down 态时一并显示。
 * @returns 三态之一；探测拿不到时是 unknown，detail 带原因（若有）。
 */
export function tunnelDisplay(tunnel: TunnelResult, command?: string): TunnelDisplay {
  if (tunnel.ok) {
    return tunnel.tunnelUp ? { kind: 'up' } : { kind: 'down', ...(command === undefined ? {} : { command }) }
  }
  // unavailable（404 等）不给原因；error 带宿主给的原因。
  return tunnel.kind === 'error' && tunnel.message !== ''
    ? { kind: 'unknown', detail: tunnel.message }
    : { kind: 'unknown' }
}

/** 旧键现在还留着哪些（设置槽在前、浏览器在后，固定顺序）。 */
export function legacyKeysStillPresent(document: Record<string, string> | undefined, browser: { getItem(key: string): string | null }): readonly string[] {
  return legacyKeysPresent(document, browser)
}

/** 旧键总数，用于「还在不在」的一句话里。 */
export const LEGACY_KEY_COUNT = LEGACY_DOCUMENT_KEYS.length + LEGACY_BROWSER_KEYS.length

// —— 取数与状态：连接页与旧数据清理共用一个外部 store ——

/** 连接页读到的一份连接信息（含三种失败降级）。 */
export type ConnectState =
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly info: ConnectInfo }
  | { readonly phase: 'unavailable' }

/** 隧道探测的展示态随连接信息一起读（探测走同一条同源面）。 */
export type ConnectPanelSnapshot = {
  readonly connect: ConnectState
  readonly tunnel: TunnelDisplay
}

/** 写侧：装配时拿到带 reload 的那条。 */
export type ConnectPanelStore = {
  getSnapshot(): ConnectPanelSnapshot
  subscribe(listener: () => void): () => void
  /** 重新读一次连接信息与隧道探测。 */
  reload(): void
}

/** 一条复制的结论，供按钮上做成功反馈。 */
export type CopyState = { readonly phase: 'idle' } | { readonly phase: 'copied' } | { readonly phase: 'failed' }

/**
 * 起一个连接页 + 旧数据清理共用的 store。
 * @param readConnect - 读连接信息；缺省用同源 GET 打 {@link CONNECT_PATH}。
 * @param readTunnel - 读隧道探测；缺省用同源 GET 打 {@link TUNNEL_PATH}。
 * @param readLegacyKeys - 读还留着哪些旧键。
 * @param requestLegacyCleanup - 请本机插件删旧键。
 * @returns 读者见 {@link ConnectPanelStore}，写者见 {@link ConnectPanelStoreWriter}。
 */
export function createConnectPanelStore(deps: {
  readConnect?: () => Promise<ConnectResult>
  readTunnel?: () => Promise<TunnelResult>
  readLegacyKeys?: () => Promise<readonly string[]>
  requestLegacyCleanup?: () => Promise<LegacyCleanupResult>
} = {}): ConnectPanelStoreWriter {
  let snapshot: ConnectPanelSnapshot = { connect: { phase: 'loading' }, tunnel: { kind: 'unknown' } }
  const listeners = new Set<() => void>()
  let disposed = false

  const publish = (next: ConnectPanelSnapshot): void => {
    if (disposed) return
    snapshot = next
    for (const listener of [...listeners]) listener()
  }

  const readConnect = deps.readConnect ?? (() => defaultConnect())
  const readTunnel = deps.readTunnel ?? (() => defaultTunnel())
  const readLegacyKeys = deps.readLegacyKeys ?? (() => Promise.resolve([] as readonly string[]))
  const requestLegacyCleanup = deps.requestLegacyCleanup ?? (() => defaultCleanup())

  const reload = (): void => {
    publish({ connect: { phase: 'loading' }, tunnel: { kind: 'unknown' } })
    void load(readConnect, readTunnel, publish)
  }

  const dispose = (): void => { disposed = true }

  void load(readConnect, readTunnel, publish)

  return {
    getSnapshot: () => snapshot,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
    reload,
    dispose,
    legacyKeys: readLegacyKeys,
    legacyCleanup: requestLegacyCleanup,
  }
}

/** 写侧：在读者面之外给出 reload 与 dispose。 */
export type ConnectPanelStoreWriter = ConnectPanelStore & {
  reload(): void
  dispose(): void
  /** 现在还留着哪些旧键（设置槽 + 浏览器，固定顺序）。 */
  legacyKeys(): Promise<readonly string[]>
  /** 请本机插件删旧键（§11.1：用户点确认之后才删）。 */
  legacyCleanup(): Promise<{ readonly ok: true } | { readonly ok: false; readonly kind: 'unavailable' | 'error'; readonly message?: string }>
}

/** 读连接信息失败后的 store（供 dispose 后落地的迟到应答不覆盖）。 */
async function load(
  readConnect: () => Promise<ConnectResult>,
  readTunnel: () => Promise<TunnelResult>,
  publish: (next: ConnectPanelSnapshot) => void,
): Promise<void> {
  const [connectAnswered, tunnelAnswered] = await Promise.all([
    safe(readConnect),
    safe(readTunnel),
  ])
  const connect: ConnectState = connectAnswered.ok
    ? { phase: 'ready', info: connectAnswered.info }
    : { phase: 'unavailable' }
  const info = connectAnswered.ok ? connectAnswered.info : undefined
  // safe() 的失败兜底 { ok:false } 没有 kind；归一到「拿不到探测」再展示。
  const tunnel: TunnelResult = tunnelAnswered.ok
    ? tunnelAnswered
    : { ok: false, kind: 'unavailable' }
  publish({ connect, tunnel: tunnelDisplay(tunnel, info?.command) })
}

/** 取回函数不该抛；抛了也按 unavailable 处理，不炸掉面板。 */
async function safe<T>(read: () => Promise<T>): Promise<T | { ok: false }> {
  try {
    return await read()
  } catch {
    return { ok: false }
  }
}

/** 同源取回的连接信息（真 fetch 满足它）。 */
const sameOriginFetch = (path: string): Promise<{ ok: boolean; json(): Promise<unknown> }> =>
  fetch(path).then(response => ({ ok: response.ok, json: () => response.json() }))

async function defaultConnect(): Promise<ConnectResult> {
  try {
    const response = await sameOriginFetch(CONNECT_PATH)
    if (!response.ok) return { ok: false, kind: 'unavailable' }
    // central-client 已导出形状校验；这里只取 ok 标志，避免重复解析。
    const body = await response.json()
    return parseConnectBody(body)
  } catch {
    return { ok: false, kind: 'unavailable' }
  }
}

async function defaultTunnel(): Promise<TunnelResult> {
  try {
    const response = await sameOriginFetch(TUNNEL_PATH)
    if (!response.ok) return { ok: false, kind: 'unavailable' }
    const body = await response.json()
    return parseTunnelBody(body)
  } catch {
    return { ok: false, kind: 'unavailable' }
  }
}

/** 按契约解析连接信息；不是约定形状就当拿不到。 */
function parseConnectBody(body: unknown): ConnectResult {
  if (typeof body !== 'object' || body === null) return { ok: false, kind: 'unavailable' }
  const record = body as Record<string, unknown>
  if (record['ready'] !== true) {
    // ready 不是 true：可能是 { ready:false, missing } 这种「还没齐」，也可能是坏形状。
    // 前者按 ready=false 的连接信息展示缺项，后者按 unavailable。
    if (record['ready'] === false && Array.isArray(record['missing'])) {
      return { ok: true, info: normalizeInfo(record) }
    }
    return { ok: false, kind: 'unavailable' }
  }
  return { ok: true, info: normalizeInfo(record) }
}

/** 归一后的连接信息；认不出的字段丢掉，缺项逐条留。 */
function normalizeInfo(record: Record<string, unknown>): ConnectInfo {
  const missing: ConnectMissingItem[] = []
  if (Array.isArray(record['missing'])) {
    for (const entry of record['missing'] as unknown[]) {
      if (typeof entry !== 'object' || entry === null) continue
      const item = entry as Record<string, unknown>
      if (typeof item['key'] !== 'string' || item['key'] === '') continue
      missing.push(typeof item['where'] === 'string' && item['where'] !== ''
        ? { key: item['key'], where: item['where'] }
        : { key: item['key'] })
    }
  }
  return {
    ready: record['ready'] === true,
    missing,
    ...(isPort(record['listenPort']) ? { listenPort: record['listenPort'] as number } : {}),
    ...(typeof record['tunnelUp'] === 'boolean' ? { tunnelUp: record['tunnelUp'] as boolean } : {}),
    ...(isText(record['command']) ? { command: record['command'] as string } : {}),
    ...(isText(record['systemd']) ? { systemd: record['systemd'] as string } : {}),
    ...(isText(record['launchd']) ? { launchd: record['launchd'] as string } : {}),
  }
}

/** 按契约解析隧道探测；认不出就当拿不到。 */
function parseTunnelBody(body: unknown): TunnelResult {
  if (typeof body !== 'object' || body === null) return { ok: false, kind: 'unavailable' }
  const tunnelUp = (body as Record<string, unknown>)['tunnelUp']
  return typeof tunnelUp === 'boolean'
    ? { ok: true, tunnelUp }
    : { ok: false, kind: 'unavailable' }
}

const isPort = (value: unknown): boolean => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535
const isText = (value: unknown): boolean => typeof value === 'string' && value !== ''

// —— 组件 ——

/** 连接页组件的 props：store、复制面、t 席位。 */
export type ConnectPanelProps = {
  readonly store: ConnectPanelStore
  /** 复制一段文本；缺省用 navigator.clipboard。 */
  readonly copy?: (text: string) => Promise<void>
} & PropsLocale<typeof NAMESPACE>

/**
 * 连接页：缺项逐条列（去哪补）、齐了才显示可复制命令、隧道探测三态、systemd
 * 与 launchd 两段文本。三条接口缺省时显示「本机插件尚未提供连接信息」并禁用
 * 复制。私钥正文与密码不在这页的任何字段里。
 */
export function ConnectPanel(props: ConnectPanelProps): ReactNode {
  const snapshot = useSyncExternalStore(props.store.subscribe, props.store.getSnapshot, props.store.getSnapshot)
  const t = props.t
  const copy = props.copy ?? defaultCopy
  const [commandCopied, setCommandCopied] = useState(false)
  const [serviceCopied, setServiceCopied] = useState<'systemd' | 'launchd' | undefined>(undefined)

  const doCopy = async (text: string, set: (phase: CopyState['phase']) => void): Promise<void> => {
    try {
      await copy(text)
      set('copied')
    } catch {
      set('failed')
    }
  }

  if (snapshot.connect.phase === 'loading') {
    return createElement('section', { 'data-connect': '', className: styles.card },
      createElement('h3', { className: styles.sectionTitle }, t('panel.connect.title')),
      createElement('p', { className: styles.stateLine }, t('panel.connect.loading')),
    )
  }
  if (snapshot.connect.phase === 'unavailable') {
    return createElement('section', { 'data-connect': '', 'data-connect-state': 'unavailable', className: styles.card },
      createElement('h3', { className: styles.sectionTitle }, t('panel.connect.title')),
      createElement('p', { className: styles.stateLine }, t('panel.connect.unavailable')),
    )
  }

  const info = snapshot.connect.info
  const missing = connectMissingRows(info.missing, t)
  const ready = info.ready
  return createElement('section', { 'data-connect': '', 'data-connect-state': ready ? 'ready' : 'incomplete', className: styles.card },
    createElement('h3', { className: styles.sectionTitle }, t('panel.connect.title')),
    // 缺项逐条列（§8.1）：每项一行，写明去哪补。齐了就什么都不列。
    missing.length > 0
      ? createElement('ul', { 'data-connect-missing': '', className: styles.notices },
          missing.map(row => createElement('li', { key: row.key, 'data-connect-missing-key': row.key },
            createElement('strong', null, row.name),
            row.where === undefined ? null : createElement('span', null, ` ${t('panel.connect.wherePrefix')} ${row.where}`),
          )),
        )
      : info.managedTunnel ? null : createElement('p', { 'data-connect-complete': '', className: styles.stateLine }, t('panel.connect.complete')),
    info.managedTunnel
      ? createElement('p', { 'data-managed-tunnel': info.tunnel?.state ?? 'off', className: styles.stateLine },
          t(`panel.connect.managedTunnel.${info.tunnel?.state ?? 'off'}`))
      : null,
    // 隧道探测三态（§8.5）：探测走 GET /api/threadharbor.central.tunnel。
    createElement(TunnelLine, { tunnel: snapshot.tunnel, t }),
    // 齐了才显示可复制命令（§8.2）。
    ready && info.command !== undefined
      ? createElement(CommandBlock, {
          command: info.command,
          copied: commandCopied,
          onCopy: () => { void doCopy(info.command!, phase => { if (phase === 'copied') setCommandCopied(true) }) },
          t,
        })
      : null,
    // 长命令端口与中心给的端口不一致时警告（§8.4）。
    commandPortMismatch(info.command, info.listenPort)
      ? createElement('p', { 'data-connect-port-mismatch': '', className: styles.stateBad }, t('panel.connect.portMismatch'))
      : null,
    // systemd 与 launchd 两段文本（§8.3、§8.4）。
    info.systemd !== undefined
      ? createElement(ServiceBlock, { label: t('panel.connect.systemd'), text: info.systemd, copied: serviceCopied === 'systemd', onCopy: () => { void doCopy(info.systemd!, phase => { if (phase === 'copied') setServiceCopied('systemd') }) }, t })
      : null,
    info.launchd !== undefined
      ? createElement(ServiceBlock, { label: t('panel.connect.launchd'), text: info.launchd, copied: serviceCopied === 'launchd', onCopy: () => { void doCopy(info.launchd!, phase => { if (phase === 'copied') setServiceCopied('launchd') }) }, t })
      : null,
  )
}

/** 隧道探测的一行：已通 / 未通 / 拿不到，各说各的。 */
function TunnelLine(props: { readonly tunnel: TunnelDisplay; readonly t: RuntimeT }): ReactNode {
  const { tunnel, t } = props
  if (tunnel.kind === 'up') {
    return createElement('p', { 'data-tunnel-state': 'up', className: styles.stateLine }, t('panel.connect.tunnelUp'))
  }
  if (tunnel.kind === 'down') {
    return createElement('div', null,
      createElement('p', { 'data-tunnel-state': 'down', className: styles.stateBad }, t('panel.connect.tunnelDown')),
      tunnel.command === undefined ? null : createElement('p', { className: styles.stateLine }, t('panel.connect.tunnelDownHint')),
    )
  }
  return createElement('p', { 'data-tunnel-state': 'unknown', className: styles.stateLine },
    tunnel.detail === undefined ? t('panel.connect.tunnelUnknown') : t('panel.connect.tunnelUnknownDetail', { detail: tunnel.detail }))
}

/** 可复制的命令块：等宽呈现 + 复制按钮（有成功反馈）。 */
function CommandBlock(props: { readonly command: string; readonly copied: boolean; readonly onCopy: () => void; readonly t: RuntimeT }): ReactNode {
  return createElement('div', { 'data-connect-command': '', className: styles.commandBlock },
    createElement('pre', { className: styles.commandPre }, props.command),
    createElement('button', {
      type: 'button',
      'data-connect-copy': '',
      className: props.copied ? styles.actionDone : styles.action,
      onClick: props.onCopy,
    }, props.copied ? props.t('panel.sessionBar.copied') : props.t('panel.sessionBar.copy')),
  )
}

/** systemd / launchd 的一段服务文本：标签 + 可复制正文。 */
function ServiceBlock(props: { readonly label: string; readonly text: string; readonly copied: boolean; readonly onCopy: () => void; readonly t: RuntimeT }): ReactNode {
  return createElement('div', { 'data-connect-service': '', className: styles.commandBlock },
    createElement('div', { className: styles.serviceHead },
      createElement('span', { className: styles.sectionTitle }, props.label),
      createElement('button', {
        type: 'button',
        'data-connect-service-copy': '',
        className: props.copied ? styles.actionDone : styles.action,
        onClick: props.onCopy,
      }, props.copied ? props.t('panel.sessionBar.copied') : props.t('panel.sessionBar.copy')),
    ),
    createElement('pre', { className: styles.commandPre }, props.text),
  )
}

/** 默认复制：navigator.clipboard 没有或失败就抛，由调用方做失败反馈。 */
async function defaultCopy(text: string): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.clipboard) throw new Error('no clipboard')
  await navigator.clipboard.writeText(text)
}

/**
 * 旧数据清理组件：旧键存在才显示「旧的主机登记还在」+「确认删除」；点了确认
 * 才请本机插件删，成功后刷新连接页。接口缺省时禁用按钮。
 */
export type LegacyCleanupProps = {
  /** 还留着哪些旧键（设置槽 + 浏览器，固定顺序）。 */
  readonly keys: readonly string[]
  /** 删旧键；缺省用同源 POST。 */
  readonly cleanup?: () => Promise<{ readonly ok: true } | { readonly ok: false; readonly kind: 'unavailable' | 'error'; readonly message?: string }>
  /** 删完后回调（刷新连接页 / 清旧键列表）。 */
  readonly onCleaned?: () => void
} & PropsLocale<typeof NAMESPACE>

export function LegacyCleanup(props: LegacyCleanupProps): ReactNode {
  const t = props.t
  const cleanup = props.cleanup ?? defaultCleanup
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [result, setResult] = useState<{ readonly ok: boolean; readonly detail?: string | undefined } | undefined>(undefined)

  const doCleanup = async (): Promise<void> => {
    setBusy(true)
    setResult(undefined)
    try {
      const answered = await cleanup()
      if (answered.ok) {
        setResult({ ok: true })
        props.onCleaned?.()
      } else {
        setResult({ ok: false, detail: answered.kind === 'error' ? answered.message : undefined })
      }
    } catch (error: unknown) {
      setResult({ ok: false, detail: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy(false)
      setConfirming(false)
    }
  }

  // 旧键不在了：整块不显示（§11.1：不主动清，用户看不到就不打扰）。
  if (props.keys.length === 0) return null
  return createElement('section', { 'data-legacy-cleanup': '', className: styles.card },
    createElement('h3', { className: styles.sectionTitle }, t('panel.cleanup.title')),
    createElement('p', { className: styles.stateLine }, t('panel.cleanup.present', { n: props.keys.length })),
    confirming
      ? createElement('span', { className: styles.confirmBox },
          t('panel.cleanup.confirmNote'),
          createElement('button', {
            type: 'button',
            'data-legacy-cleanup-confirm': '',
            className: styles.action,
            disabled: busy,
            onClick: () => { void doCleanup() },
          }, t('panel.cleanup.confirmButton')),
          createElement('button', {
            type: 'button',
            'data-legacy-cleanup-cancel': '',
            className: styles.action,
            disabled: busy,
            onClick: () => { setConfirming(false) },
          }, t('panel.button.cancel')),
        )
      : createElement('button', {
          type: 'button',
          'data-legacy-cleanup-ask': '',
          className: styles.action,
          disabled: busy,
          onClick: () => { setConfirming(true) },
        }, t('panel.cleanup.askButton')),
    result?.ok === true
      ? createElement('p', { 'data-legacy-cleanup-done': '', className: styles.stateLine }, t('panel.cleanup.done'))
      : result?.ok === false
        ? createElement('p', { 'data-legacy-cleanup-failed': '', className: styles.stateBad },
            result.detail === undefined ? t('panel.cleanup.failed') : t('panel.cleanup.failedDetail', { detail: result.detail }))
        : null,
  )
}

/** 同源 POST 删旧键（真 fetch 满足它）。 */
const defaultCleanup = async (): Promise<{ ok: true } | { ok: false; kind: 'unavailable' | 'error'; message?: string }> => {
  try {
    const response = await fetch(LEGACY_CLEANUP_PATH, { method: 'POST', credentials: 'same-origin' })
    return response.ok ? { ok: true as const } : { ok: false as const, kind: 'unavailable' as const }
  } catch {
    return { ok: false as const, kind: 'unavailable' as const }
  }
}