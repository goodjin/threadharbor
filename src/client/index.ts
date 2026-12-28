/**
 * ThreadHarbor's browser assembly.
 *
 * This used to replace DSH's sidebar and conversation with a surface that spoke
 * to hostd over a WebSocket. That host is gone (migration phase 6): agents run
 * as in-process ACP plugins on the machine serving the page, so their sessions
 * are ordinary DSH sessions and DSH's own sidebar, conversation and model picker
 * already show them correctly — the ACP presets register into the shared model
 * catalog, which is what that picker reads.
 *
 * What lives here now is one panel, registered into DSH's client slots:
 * the host list (this host plus whoever announces on the same-origin channel —
 * 2026-10-11 用户决定只列主机，不再读取或显示会话与项目，DSH 的
 * workspace / session 投影也随之不再从这里读), this host's agent probes,
 * and the host registry whose settings source this panel is. One more
 * session-side surface rides here: a switched-away turn's neutral notice and
 * the automatic jump to the session that took over (handover-card.ts).
 * 手机配对 (pairing-panel.ts) 也从这里起：它 fetch 同源的 pair-url，画出
 * 二维码——没有 mobileOrigin 时给配置指引。2026-12-18 起它不再占左侧栏的
 * 行，而是右侧边栏引导页里的一条胶囊；同批还有三个整页入口（上下文洞察、
 * 插件、自动化任务），都在 right-sidebar-entries.tsx 里注册。
 * 配额胶囊已迁至 @goodjin2/dsh-acp-agent（2026-11-02）。
 *
 * There is no restart control here, and that is not an omission: a restart
 * ordered from this page must travel through the channel that is hung. The
 * host-side plugin drops its own dead connections (registry.ts) and closes the
 * connection of any session whose work is stopped (plugin.ts), so the page's
 * job is to measure and to say what it found.
 */

// DSH 0.2 dropped `@deepseek-ai/dsh-client-runtime`: the client context is now
// the ordinary cordis context, and every plugin entry in DSH's own source says
// exactly this. Naming the 0.1 package here type-checked against an interface
// that no longer ships, which is how a plugin came to depend on a DSH that is
// two generations behind it.
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
// Type-only: pulls in ui-sidebar's SlotMap merge, which is what makes
// `sidebar.panellist` and `main` visible to the registry. Without it both slot
// names read as typos, which is the one thing a registration must never be.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
// Type-only: the renderer contributes `ctx.slots` itself.
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: ui-conversation merges the `uiConversation` service the switched-
// turn notice registers its Chat Definition through, and ui-chat declares the
// `conversation.chat.node` keyed slot that Definition's renderer lands in.
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type { SlotCore, SlotMap } from '@deepseek-ai/dsh-client-ui-slots'
import { openSessionGateway } from '../gateway.ts'
import type { GatewayOpening } from '../gateway.ts'
import type { AgentDescriptor, GatewayResult, SessionGateway } from '../gateway.ts'
import { runSessionProbe } from '../probe.ts'
import type { ProbeOutcome } from '../probe.ts'
import { IDENTITY_STORAGE_KEY } from '../settings-source.ts'
import { registerSessionIdBar } from '../session-id-bar.ts'
import { HOST_ACCESS_ORIGIN_KEY, HOST_REGISTRY_KEY, HOST_STORE_ENTRY_ID } from '@goodjin2/dsh-host-federation'
import { startHostStore } from '../host-store.ts'
import type { HostStoreChannel, HostStoreDeps, StoreOp } from '../host-store.ts'
import { startMobileLayout } from '../mobile-layout.ts'
import { startPairingSurface } from '../pairing-panel.ts'
import { createConnectPanelStore } from '../connect-panel.tsx'
import { legacyKeysPresent, LEGACY_BROWSER_KEYS } from '../legacy-keys.ts'
import { AgentPanel } from '../panel.tsx'
import type { AgentListPort, AgentPanelBusinessProps, ProbeStarter } from '../panel.tsx'
import { NAMESPACE, en, fallbackT, zh } from '../locales.ts'
import type { ClientLocaleKey, RuntimeT } from '../locales.ts'
import { forkSidebarEnabled, registerForkSidebar } from '../sidebar-fork/register.ts'
import { apply as applySessionTree } from '../sidebar-fork/session-tree/register.ts'
import type { Context as SessionTreeContext } from '@deepseek-ai/cordis'
import type { ForkShortcutRow, ForkSidebarFace, ForkSlotEntry, ForkSlotHost, ForkSlotReads, ForkSnapshot } from '../sidebar-fork/register.ts'
import { registerRightSidebarEntries } from '../right-sidebar-entries.tsx'
import type { RightSidebarEntrySlots, RightSidebarTabRegistry } from '../right-sidebar-entries.tsx'

