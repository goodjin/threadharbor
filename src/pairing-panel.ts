/**
 * 手机配对 section：右侧边栏引导页里的「手机配对」入口与它画的那块面板。
 *
 * 数据面只有一条同源 GET（别的客户端端口也是同一个路数：路径字面量 + 裸
 * fetch，同源默认带上的会话 cookie 就是准入凭证）：宿主的 pair-url 接口
 * 应答 200 `{url, origin, loopback}`，`url` 里铸着进程配对令牌——它只进
 * 这条面板的状态、只画给这个已准入的桌面会话看，从不进日志。`loopback`
 * 为真说明地址只在本机有效，面板据此提示操作者去改「手机访问地址」。
 * 打不通、应答不成形都落成指引文案，而不是空着或者炸掉。
 *
 * 注册面是宿主右侧边栏的两段式（2026-12-18 由左栏行改来）：标签类型注册进
 * `sidebarRightTabs`（带一条引导页胶囊），面板体注册进键控槽
 * `sidebar.right.pane.tab`，键就是那个类型的 id。组件从注入的 store 读状态
 * （照 switch-progress 的路子），测试里 renderToString 就能断言画面，不需要
 * 浏览器。
 */

// qrcode 的包主入口按 Node 解析：它会带上写 PNG 文件的渲染器（require('fs')），
// 混进浏览器包就把整页带崩。打包侧在 tsdown 配置里把 qrcode 定点映射到包自带的
// 浏览器入口（canvas 渲染，无 fs），源码与 Node 测试继续走正常入口。
import { toDataURL } from 'qrcode'
import { createElement, useEffect, useState, useSyncExternalStore } from 'react'
import type { ChangeEvent, CSSProperties } from 'react'
import { FULL_UI_PAIR_PATH, normalizeAccessOrigin } from '@goodjin2/dsh-host-federation'
// Type-only: ui-layout declares `main`，ui-sidebar 声明 `sidebar.panellist`，
// 槽位名拼错了在这里就是编译错误，而不是静默的白页。
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
// Type-only: the right Sidebar declares the seat its tab bodies register
// into. The import also merges that package's slot map, so a wrong slot name
// is a compile error rather than a blank column.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { PropsLocale, SlotCore } from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: the guide's icon props (square size and a class name).
import type { IconProps } from '@deepseek-ai/dsh-client-ui-primitives'
import { NAMESPACE } from './locales.ts'
import type { RightSidebarTabRegistry } from './right-sidebar-entries.tsx'

/**
 * pair-url 的路径。取的是 federation 那份常量：旧 mobile-entry / 中转的
 * `/threadharbor/mobile/pair-url` 出的是精简中转页，而且删不掉（中转装载
 * 时会注册），两个 exact 路由同名会让插件装载失败。这里的接口出的是完整
 * DSH 界面，手机进来之后能经主机栏切到其他主机。
 */
export const PAIR_URL_PATH = FULL_UI_PAIR_PATH

/**
 * 右侧边栏里这个标签类型的注册身份：类型 id、种类，以及面板体注册进
 * `sidebar.right.pane.tab` 时用的键（两者同一个字符串）。
 */
export const PAIRING_TAB_ID = '@goodjin2/dsh-threadharbor/pairing'
/** 标签种类：右侧边栏用它认「手机配对」这一类标签页。 */
export const PAIRING_TAB_KIND = 'threadharborPairing'
/** 引导页胶囊的次序：官方那几个入口在前，本插件的入口跟在其后。 */
export const PAIRING_GUIDE_ORDER = 100

/**
 * 面板的四个状态：取回中、就绪（二维码 + 网址）、两种指引。就绪态带上
 * 宿主铸网址用的来源：`loopback` 为真说明手机根本访问不到，得让操作者
 * 在下面的「手机访问地址」里换一个。
 */
export type PairingState =
  | { readonly kind: 'loading' }
  | {
      readonly kind: 'ready'
      readonly url: string
      readonly qrDataUrl: string
      readonly origin?: string
      readonly loopback?: boolean
    }
  | { readonly kind: 'origin-unset'; readonly detail: string }
  | { readonly kind: 'unavailable'; readonly detail: string }

/** 面板读的那条状态：快照被缓存，渲染可以放心当外部源读。 */
export type PairingStore = {
  getSnapshot(): PairingState
  subscribe(listener: () => void): () => void
}

/** 写侧只归取回流程：装配时拿到的是带 publish 的那条。 */
export type PairingStoreWriter = PairingStore & { publish(next: PairingState): void }

/** 一条配对状态：读者见 PairingStore，写者见 publish。 */
export function createPairingStore(): PairingStoreWriter {
  let snapshot: PairingState = { kind: 'loading' }
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => snapshot,
    subscribe: listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    publish: next => {
      // 快照整体替换：读者拿到的引用变了，useSyncExternalStore 才会重画。
      snapshot = next
      for (const listener of [...listeners]) listener()
    },
  }
}

/** 同源取回的最小面：真 fetch 满足它，测试塞假件。 */
export type SameOriginFetch = (path: string) => Promise<{ status: number; json(): Promise<unknown> }>

/**
 * pair-url 一次取回的结论：网址，或两种失败之一（都不含网址本身）。来源与
 * loopback 只在宿主明确给出时带上；老宿主只回 `{url}`，面板照常画码。
 */
export type PairUrlOutcome =
  | { readonly ok: true; readonly url: string; readonly origin?: string; readonly loopback?: boolean }
  | { readonly ok: false; readonly kind: 'origin-unset' | 'unavailable'; readonly detail: string }

/**
 * 「手机访问地址」的读写面：存在宿主设置文档的
 * `HOST_ACCESS_ORIGIN_KEY` 下，宿主铸配对网址时优先用它。`save(undefined)`
 * 是清除，让宿主回到按请求来源铸网址。
 */
export type PairingAccessOrigin = {
  load(): Promise<string | undefined>
  save(value: string | undefined): Promise<void>
}

/**
 * 面板拿到的读写面：保存成功后重新取一次配对网址——新地址要立刻生效，
 * 不能让人再刷新一次页面才知道有没有用。
 */
export type PairingOriginPort = PairingAccessOrigin & { reload(): void }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/** 同源 fetch 的默认实现：裸路径，GET，凭据按浏览器同源默认带上。 */
const sameOriginFetch: SameOriginFetch = path => fetch(path)

/**
 * 取一次 pair-url 并把应答铸成结论。
 *
 * 任何一步不合约定（打不通、非 JSON、形状不对）都归入 `unavailable`，
 * 不向页面抛异常——面板要的是「说明原因」，不是崩溃。
 */
export async function requestPairUrl(fetchLike: SameOriginFetch = sameOriginFetch): Promise<PairUrlOutcome> {
  let response: { status: number; json(): Promise<unknown> }
  try {
    response = await fetchLike(PAIR_URL_PATH)
  } catch (error: unknown) {
    return { ok: false, kind: 'unavailable', detail: messageOf(error) }
  }
  let body: unknown
  try {
    body = await response.json()
  } catch (error: unknown) {
    return { ok: false, kind: 'unavailable', detail: `HTTP ${response.status}：应答不是 JSON（${messageOf(error)}）` }
  }
  if (isRecord(body) && body['error'] === 'mobile-origin-unset') {
    return { ok: false, kind: 'origin-unset', detail: `HTTP ${response.status}` }
  }
  const url = isRecord(body) ? body['url'] : undefined
  if (response.status === 200 && typeof url === 'string' && url !== '') {
    const origin = isRecord(body) && typeof body['origin'] === 'string' && body['origin'] !== ''
      ? body['origin']
      : undefined
    const loopback = isRecord(body) && typeof body['loopback'] === 'boolean' ? body['loopback'] : undefined
    return {
      ok: true,
      url,
      ...(origin === undefined ? {} : { origin }),
      ...(loopback === undefined ? {} : { loopback }),
    }
  }
  return { ok: false, kind: 'unavailable', detail: `HTTP ${response.status}：应答不是约定的形状` }
}

/** 一次「手机访问地址」保存的结论：规范化后的值，或者为什么没存。 */
export type AccessOriginSaveOutcome =
  | { readonly ok: true; readonly value: string | undefined; readonly slug: 'saved' | 'cleared' }
  | { readonly ok: false; readonly kind: 'invalid'; readonly reason: 'syntax' | 'protocol' | 'credentials' }
  | { readonly ok: false; readonly kind: 'save-failed'; readonly detail: string }

/**
 * 校验并保存编辑框里的原文：空串是清除，其余先规范成 origin（协议、
 * 不带路径/账号），再交给宿主写文档。校验失败不碰宿主，原因用代码返回，
 * 由面板按活动语言说。
 */