/** Required browser services. The remote namespace is the gateway's whole door
 *  to the host: without declaring it here, the context refuses every read of it
 *  with 「cannot get property without inject」, and the panel reports the host
 *  as having no remote services at all. `remote.settings` is declared the same
 *  way and for the same reason — the settings channel this panel's registry and
 *  default identity persist through — and declaring it also makes activation
 *  WAIT until api-remotes has mounted that namespace asynchronously, so the
 *  store never comes up memory-only merely for having applied too early.
 *  `uiConversation` and `uiWorkspace` feed the switched-turn notice: the
 *  conversation events register its Chat Definition, the workspace service is
 *  the stock jump-to-session action. `sessions` is the session object layer:
 *  the switch's progress reads the new session's first page through it, so
 *  the panel swaps onto content that is already there. `locale` is the
 *  dictionary registry: this entry registers its namespaces there and the
 *  slot registrations hand the framework-synthesized `t` seat to the
 *  surfaces whose copy they carry. */
/**
 * `remote.session` 的来由不是本面板自己要用它：输入框模型入口的占用者在渲染
 * 时调 `models.directoryFor(sessionId)`，而 cordis 把服务内部用的上下文换成
 * 调用方这份（traceable：side effects bind to caller）。ModelDirectoryResolver
 * 声明的 inject 是 ['sessions','remote','remote.session']，那些读因此落在本入口
 * 头上——少声明一个，真实页面会在占用者里炸（cannot get property
 * "remote.session" without inject），而官方那几处用到它的入口全都声明了它。
 * `remote.workspaceFiles`：会话区读文本正文走 `workspaceFiles.read`。
 * 不声明的话，这一读会抛 cannot get property。
 * `layout`：侧栏外壳 fork 要经它收起/展开列、切主面板（官方 ui-sidebar 同样
 * 声明）。ui-layout 是框架自身那一列的主人，一定在图上。
 * 会话树浏览器（复制改造的官方 ui-workspace）另需这几项，缺一项运行时会
 * 在浏览器注册处抛错（safeRegister 会接住并只记一行日志，列表就空了）：
 * - `workspaces`：工作区/会话对象层，浏览器的目录流、置顶归档、打开会话全
 *   走它（官方 ui-workspace 声明了它）；
 * - `shortcuts`：浏览器读 `ctx.shortcuts.catalog` 渲染 ⌘K/⌘O 等按键提示；
 * - `contextMenus`：工作区菜单与会话菜单的贡献注册（target 为 'workspace'
 *   等官方目标种类，官方 ui-workspace 声明了它）；
 * - `remoteAccess`：按工作区 id 探测 `workspace/rename` 等能力，决定菜单项
 *   画不画（官方 ui-workspace 声明了它）；
 * - `remote.directoryPicker`：工作区目录选择流程的命名空间。复制件不自己构造
 *   导航服务（导航走官方 `uiWorkspace`），这条声明与官方 ui-workspace 保持一致：
 *   目录流占用者与选择器在渲染期的读取会按 traceable 落到本入口头上；
 * - `uiSession` 与 `uiSession.sessionStatus`：复制件的会话行与子行经根标准钩子
 *   读会话状态，读取同样按 traceable 落在本入口头上（官方 ui-workspace 也
 *   声明了它们）；
 * - `uiWorkspace`：会话树发起的导航（打开 / 新建 / 取消归档）全部走官方这个
 *   服务，复制件不构造第二个实例——主区按 main-view 引用计数判定当前会话，
 *   第二个实例会让任何点击都切不过去（设计 §4.4 C7，2026-12-23 现场）。
 */
export const inject = ['slots', 'layout', 'remote', 'remote.settings', 'remote.session', 'remote.workspaceFiles', 'remote.directoryPicker', 'uiConversation', 'uiWorkspace', 'sessions', 'workspaces', 'shortcuts', 'contextMenus', 'remoteAccess', 'uiSession', 'uiSession.sessionStatus', 'locale']

// The panel's pieces are one published surface: the verify-build step reads
// every export under src/client and requires it in the built artifact, and a
// name that only tests import would silently drop out of the bundle.

/**
 * The settings section's id. The cross-host roll-up it used to be named after
 * is gone (2026-12-11); what stays is the hosts section — connection, legacy
 * cleanup and this machine's agents.
 */
const PANEL_ID = 'threadharbor-hosts'
/** Row order in the global panel list; above 100 sits below DSH's own rows. */
const PANEL_ORDER = 100

/** One effect's worth of cleanup, as the slot host accepts it. */
type SlotEffect = (() => void) | Iterable<() => void, void, void>

/**
 * The narrow slot face this panel registers through: `inject` to wait for a
 * slot's declaration, `register` to land in it. The real `ctx.slots` satisfies
 * this structurally, and the mount tests stand one up over the real SlotCore —
 * which is what makes a wrong slot name, kind, or key a failing test instead
 * of a silently blank page.
 */
export type PanelSlotHost = {
  inject(key: keyof SlotMap & string, callback: () => SlotEffect): () => void
  register: SlotCore['register']
}

/** The settings dialog declares its slots in packages this one does not reference. */
type SettingsSlotHost = {
  inject(key: string, callback: () => SlotEffect): () => void
  register(options: {
    name: string
    id?: string
    order?: number
    label?: () => string
    locale?: string
    inject?: () => unknown
  }, component: unknown): () => void
}