export async function saveAccessOriginDraft(
  accessOrigin: PairingAccessOrigin,
  raw: string,
): Promise<AccessOriginSaveOutcome> {
  const trimmed = raw.trim()
  let value: string | undefined
  if (trimmed !== '') {
    const normalized = normalizeAccessOrigin(trimmed)
    if (!normalized.ok) {
      return normalized.reason === 'empty'
        ? { ok: false, kind: 'invalid', reason: 'syntax' }
        : { ok: false, kind: 'invalid', reason: normalized.reason }
    }
    value = normalized.origin
  }
  try {
    await accessOrigin.save(value)
  } catch (error: unknown) {
    return { ok: false, kind: 'save-failed', detail: messageOf(error) }
  }
  return { ok: true, value, slug: value === undefined ? 'cleared' : 'saved' }
}

/** 网址 → 二维码图片（PNG data URL）；真件是 qrcode，测试可注入假件。 */
export type PairQrRenderer = (text: string) => Promise<string>

const defaultRenderQr: PairQrRenderer = text => toDataURL(text, { margin: 2, width: 240 })

/** 槽位宿主的窄面：`inject` 等声明，`register` 落座，与主机面板同一张脸。 */
export type PairingSlotHost = {
  inject(key: string, callback: () => (() => void) | Iterable<() => void, void, void>): () => void
  register: SlotCore['register']
}

/** 起好之后交还的东西：状态给组件读，dispose 撤注册、晾着迟到的取回。 */
export type PairingSurface = {
  readonly store: PairingStore
  /** 重新取一次配对网址（保存访问地址之后由面板调用）。 */
  reload(): void
  dispose(): void
}

/** startPairingSurface 的参数：注册面必给，其余都有真件默认。 */
export type PairingSurfaceParams = {
  slots: PairingSlotHost
  /** 右侧边栏的标签类型注册表：手机配对这一类标签页注册在这里。 */
  tabs: RightSidebarTabRegistry
  /** 引导页胶囊的标题，随活动语言走（entry 里传 `() => t('pairing.label')`）。 */
  label: () => string
  /** pair-url 取回；缺省用同源 fetch 打 {@link PAIR_URL_PATH}。 */
  requestPairUrl?: () => Promise<PairUrlOutcome>
  /** 二维码渲染；缺省用 qrcode 画 PNG data URL。 */
  renderQr?: PairQrRenderer
  /**
   * 「手机访问地址」的读写面；缺省（没有设置通道、或老装配）不画编辑区，
   * 面板只负责显示宿主当前铸出的网址。
   */
  accessOrigin?: PairingAccessOrigin
  /** 失败原因的去处；缺省吞掉（面板上会说）。绝不收带令牌的网址。 */
  log?: (message: string) => void
}

/**
 * 注册「手机配对」并取回一次网址。
 *
 * 取回在装配时开始：手机配对是低频设置动作，但一次取回的成本就是一条
 * 已准入的 GET，失败也只是面板上的指引。dispose 之后才落地的应答不改
 * 状态——面板都没了，改给谁看。
 */