/** What apply() needs from the page's context, no more. */
export type ClientPanelContext = {
  logger(name: string): { info(message: string): void; warn(message: string): void }
  effect(callback: () => unknown, name?: string): unknown
  /** Any service name; absent names and absent services both read as undefined. */
  get(name: string): unknown
  slots: PanelSlotHost
  /**
   * Wait for an optional service and run inside its child context. Cordis
   * supplies this; a narrow test context may not, and the wiring then tries
   * one immediate read instead.
   */
  inject?(deps: readonly string[], callback: (child: unknown) => void): unknown
}

/**
 * Register the panel: the sidebar row and the main body it opens, sharing one
 * panel id.
 *
 * Both registrations go through `inject`, which waits for the slot's
 * declaration instead of registering into a slot that may not exist yet —
 * `slots.inject` runs the callback synchronously once ui-layout and ui-sidebar
 * have declared their seats. This is the path a previous mount skipped, and
 * the panel came up blank on every load.
 * @param slots - the page's slot registry face.
 * @param face - what the panel body reads.
 * @param label - the sidebar row's label, re-read per render so it follows the
 * active locale without re-registering (SlotLabel's thunk form).
 */
export function registerPanelSlots(slots: PanelSlotHost, face: AgentPanelBusinessProps, label: () => string): void {
  // The hosts surface lives in the settings dialog as one section (its sidebar
  // row and main-panel seat are gone): `settings.section` is the list the
  // dialog's rail renders from, and `inject` hands the section its business
  // face. `locale` keeps the framework-synthesized `t` seat flowing.
  const settingsSlots = slots as unknown as SettingsSlotHost
  settingsSlots.inject('settings.section', () => settingsSlots.register(
    { name: 'settings.section', id: PANEL_ID, order: PANEL_ORDER, label, locale: NAMESPACE, inject: () => face },
    AgentPanel,
  ))
}

/**
 * The agent list as one port over the gateway: a snapshot for the first paint,
 * and a reload that asks the host's model catalog again.
 *
 * The gateway is opened per reload, not once at mount: the host's remote
 * services are provided by other client packages that may still be arriving
 * when this module applies, and a gateway captured too early would report the
 * host as missing services it actually has. A missing read retries a few times
 * across a short window before it gives up and names what is missing.
 * @param openGateway - opens the gateway now, against the current graph.
 * @param delay - waits between retries; injected so tests stay instant.
 * @param t - reads the failure copy in the active language; absent (tests,
 * no locale service) it falls back to the dictionary's source text.
 * @returns the port the panel renders from.
 */
export function agentListPort(
  openGateway: () => GatewayOpening,
  delay: (ms: number) => Promise<void> = ms => new Promise(resolve => { setTimeout(resolve, ms) }),
  t?: RuntimeT,
): AgentListPort {
  const say = t ?? fallbackT
  let agents: readonly AgentDescriptor[] = []
  const read = async (): Promise<GatewayResult<readonly AgentDescriptor[]>> => {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const opening = openGateway()
        const list = opening.gateway?.listAgents ?? opening.listAgents
        if (list !== undefined) return await list()
      } catch {
        // A context that has not granted the namespace yet throws on read;
        // that is "not yet", not "never" — retry.
      }
      await delay(1500)
    }
    try {
      const opening = openGateway()
      const list = opening.gateway?.listAgents ?? opening.listAgents
      if (list !== undefined) return await list()
      return {
        ok: false as const,
        error: { code: 'gateway/missing', message: say('panel.gateway.missing', { missing: opening.missing.join(say('panel.facts.onlineIdsSeparator')) }) },
      }
    } catch (error) {
      return {
        ok: false as const,
        error: { code: 'gateway/missing', message: say('panel.gateway.notReady', { error: String(error) }) },
      }
    }
  }
  return {
    current: () => agents,
    reload: async () => {
      const result = await read()
      if (result.ok) agents = result.value
      return result
    },
  }
}

/**
 * The probe as the panel triggers it: one preset id in, one outcome out.
 * The gateway is opened at click time for the same reason the list is: what
 * the host provides may settle after mount.
 * @param openGateway - opens the gateway now, against the current graph.
 * @param t - reads the failure copy in the active language; absent (tests,
 * no locale service) it falls back to the dictionary's source text.
 * @returns the starter the panel rows call.
 */
export function panelProbe(openGateway: () => GatewayOpening, t?: RuntimeT): ProbeStarter {
  const say = t ?? fallbackT
  return presetId => {
    let opening: GatewayOpening
    try {
      opening = openGateway()
    } catch (error) {
      return Promise.resolve({ verdict: { kind: 'unreachable', reason: say('panel.gateway.notReady', { error: String(error) }) } })
    }
    return opening.gateway === undefined
      ? Promise.resolve({ verdict: { kind: 'unreachable', reason: say('panel.gateway.missing', { missing: opening.missing.join(say('panel.facts.onlineIdsSeparator')) }) } })
      : runSessionProbe(opening.gateway, presetId)
  }
}