export function startPairingSurface(params: PairingSurfaceParams): PairingSurface {
  const store = createPairingStore()
  const requester = params.requestPairUrl ?? (() => requestPairUrl())
  const renderQr = params.renderQr ?? defaultRenderQr
  const log = params.log ?? (() => {})
  let disposed = false

  // dispose 之后落地的状态不再上屏：面板都没了，改给谁看。
  const publish = (next: PairingState): void => {
    if (disposed) return
    store.publish(next)
  }

  const reload = (): void => {
    publish({ kind: 'loading' })
    void load()
  }

  const accessOrigin = params.accessOrigin
  const originPort: PairingOriginPort | undefined = accessOrigin === undefined
    ? undefined
    : {
        load: () => accessOrigin.load(),
        save: value => accessOrigin.save(value),
        reload,
      }

  // 面板体从注入面读到的两样东西：那条状态，和（有时才有的）访问地址读写面。
  const pairingFace = (): PairingPanelFace => {
    if (originPort === undefined) return { pairing: store }
    return { pairing: store, accessOrigin: originPort }
  }
  // 右侧边栏的两段式：先注册标签类型（引导页胶囊由它而来），再把面板体
  // 注册进键控槽，键就是那个类型的 id。左栏行与 main 整页都不再注册。
  const disposeType = params.tabs.register({
    id: PAIRING_TAB_ID,
    kind: PAIRING_TAB_KIND,
    priority: 'extension',
    title: () => params.label(),
    guide: [{
      id: PAIRING_TAB_ID,
      order: PAIRING_GUIDE_ORDER,
      title: () => params.label(),
      icon: PairingGuideIcon,
    }],
  })
  const disposeBody = params.slots.inject('sidebar.right.pane.tab', () => params.slots.register(
    // locale 声明让框架给组件合成 t 座位；store 与访问地址读写面从 inject 递进去。
    {
      name: 'sidebar.right.pane.tab',
      key: PAIRING_TAB_ID,
      locale: NAMESPACE,
      inject: pairingFace,
    },
    PairingPanel,
  ))

  const load = async (): Promise<void> => {
    let outcome: PairUrlOutcome
    try {
      outcome = await requester()
    } catch (error: unknown) {
      // 取回函数自己不该抛，但抛了也不能炸掉装配：按不可达说原因。
      outcome = { ok: false, kind: 'unavailable', detail: messageOf(error) }
    }
    if (outcome.ok) {
      let qrDataUrl: string
      try {
        qrDataUrl = await renderQr(outcome.url)
      } catch (error: unknown) {
        log(`手机配对：二维码画不出来：${messageOf(error)}`)
        publish({ kind: 'unavailable', detail: messageOf(error) })
        return
      }
      publish({
        kind: 'ready',
        url: outcome.url,
        qrDataUrl,
        ...(outcome.origin === undefined ? {} : { origin: outcome.origin }),
        ...(outcome.loopback === undefined ? {} : { loopback: outcome.loopback }),
      })
      return
    }
    // 日志只说原因（HTTP 状态、错误消息），网址与令牌一个字都不出现。
    log(`手机配对：pair-url 取不到（${outcome.kind}）：${outcome.detail}`)
    publish({ kind: outcome.kind, detail: outcome.detail })
  }
  void load()

  return {
    store,
    reload,
    dispose: () => {
      disposed = true
      disposeBody()
      disposeType()
    },
  }
}

/** 面板体从注入面读到的两样东西：状态，和（有时才有的）访问地址读写面。 */
export type PairingPanelFace = {
  readonly pairing: PairingStore
  readonly accessOrigin?: PairingOriginPort
}

/** 组件的 props：注册注入的 store 与访问地址读写面，加框架合成的 t 座位。 */
export type PairingPanelProps = PairingPanelFace & PropsLocale<typeof NAMESPACE>

const urlStyle: CSSProperties = { wordBreak: 'break-all', userSelect: 'all', margin: '8px 0' }
const detailStyle: CSSProperties = { opacity: 0.75, fontSize: '0.9em' }
const inputStyle: CSSProperties = { width: '100%', boxSizing: 'border-box', margin: '4px 0 8px' }

/**
 * 面板体：取回中一句话；就绪画二维码 + 网址（回环地址再点一句「手机到
 * 不了」）；两种失败各自说清原因和下一步。访问地址编辑区跟在任何一种
 * 状态后面都画——配对网址正是它改的，出错时更需要它。所有文案走词典
 * （locales.ts），这里只有结构。
 */
export function PairingPanel(props: PairingPanelProps): ReturnType<typeof createElement> {
  const state = useSyncExternalStore(props.pairing.subscribe, props.pairing.getSnapshot, props.pairing.getSnapshot)
  const t = props.t
  let body: ReturnType<typeof createElement>
  if (state.kind === 'loading') {
    body = createElement(
      'div',
      { 'data-pairing-state': 'loading' },
      createElement('p', { role: 'status' }, t('pairing.loading')),
    )
  } else if (state.kind === 'ready') {
    body = createElement(
      'div',
      { 'data-pairing-state': 'ready' },
      createElement('h2', null, t('pairing.ready.title')),
      createElement(
        'div',
        { 'data-pairing-qr': '' },
        createElement('img', { src: state.qrDataUrl, alt: t('pairing.qr.alt'), width: 240, height: 240 }),
      ),
      createElement('p', null, t('pairing.url.hint')),
      createElement('p', { 'data-pair-url': '', style: urlStyle }, state.url),
      state.loopback === true
        ? createElement('p', { 'data-pairing-loopback': '', style: detailStyle }, t('pairing.ready.loopback', { origin: state.origin ?? '' }))
        : null,
    )
  } else {
    body = createElement(
      'div',
      { 'data-pairing-state': state.kind, 'data-pairing-guidance': '' },
      createElement('h2', null, state.kind === 'origin-unset' ? t('pairing.guidance.originTitle') : t('pairing.guidance.unreachableTitle')),
      createElement('p', null, state.kind === 'origin-unset' ? t('pairing.guidance.origin') : t('pairing.guidance.unreachable')),
      createElement('p', { 'data-pairing-detail': '', style: detailStyle }, t('pairing.guidance.detail', { detail: state.detail })),
    )
  }
  if (props.accessOrigin === undefined) return body
  return createElement(
    'div',
    { 'data-pairing-panel': '' },
    body,
    createElement(PairingOriginEditor, { accessOrigin: props.accessOrigin, t }),
  )
}

type OriginMessage = { readonly tone: 'ok' | 'bad'; readonly text: string }

/**
 * 访问地址编辑区：进面板读当前值，保存（或清空）后立刻重取配对网址。
 * 校验在 {@link saveAccessOriginDraft} 里做，失败不碰宿主文档。
 */
function PairingOriginEditor(
  props: Pick<PairingPanelProps, 't'> & { readonly accessOrigin: PairingOriginPort },
): ReturnType<typeof createElement> {
  const { accessOrigin, t } = props
  const [value, setValue] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<OriginMessage | undefined>(undefined)

  useEffect(() => {
    let live = true
    void accessOrigin.load().then(current => {
      if (!live) return
      setValue(current ?? '')
      setLoaded(true)
    }).catch((error: unknown) => {
      if (!live) return
      setLoaded(true)
      setMessage({ tone: 'bad', text: t('pairing.origin.loadFailed', { detail: messageOf(error) }) })
    })
    return () => { live = false }
    // t 随语言变化，但读值只该发生在挂载（或 port 换人）时：不跟 t 重跑，
    // 否则切语言会把正在输入的草稿重置掉。
  }, [accessOrigin]) // eslint-disable-line react-hooks/exhaustive-deps

  const save = async (): Promise<void> => {
    setBusy(true)
    setMessage(undefined)
    const outcome = await saveAccessOriginDraft(accessOrigin, value)
    setBusy(false)
    if (!outcome.ok) {
      const text = outcome.kind === 'save-failed'
        ? t('pairing.origin.saveFailed', { detail: outcome.detail })
        : t(outcome.reason === 'syntax'
          ? 'pairing.origin.badSyntax'
          : outcome.reason === 'protocol' ? 'pairing.origin.badProtocol' : 'pairing.origin.badCredentials')
      setMessage({ tone: 'bad', text })
      return
    }
    setValue(outcome.value ?? '')
    setMessage({
      tone: 'ok',
      text: outcome.slug === 'cleared'
        ? t('pairing.origin.cleared')
        : t('pairing.origin.saved', { origin: outcome.value ?? '' }),
    })
    accessOrigin.reload()
  }

  return createElement(
    'section',
    { 'data-pairing-origin': '' },
    createElement('h3', null, t('pairing.origin.title')),
    createElement('p', { style: detailStyle }, t('pairing.origin.hint')),
    createElement('input', {
      'data-pairing-origin-input': '',
      type: 'text',
      inputMode: 'url',
      placeholder: t('pairing.origin.placeholder'),
      value,
      disabled: !loaded || busy,
      onChange: (event: ChangeEvent<HTMLInputElement>) => { setValue(event.target.value) },
      style: inputStyle,
    }),
    createElement(
      'button',
      {
        'data-pairing-origin-save': '',
        type: 'button',
        disabled: !loaded || busy,
        onClick: () => { void save() },
      },
      busy ? t('pairing.origin.saving') : t('pairing.origin.save'),
    ),
    message === undefined
      ? null
      : createElement('p', { 'data-pairing-origin-message': message.tone, style: detailStyle }, message.text),
  )
}

/** 引导页胶囊的图形：一台手机，自绘不依赖图标集。 */
export function PairingGuideIcon(props: IconProps): ReturnType<typeof createElement> {
  return createElement(
    'svg',
    {
      width: props.size,
      height: props.size,
      viewBox: '0 0 16 16',
      fill: 'none',
      'aria-hidden': 'true',
      className: props.className,
    },
    createElement('rect', { x: 4.5, y: 1.5, width: 7, height: 13, rx: 1.5, stroke: 'currentColor' }),
    createElement('line', { x1: 7, y1: 12.5, x2: 9, y2: 12.5, stroke: 'currentColor', strokeLinecap: 'round' }),
  )
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