/**
 * Register the panel: the sidebar row and the main body it opens, sharing one
 * panel id.
 *
 * Every dependency is real by the time this runs: `ctx.slots` comes from the
 * renderer, and both slot declarations come from ui-layout and ui-sidebar —
 * `slots.inject` waits for the declaration instead of registering into a
 * slot that may not exist yet, which is the failure mode that killed the
 * previous mount of this panel.
 *
 * What this page cannot have is said, not hidden: if the host's remote
 * namespaces are missing, the panel still mounts and says what is missing.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  try {
    applyToClientPanel(ctx)
  } catch (error) {
    // 入口绝不把异常抛出去（激活预检的判据）：一个服务没就位、一个被拒的
    // 服务读取，只该让这片界面缺席，不能把整条 entry 标成 failed——那在
    // 宿主里等于「整个浏览器半边没装上」。日志本身也包在兜底里：沙箱渲染器
    // 可能连 console 都没有。
    try {
      console.warn(`threadharbor: client entry degraded — ${error instanceof Error ? error.message : String(error)}`)
    } catch {
      // 没有 console 的沙箱：静默降级，激活面照常存活。
    }
  }
}

/**
 * Run one registration, isolating its failure from the rest of apply.
 *
 * A registration that throws (a slot nobody declared, a service that arrived
 * shaped differently than expected, a stripped harness) must not take the
 * whole plugin down with it: the other surfaces mount, and this one says in
 * the log what it could not do. `ctx.effect` already isolates the
 * effect-wrapped registrations; these are the ones called directly.
 */
function safeRegister(
  label: string,
  fn: () => void,
  log: (message: string) => void,
): void {
  try {
    fn()
  } catch (error: unknown) {
    log(`threadharbor: ${label} unavailable — ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** The same wiring, typed by the narrow face the panel actually uses. */
function applyToClientPanel(ctx: ClientPanelContext): void {
  const log = ctx.logger('threadharbor-client')
  // The dictionaries this plugin owns register with the host's locale service;
  // the slot registrations (progress layer, handover card) declare the
  // namespace, and the framework synthesizes their typed `t` seat from it.
  // The sidebar row's label re-reads through a bound `t` so it follows the
  // active language without re-registering. A missing service degrades to one
  // log line and the dictionaries' source text — the surfaces keep working.
  const locale = localeFaceOf(ctx)
  if (locale === undefined) {
    log.warn('locale service unavailable — copy renders in the dictionary source language; progress bar, handover card and panel label keep working')
  } else {
    ctx.effect(() => locale.register(NAMESPACE, { zh, en }), 'threadharbor: locale dictionary')
  }
  // The runtime layer's copy (port failures) reads through this same seat: it
  // threads into the ports below, so a live bind follows the active language,
  // and the fallback reads the dictionary's source text so the ports work
  // unchanged without a locale service.
  const t: RuntimeT = locale?.bind(NAMESPACE) ?? fallbackT
  // 手机窄屏：侧栏展开时改浮层 + 遮罩（DSH 默认会把它挤进主列），点遮罩
  // 或侧栏导航后自动收起；桌面宽度下这段样式与监听都不生效。
  ctx.effect(() => startMobileLayout({ log: message => { log.warn(message) } }).dispose, 'threadharbor: mobile layout')
  // 会话区文件、浏览器和终端由 @goodjin2/dsh-chat-area 提供独立工具视图。
  // 旧右侧栏覆盖插件已于 2026-11-04 退役；这里不改动宿主右侧栏布局。
  // 本机身份与旧键清理都跟着本机的设置走（2026-10-12 用户要求：名单当然
  // 应该跟着本机的设置走）：都走同一条设置通道，浏览器用 Tailscale 地址
  // 打开时也一样。没有通道时旧键读为空、旧数据清理节不显示（§11.1：用户
  // 看不到就不打扰）。
  const hostStoreDepsResult = hostStoreDeps(ctx, message => { log.warn(message) })
  const hostStore = startHostStore(hostStoreDepsResult.deps, t)
  // Another tab of this host writing the document says so on the settings
  // channel; re-read so this tab's names follow.
  ctx.effect(() => settingsInvalidation(ctx, () => { hostStore.refresh() }), 'threadharbor: host storage invalidation')
  // Self-report where settings actually stand once the first read settled.
  void hostStore.settled().then(() => {
    log.info(`host store posture: ${JSON.stringify(hostStore.posture())}`)
  })

  // Provider/model visibility: the choice rides the same machine-backed
  // document as the host registry, and the pickers read it through a filter
  // over the shared model-directory service. Every provider group is covered
  // (ACP presets and built-in providers alike); the official Settings →
  // Models page is not filtered, so the keys there stay reachable. The
  // filter waits for that service (`ctx.inject`) so it cannot patch a
  // service that has not arrived yet — and re-applies if the service is ever
  // replaced.
  const openGateway = (): GatewayOpening => openSessionGateway(ctx)
  // A mount-time read, purely for the self-report: what the host provides may
  // settle later, so absence here is a log line, never a functional gate.
  const mountOpening = openGateway()
  if (mountOpening.gateway === undefined) {
    log.warn(`probe unavailable at mount: missing host services [${mountOpening.missing.join(', ')}] — the panel mounts, opens the gateway per use, and says so on screen`)
  }
  // 连接页与旧数据清理共用的 store（§8、§11.1）：三条本机同源接口走真 fetch
  // （central-client），旧键读法合并设置槽（hostStore.storage）与浏览器
  // （localStorage 的 threadharbor.sidebarTree）。三条接口 404/坏形状时
  // store 进 unavailable 态，连接页显示降级说明、清理口禁用，不崩。
  const readDocumentForLegacy = async (): Promise<Record<string, string> | undefined> => {
    // hostStore.storage 是 Web Storage 面：getItem 读单键。整份文档由
    // host-store 的镜像维护；这里只取旧键涉及的那些。
    const out: Record<string, string> = {}
    for (const key of ['dsh.host.registry', 'dsh.host.identity', 'dsh.host.self', 'dsh.tailscale.peers', 'dsh.tailscale.refresh', 'dsh.tailscale.refreshed', 'dsh.tailscale.error']) {
      const value = hostStore.storage.getItem(key)
      if (value !== null) out[key] = value
    }
    return out
  }
  const readLegacyKeysForLegacy = async (): Promise<readonly string[]> => {
    const document = await readDocumentForLegacy()
    const browser = {
      getItem: (key: string): string | null => {
        try { return window.localStorage.getItem(key) } catch { return null }
      },
    }
    return legacyKeysPresent(document, browser)
  }
  const connect = createConnectPanelStore({
    readLegacyKeys: readLegacyKeysForLegacy,
  })
  ctx.effect(() => () => { connect.dispose() }, 'threadharbor: connect panel store')
  const face: AgentPanelBusinessProps = {
    connect,
    agents: agentListPort(openGateway, undefined, t),
    probe: panelProbe(openGateway, t),
  }
  safeRegister('panel slots', () => registerPanelSlots(ctx.slots, face, () => t('panel.label')), message => log.warn(message))

  // 侧栏整列替换的第一步（设计文档 §7）：官方外壳 fork 进场，占同名槽
  // `sidebar`（八个洞同名同 kind，另加官方 0.3.0 的两个面板图标/角标工厂）
  // 与 `shell.leading`，注入面照官方接。
  // 官方那一行由本包 bundle 补丁 `disabled: true` 关掉；本步只做到「注册进来、
  // 编译与构建通过」，主机行、连接页、删除旧注册都是后面两步（所以旧的主机
  // 面板/跨机会树/HostSwitcher 注册原样留着）。
  // 回滚开关默认开：`threadharbor.sidebarFork` = `off` 时这里什么都不注册，
  // 再去掉覆盖层的 disabled 即回到官方列（§7.4：两步都要做，只做一步会撞
  // 「同槽重复注册」）。
  if (forkSidebarEnabled()) {
    safeRegister('sidebar fork', () => {
      const fork = registerForkSidebar(ctx.slots as unknown as ForkSlotHost, forkSidebarFace(ctx, log))
      ctx.effect(() => () => { fork.dispose() }, 'threadharbor: sidebar fork')
    }, message => log.warn(message))
    // 会话树浏览器（设计文档 §2.1）：外壳声明自有孔 `threadharbor
    // .sidebar.sessionTree`（在 SIDEBAR_FORK_CHILDREN 里），官方列表条目
    // 因此永不注册；这里把复制改造的官方浏览器挂进那个孔。开关 off 时外壳、
    // 孔、复制件一起不注册（§7.4）。
    safeRegister('session tree browser', () => { applySessionTree(ctx as unknown as SessionTreeContext) }, message => log.warn(message))
  } else {
    log.info('sidebar fork: off — the official ui-sidebar keeps the column')
  }

  // 输入框上的模型名：给外部 agent 的模型加一个 agent 前缀，好让选了谁在回答
  // 一眼看得见。2026-10-20 改法：不再替换整个「模型座位」，只占官方在
  // 0.2.1-rc.2 声明的标签子座位——子座位由官方声明，inject 等它出现，顺序无关；
  // 座位本身仍是官方那份渲染（菜单、搜索、强度选择都还是官方的），我们那份
  // 0.2.0 时代的拷贝（composer-model-select.tsx）随之删掉。
  //
  // 开关 threadharbor.modelSeat=off 时不注册，原生标签照常。
  //
  // `ctx.slots` 的 register 是按座位种类分派的一组泛型重载，本地那套手写的结构
  // 接口表达不了它（种类条件类型在泛型下摊不开），所以这里按调用方给的最小接
  // 口投影一次——和下面 registerSessionIdBar 同一处境，不是这一行特有的将就。
  const seatHost = ctx.slots as never
  // 会话头工具行：会话编号 + 复制按钮（会话作用域槽位，inject 首参即编号）。
  safeRegister('session id bar', () => registerSessionIdBar(seatHost), message => log.warn(message))

  // 右侧边栏的四个入口（2026-12-18）：手机配对画在右侧边栏里，另外三个
  // （上下文洞察、插件、自动化任务）打开主内容区的整页。四个都靠宿主的
  // 标签类型注册表，所以那一项必须在场才能注册；它不在场时这四个入口整块
  // 缺席，界面其余部分照旧——这一项不进入口的 inject 名单，免得它缺席时
  // 整个浏览器半边都起不来。
  const pairingChannel = hostStoreDepsResult.channel
  const startRightSidebar = (tabs: RightSidebarTabRegistry): void => {
    // 三个整页入口：引导页胶囊 → 右侧边栏里的一次性页面 → 主内容区的整页。
    safeRegister('right sidebar entries', () => {
      const layout = readService(ctx, 'layout') as { selectPanel?: (id: string) => void } | undefined
      const dispose = registerRightSidebarEntries({
        slots: ctx.slots as unknown as RightSidebarEntrySlots,
        sidebarRightTabs: tabs,
        selectPanel: id => { layout?.selectPanel?.(id) },
        log: message => { log.warn(message) },
        t,
      })
      ctx.effect(() => dispose, 'threadharbor: right sidebar entries')
    }, message => log.warn(message))

    // 手机配对：数据只有一条同源 GET（pair-url）。带令牌的网址只进面板状态、
    // 只画在这台已准入会话的屏幕上——log 只收失败原因，一个字都不提网址。
    // 「手机访问地址」存进同一份机器文档：宿主铸配对网址时优先读它。没有
    // 设置通道时不给这条编辑区——存了也落不到机器上，宁可不说。
    let pairing: ReturnType<typeof startPairingSurface> | undefined
    safeRegister('pairing surface', () => {
      pairing = startPairingSurface({
        slots: ctx.slots,
        tabs,
        label: () => t('pairing.label'),
        ...(pairingChannel === undefined
          ? {}
          : {
              accessOrigin: {
                async load() {
                  const doc = await pairingChannel.loadDocument()
                  return doc?.[HOST_ACCESS_ORIGIN_KEY]
                },
                async save(value: string | undefined) {
                  const doc = await pairingChannel.loadDocument()
                  const existing = doc?.[HOST_ACCESS_ORIGIN_KEY]
                  // 值没变就不写：设置服务的 unset 打在不存在的数据上会报错，
                  // 而用户这次什么也没改。
                  if (value === undefined) {
                    if (existing === undefined) return
                    await pairingChannel.mutateDocument([{ kind: 'unset', key: HOST_ACCESS_ORIGIN_KEY }])
                  } else {
                    if (existing === value) return
                    await pairingChannel.mutateDocument([{ kind: 'set', key: HOST_ACCESS_ORIGIN_KEY, value }])
                  }
                  // 宿主铸配对网址时读这份文档：立刻重读一次，新地址不必等
                  // 下一轮慢轮询。
                  hostStore.refresh()
                },
              },
            }),
        log: message => { log.warn(message) },
      })
    }, message => log.warn(message))
    if (pairing !== undefined) {
      ctx.effect(() => () => { pairing?.dispose() }, 'threadharbor: pairing surface')
    }
  }

  const registry = rightSidebarTabsOf(ctx)
  if (registry !== undefined) {
    startRightSidebar(registry)
  } else if (typeof ctx.inject === 'function') {
    // 注册表还没到：等它，而不是让这四个入口永远缺席。
    ctx.inject(['sidebarRightTabs'], child => {
      const late = rightSidebarTabsOf(child as { get(name: string): unknown })
      if (late === undefined) return
      startRightSidebar(late)
    })
    log.info('right sidebar entries: the tab-type registry is not here yet — the four entries register when it arrives')
  } else {
    log.warn('right sidebar entries: no tab-type registry — the four guide entries stay absent')
  }

  // Self-report at mount. This panel is easy to mistake for a plugin that
  // never loaded; these lines are how anyone can tell the difference.
  log.info(`panel registered: id=${PANEL_ID}, slots=settings.section, order=${PANEL_ORDER}`)
  log.info(`probe gateway: ${mountOpening.gateway === undefined ? `not open at mount (missing ${mountOpening.missing.join(', ')}); retried per use` : 'open'}`)
}

/**
 * The services the forked sidebar shell reads, taken off the page's context
 * (design doc §7.2: the inject callbacks follow the official wiring).
 *
 * `layout` is the column's own service — the toggle and main-panel selection.
 * `uiWorkspace` owns the New Session action (the official wiring; the fork's
 * shell itself draws no such control). `shortcuts.catalog` supplies key
 * hints; it is read optionally (an absent service means the controls render
 * without hints, which upstream already handles) so a composition without the
 * shortcuts package never keeps this whole client half from applying.
 * `sidebar.panellist` is read through the slot core, so the panel rows follow
 * registrations, and `sidebar.panellist.actions` the same way: while it has
 * registrations (the host's entry-customization rows), the shell shows the
 * panel list's More menu. The locale service re-reads label thunks on a
 * language switch.
 * @param ctx - the browser plugin context.
 * @param log - where the fork reports what it registered.
 * @returns the face `registerForkSidebar` hands to the shell.
 */
function forkSidebarFace(ctx: ClientPanelContext, log: { info(message: string): void; warn(message: string): void }): ForkSidebarFace {
  const layout = readService(ctx, 'layout') as { toggleSidebar?: () => void; selectPanel?: (id: string) => void } | undefined
  const workspaceNavigation = readService(ctx, 'uiWorkspace') as { openSession?: (id: string) => void; startSession?: (workspaceId?: string) => void } | undefined
  const analytics = readService(ctx, 'productAnalytics') as { track?: (name: string, props?: Record<string, unknown>) => void } | undefined
  const slotCore = ctx.slots as unknown as {
    entriesOfSlot?(key: string): readonly ForkSlotEntry[]
    subscribe?(key: string, listener: () => void): () => void
  }
  const slotReads = (key: string): ForkSlotReads => ({
    entries: () => slotCore.entriesOfSlot?.(key) ?? [],
    subscribe: listener => slotCore.subscribe === undefined ? () => {} : slotCore.subscribe(key, listener),
  })
  // Read now, and again once the optional service mounts: the shell's inject
  // face re-reads this getter whenever it is bound, so a late-arriving catalog
  // still reaches the controls.
  let shortcutCatalog: ForkSnapshot<readonly ForkShortcutRow[]> | undefined
  const readShortcuts = (cursor: { get(name: string): unknown }): void => {
    const service = readService(cursor, 'shortcuts')
    const catalog = propertyOf(service, 'catalog')
    shortcutCatalog = isRecord(catalog) && isFunction(catalog['getSnapshot']) && isFunction(catalog['subscribe'])
      ? catalog as unknown as ForkSnapshot<readonly ForkShortcutRow[]>
      : undefined
  }
  readShortcuts(ctx)
  const localeSubscribe = localeSubscribeOf(ctx)
  if (typeof ctx.inject === 'function') {
    ctx.inject(['shortcuts'], child => { readShortcuts(child as { get(name: string): unknown }) })
  }
  return {
    workspaceNavigation: workspaceNavigation === undefined ? undefined : {
      openBot: id => { workspaceNavigation.openSession?.(id) },
      startSession: workspaceId => { workspaceNavigation.startSession?.(workspaceId) },
    },
    layout: {
      toggleSidebar: () => { layout?.toggleSidebar?.() },
      selectPanel: id => { layout?.selectPanel?.(id) },
    },
    get shortcutCatalog(): ForkSnapshot<readonly ForkShortcutRow[]> | undefined { return shortcutCatalog },
    panellist: {
      entries: () => slotCore.entriesOfSlot?.('sidebar.panellist') ?? [],
      subscribe: listener => slotCore.subscribe === undefined ? () => {} : slotCore.subscribe('sidebar.panellist', listener),
    },
    panellistActions: slotReads('sidebar.panellist.actions'),
    locale: localeSubscribe === undefined ? undefined : { subscribe: localeSubscribe },
    analytics: analytics === undefined ? undefined : {
      track: (name, props) => { analytics.track?.(name, props) },
    },
    log: message => { log.info(message) },
  }
}

/**
 * The right Sidebar's tab-type registry, when the host's right Sidebar is
 * mounted. Absent means this plugin cannot contribute guide entries.
 * @param ctx - a context that can read services by name.
 * @returns the registry face, or undefined when it is not there.
 */
function rightSidebarTabsOf(ctx: { get(name: string): unknown }): RightSidebarTabRegistry | undefined {
  const service = readService(ctx, 'sidebarRightTabs')
  if (!isRecord(service)) return undefined
  const register = propertyOf(service, 'register')
  return typeof register === 'function' ? service as unknown as RightSidebarTabRegistry : undefined
}

/** The locale service's revision notification, when the service offers one. */
function localeSubscribeOf(ctx: ClientPanelContext): ((listener: () => void) => unknown) | undefined {
  const service = readService(ctx, 'locale')
  const subscribe = propertyOf(service, 'subscribe')
  return isFunction(subscribe) ? (listener => subscribe.call(service, listener)) : undefined
}

/** Whatever `ctx.get(name)` yields, without ever throwing or inventing one. */
function readService(ctx: { get(name: string): unknown }, name: string): unknown {
  try {
    // Cordis permits optional reads through get(). Falling back to ctx[name]
    // when absent throws for undeclared services and drops the whole sidebar.
    return ctx.get(name)
  } catch {
    return undefined
  }
}

/**
 * The locale service, narrowed to the two calls this entry makes.
 *
 * `register` puts this plugin's dictionaries into the host's locale registry
 * (both shipped languages, or the registration is refused); `bind` returns the
 * translate function registration-time text reads through.
 */
type LocaleFace = {
  register(ns: string, dictionaries: { zh: Record<string, string>; en: Record<string, string> }): unknown
  bind(ns: string): (key: string, params?: Record<string, unknown>) => string
}

/** Read the locale service, or say it is not there. */
function localeFaceOf(ctx: ClientPanelContext): LocaleFace | undefined {
  const service = readService(ctx, 'locale')
  if (!isRecord(service)) return undefined
  const { register, bind } = service as Record<string, unknown>
  if (typeof register !== 'function' || typeof bind !== 'function') return undefined
  return service as LocaleFace
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const isFunction = (value: unknown): value is (...args: unknown[]) => unknown =>
  typeof value === 'function'

/** A property read that survives a context proxy refusing an undeclared path. */
function propertyOf(holder: unknown, name: string): unknown {
  if (!isRecord(holder)) return undefined
  try {
    return holder[name]
  } catch {
    return undefined
  }
}

/** A named method of a holder, bound to it — detached calls die on `this`. */
function boundMethod(holder: unknown, name: string): ((...args: unknown[]) => unknown) | undefined {
  const value = propertyOf(holder, name)
  return isFunction(value) ? value.bind(holder) : undefined
}

/** Whether a value is a plain record whose every value is a string. */
function stringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined
  for (const entry of Object.values(value)) {
    if (typeof entry !== 'string') return undefined
  }
  return value as Record<string, string>
}

/** The registry entry id a stored list entry merges by. */
function hostIdOfEntry(entry: unknown): string | undefined {
  if (!isRecord(entry)) return undefined
  const hostId = entry['hostId']
  return typeof hostId === 'string' ? hostId : undefined
}

/** The localStorage the data used to live in, read-only and failure-tolerant. */
function legacyBrowserStorage(): { getItem(key: string): string | null } {
  return {
    getItem: key => {
      try {
        return window.localStorage.getItem(key)
      } catch {
        return null
      }
    },
  }
}

/**
 * The settings-channel face the host-backed storage drives, read off the
 * context structurally: `remote.$host` for the loopback fact, and the
 * `remote.settings` namespace for the document reads and per-key edits. Both
 * methods are bound before use — a method called detached from its namespace
 * dies on `this`, which is how a whole page once went down.
 */
function hostStoreDeps(ctx: ClientPanelContext, log: (message: string) => void): { channel: HostStoreChannel | undefined; deps: HostStoreDeps } {
  const remote = readService(ctx, 'remote')
  const host = propertyOf(remote, '$host')
  const loopback = isRecord(host) && host['isLoopback'] === true
  const settingsNamespace = propertyOf(remote, 'settings')
  const describe = boundMethod(settingsNamespace, 'describe')
  const mutate = boundMethod(settingsNamespace, 'mutate')
  const channel: HostStoreChannel | undefined = describe !== undefined && mutate !== undefined
    ? {
        // The remote channel wraps results as { ok, value }; the value is
        // either the bare descriptor list (what the settings service returns)
        // or a view wrapping it under `namespaces`. Accept both shapes.
        async loadDocument() {
          const described: unknown = await describe()
          const answered = isRecord(described) && typeof described['ok'] === 'boolean' ? described['value'] : described
          const namespaces = Array.isArray(answered)
            ? answered as unknown[]
            : isRecord(answered) && Array.isArray(answered['namespaces'])
              ? answered['namespaces'] as unknown[]
              : []
          const view = namespaces.find(entry => isRecord(entry) && entry['ns'] === HOST_STORE_ENTRY_ID)
          if (!isRecord(view)) return undefined
          const data = isRecord(view['value']) ? view['value']['data'] : undefined
          return stringRecord(data)
        },
        // A refused write must read as a failure here, or the storage would
        // believe a key landed that the machine never accepted.
        async mutateDocument(ops: readonly StoreOp[]) {
          const response: unknown = await mutate(HOST_STORE_ENTRY_ID, ops.map(op => op.kind === 'set'
            ? { op: 'set', path: ['data', op.key], value: op.value }
            : { op: 'unset', path: ['data', op.key] }), undefined)
          const answered = isRecord(response) && typeof response['ok'] === 'boolean' ? response : undefined
          if (answered !== undefined && !answered.ok) {
            const error = isRecord(answered['error']) ? answered['error'] : undefined
            const detail = isRecord(error) && typeof error['message'] === 'string' ? error['message'] : 'settings channel refused the write'
            throw new Error(detail)
          }
        },
      }
    : undefined
  if (loopback && channel === undefined) {
    log('host store: this page is on the serving machine but remote.settings is missing — the registry cannot persist')
  }
  return {
    channel,
    deps: {
      loopback: () => loopback,
      channel,
      listKeys: [{ key: HOST_REGISTRY_KEY, idOf: hostIdOfEntry }],
      migrateFrom: legacyBrowserStorage(),
      migrateKeys: [HOST_REGISTRY_KEY, IDENTITY_STORAGE_KEY],
      log,
    },
  }
}

/** Re-read the host storage when this document changes elsewhere (another tab). */
function settingsInvalidation(ctx: ClientPanelContext, refresh: () => void): () => void {
  const remote = readService(ctx, 'remote')
  const $on = boundMethod(remote, '$on')
  if ($on === undefined) return () => {}
  return $on('settings/document-updated', (...args: unknown[]) => {
    if (args[0] === HOST_STORE_ENTRY_ID) refresh()
  }) as () => void
}
