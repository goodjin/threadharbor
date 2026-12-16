/**
 * 这份插件的用户可见文案，走 DSH 的 locale 字典。
 *
 * `verify-client-ui-i18n`（宿主仓库的检查，本插件以同一标准自检）只允许字典
 * 文件持有成品文案：界面代码一律通过 `t` 读这里的键。zh 与 en 都必须齐——
 * 注册时两个语言一起交给 `ctx.locale.register`，缺一边就注册不上。
 *
 * 占位符用 `{name}` 形式，调用侧以 `t(key, { name })` 传值；两种语言必须
 * 用同样一组占位符，否则切语言会渲染出残句。
 *
 * `panel.*` 是面板本体的文案（panel.tsx / verdict.ts 读）。SSH 自动部署、
 * Tailscale 发现、跨机会话树、主机切换器与跨机连接读取的文案随旧能力一起
 * 删除（2026-12-11 多主机改中心转发方案），字典不留无主键。
 *
 * 其中还有一批「运行时层」的键（panel.gateway.* 的报错，以及 reach /
 * host-store / rollup-section 的提示）：它们产自入口接线（client/index.ts）
 * 与各端口模块，不经过 JSX，`verify-client-ui-i18n` 的属性赋值规则只扫
 * .tsx、看不见它们——双语化靠调用侧把 `t` 递进端口，locale 服务缺席时由
 * `fallbackT` 读本文件回落（tests/runtime-locale.spec.ts 钉住这批键与回落
 * 行为）。
 */

/** 这个插件在 locale 注册表里的命名空间。 */
export const NAMESPACE = 'threadharborClient'

/** 中文词典（源语言，键的出处）。 */
export const zh = {
  // 侧栏外壳（src/sidebar-fork/）：官方 ui-sidebar 的同名键拷进本词典，
  // 外壳注册时用本插件命名空间，文案跟着本仓走（设计文档 §7.3）。
  /** 品牌行兜底名（没有构建版本号时显示）。 */
  'brand.localBuild': '本地构建',
  /** 侧栏「新建会话」按钮与其可访问名。 */
  'session.new': '新会话',
  'session.new.label': '新建会话',
  /** 收起/展开按钮的提示与可访问名。 */
  'toggle.open': '打开侧边栏',
  'toggle.collapse': '收起侧边栏',
  /** 全局面板列表的 aria 标签。 */
  'panels.label': '全局面板',
  /** 侧栏主机行：入口与列表的可访问名、当前页标记、离线与切换文案。 */
  'hostRow.label': '切换主机',
  'hostRow.triggerLabel': '多主机管理',
  'hostRow.listLabel': '主机列表',
  'hostRow.selfTag': '本机',
  'hostRow.selfPlaceholder': '本机',
  'hostRow.selfWithName': '本机 · {name}',
  'hostRow.offline': '离线',
  'hostRow.tunnelDown': '隧道未通',
  'hostRow.switching': '切换中…',
  'hostRow.offlineNotice': '「{title}」当前离线，无法切换。',
  'hostRow.tunnelDownNotice': '「{title}」隧道未通，暂时无法切换。',
  'hostRow.switchFailed': '切换失败，请稍后重试。',
  'hostRow.stale': '名单可能过期',
  'hostRow.viewing': '正在看 {nodeId}',
  'hostRow.previous': '返回上一台',
  'hostRow.backTo': '回到 {previous}',
  'hostRow.loading': '正在加载 {nodeId}…',
  'hostRow.loadingSlow': '首次加载可能要几十秒，请稍候。',
  'hostRow.missingCenter': '节点未返回有效的中心地址（centralBaseUrl），请检查节点配置或从中心入口访问。',
  'hostRow.crossOriginFailed': '未收到目标主机的就绪通知。请检查跨站登录限制，或从中心入口访问。',
  'hostRow.loadFailed': '无法加载 {nodeId}，请检查主机连接或重新切换。',
  'hostRow.rename.open': '修改本机名称',
  'hostRow.rename.label': '本机名称',
  'hostRow.rename.placeholder': '1–64 个字符，不能含控制字符',
  'hostRow.rename.save': '保存',
  'hostRow.rename.saving': '保存中…',
  'hostRow.rename.cancel': '取消',
  'hostRow.rename.invalid': '名称需为 1–64 个字符，且不能含控制字符。',
  'hostRow.rename.failed': '保存失败，请稍后重试。',
  'hostRow.rename.savedSynced': '已保存并同步到多主机列表。',
  'hostRow.rename.savedPending': '已保存到本机；尚未同步到多主机列表（节点未向中心登记或中心暂不可达）。',
  /** 侧栏行名：主机列表面板。 */
  'panel.label': '各主机',
  /** 手机配对 section：侧栏行名与面板三种状态。 */
  'pairing.label': '手机配对',
  'pairing.loading': '正在获取配对网址…',
  'pairing.ready.title': '用手机扫码打开',
  'pairing.qr.alt': '手机配对二维码',
  'pairing.url.hint': '扫码不便时，把这个网址发到手机上打开：',
  'pairing.ready.loopback': '这个地址（{origin}）只在本机有效，手机访问不到。请在下面的「手机访问地址」换成局域网或 Tailscale 地址再保存。',
  'pairing.guidance.originTitle': '还差一步配置：手机访问地址',
  'pairing.guidance.origin': '这台 DSH 还生不出手机能打开的地址。请确认页面地址不是 localhost；如果手机经 Tailscale 或局域网访问这台机器，在下面的「手机访问地址」里填上那个地址并保存。',
  'pairing.guidance.unreachableTitle': '拿不到配对网址',
  'pairing.guidance.unreachable': '没能从这台主机取回配对网址。请确认这个页面是从 DSH 服务所在的机器打开的，然后刷新页面重试。',
  'pairing.guidance.detail': '原因：{detail}',
  /** 访问地址编辑区：填的是手机/其他电脑访问这台 DSH 的源。 */
  'pairing.origin.title': '手机访问地址',
  'pairing.origin.hint': '手机和其他电脑用哪个地址访问这台 DSH。只填源（协议、主机、端口），如 https://mac1.example.ts.net 或 http://192.168.1.20:3080，不带路径；留空则按当前页面地址生成。',
  'pairing.origin.placeholder': 'https://mac1.example.ts.net',
  'pairing.origin.save': '保存',
  'pairing.origin.saving': '正在保存…',
  'pairing.origin.saved': '已保存，配对网址已按 {origin} 重新生成。',
  'pairing.origin.cleared': '已清除，配对网址回到按当前页面地址生成。',
  'pairing.origin.badSyntax': '没保存：地址要带协议，例如 https://mac1.example.ts.net',
  'pairing.origin.badProtocol': '没保存：只支持 http/https 地址',
  'pairing.origin.badCredentials': '没保存：地址里不能带用户名或密码',
  'pairing.origin.loadFailed': '读不到当前的访问地址：{detail}',
  'pairing.origin.saveFailed': '保存失败：{detail}',

  // —— 设置节三块（§8、§11.1、§11.5）：连接页 / 旧数据清理 / 本机维护 ——

  /** 小节标题（面板正文与设置节行名共用）。 */
  'panel.title.connect': '连接',
  'panel.title.cleanup': '旧数据清理',
  'panel.title.selfMaintenance': '本机维护',
  /** 连接页（§8）。 */
  'panel.connect.title': '连接',
  'panel.connect.loading': '正在读取连接信息……',
  'panel.connect.unavailable': '本机插件尚未提供连接信息。',
  'panel.connect.complete': '各项都齐了，下面这条命令可以直接复制到节点上运行。',
  'panel.connect.wherePrefix': '去哪里补：',
  'panel.connect.missingName.centralBaseUrl': '中心地址',
  'panel.connect.missingWhere.centralBaseUrl': '在插件的 profile 配置里填中心地址，然后重启这台 DSH',
  'panel.connect.missingName.sharedToken': '共享令牌',
  'panel.connect.missingWhere.sharedToken': '在插件的 profile 配置里填共享令牌，然后重启这台 DSH',
  'panel.connect.missingName.nodeId': '节点 id',
  'panel.connect.missingWhere.nodeId': '在插件的 profile 配置里填节点 id，然后重启这台 DSH',
  'panel.connect.missingName.dshPort': '本机端口',
  'panel.connect.missingWhere.dshPort': '在插件的 profile 配置里填本机 DSH 端口，然后重启这台 DSH',
  'panel.connect.missingName.displayTitle': '显示名',
  'panel.connect.missingWhere.displayTitle': '在下面的「手机访问地址」附近由中心登记时带上，或到中心侧改显示名',
  'panel.connect.missingName.sshTarget': 'SSH 目标',
  'panel.connect.missingWhere.sshTarget': '在插件的 profile 配置里填 SSH 目标，然后重启这台 DSH',
  'panel.connect.missingName.sshUser': 'SSH 用户',
  'panel.connect.missingWhere.sshUser': '在插件的 profile 配置里填 SSH 用户，然后重启这台 DSH',
  'panel.connect.missingName.sshPort': 'SSH 端口',
  'panel.connect.missingWhere.sshPort': '在插件的 profile 配置里填 SSH 端口，然后重启这台 DSH',
  'panel.connect.missingName.identityFile': '私钥路径',
  'panel.connect.missingWhere.identityFile': '在插件的 profile 配置里填私钥路径，然后重启这台 DSH；不填则命令里不带 -i，走 ssh 默认密钥',
  'panel.connect.missingName.proxyJump': '跳板机',
  'panel.connect.missingWhere.proxyJump': '在插件的 profile 配置里填 proxyJump，然后重启这台 DSH',
  'panel.connect.missingName.listenPort': '中心分配的端口',
  'panel.connect.missingWhere.listenPort': '中心还没给出端口：先看登记错误。中心没起、令牌错、id 被忽略、端口用尽，都会显示在第 5.2 节那个 error',
  'panel.connect.missingName.trustedHost': '启动参数未确认',
  'panel.connect.missingWhere.trustedHost': '在 DSH 启动参数里加上 --trusted-host 中心域名（见第 6.3 节），重启这台 DSH',
  'panel.connect.portMismatch': '命令里的端口和中心这次给出的端口不一致：以连接页为准，不要手改旧稿。',
  'panel.connect.tunnelUp': '隧道已通。',
  'panel.connect.tunnelDown': '进程在线，但隧道未通：请检查节点隧道进程与端口转发。',
  'panel.connect.tunnelDownHint': '把下面这条命令在节点上运行起来，隧道就会通。',
  'panel.connect.tunnelUnknown': '拿不到隧道探测。',
  'panel.connect.tunnelUnknownDetail': '拿不到隧道探测：{detail}',
  'panel.connect.systemd': 'systemd（Linux 节点）',
  'panel.connect.launchd': 'launchd（macOS 节点）',
  /** 旧数据清理（§11.1）。 */
  'panel.cleanup.title': '旧数据清理',
  'panel.cleanup.present': '这台机器上还有 {n} 项升级前留下的旧主机登记。中心不维护节点清单，这些登记已经用不上了。',
  'panel.cleanup.confirmNote': '删除后不可恢复；这些登记不会迁到中心，中心侧没有旧数据可迁。',
  'panel.cleanup.askButton': '确认删除旧登记',
  'panel.cleanup.confirmButton': '确定删除',
  'panel.cleanup.done': '旧的主机登记已删除。',
  'panel.cleanup.failed': '删除失败：本机插件尚未提供清理接口。',
  'panel.cleanup.failedDetail': '删除失败：{detail}',

  // —— 面板本体（panel.tsx）直接渲染在 JSX 里的成品文案 ——

  /** 页面标题与小节标题。 */
  'panel.title.hosts': '主机',
  'panel.title.addHost': '添加新主机',
  'panel.title.management': '主机管理',
  'panel.title.selfAgents': '本机 agent',
  'panel.title.connectionCare': '连接由谁照看',
  'panel.title.notes': '说明',
  /** 按钮。 */
  'panel.button.probe': '探测',
  'panel.button.add': '添加',
  'panel.button.edit': '编辑',
  'panel.button.save': '保存',
  'panel.button.cancel': '取消',
  'panel.button.back': '‹ 返回',
  'panel.button.backToList': '返回列表',
  'panel.button.deleteRegistration': '删除登记',
  'panel.button.confirmRemove': '确定删除',
  'panel.button.refresh': '刷新',
  'panel.button.settings': '设置',
  'panel.button.copyLink': '复制链接',
  /**
   * 详情页按钮表（hostActions）的动作文案。deploy/fill-ssh/open-page/
   * connect-open 复用既有的 deploy.use 词汇；这里只收状态模型自己的词。
   */
  'panel.button.checkReach': '检查能否打开',
  /**
   * 状态词：列表行圆点与详情页状态行共用。词表就是 host-state.ts 的
   * HostStatus 九个词，「在线」只留给心跳报数的事实行。
   */
  'panel.status.self': '本机',
  'panel.status.online': '在线',
  'panel.status.offline': '未连接',
  'panel.status.connected': '已连接',
  'panel.status.checking': '检测中',
  'panel.status.reachableUnsynced': '可达未同步',
  'panel.status.undeployed': '未部署',
  'panel.status.stopped': '未启动',
  'panel.status.unknown': '未知',
  'panel.status.unchecked': '未验证',
  /** 探测的状态行；`{message}` 是接线层报出的错误原文。 */
  'panel.probe.idle': '未探测',
  'panel.probe.running': '探测中……（最多等一分钟）',
  'panel.probe.error': '探测出错：{message}',
  /** 打不开会话网关时接线层给的错误原文（agent 列表与探测结论共用）。 */
  'panel.gateway.missing': '主机服务缺失：{missing}',
  'panel.gateway.notReady': '主机服务未就绪：{error}',
  /** 网关对返回形状的核查结果；`{what}` 是英文的调用名（如 session.modelCatalog），保持原样。 */
  'panel.gateway.shapeNotObject': '{what}: 主机没有按约定返回对象',
  'panel.gateway.shapeUnexpected': '{what}: 返回值不符合预期',
  'panel.gateway.shapeNoOk': '{what}: 返回值缺少 ok 字段',
  /** 目录缺席时网关自己给出的失败（必需调用都在、唯独没有 modelCatalog）。 */
  'panel.gateway.noModelCatalog': '主机上没有 remote.session.modelCatalog，列不出 agent',
  /** 结论旁折叠起来的建议小节。 */
  'panel.verdict.advice': '建议',
  /** 四种结论的措辞与建议（describeVerdict）；`{ms}` 是耗时毫秒数。 */
  'panel.verdict.ok': '正常',
  'panel.verdict.slow': '偏慢',
  'panel.verdict.hung': '卡住',
  'panel.verdict.unreachable': '连不上',
  'panel.verdict.hungStartedDetail': '{ms} ms 内开了工但没有完成',
  'panel.verdict.hungSilentDetail': '{ms} ms 内无回应',
  'panel.verdict.okAdvice': '有回应，速度正常，不用处理。',
  'panel.verdict.slowAdvice': '回来了但超过正常阈值——建议再探测一次，慢不代表卡。',
  'panel.verdict.hungStartedAdvice': 'agent 领了这轮对话但一直没交回——多半卡在它那一侧。去主机上看这个 agent 的进程和日志；连接如果断了，主机会在下一次对话时自动重连。',
  'panel.verdict.hungSilentAdvice': '到点没有动静——agent 多半没在工作。去主机上查看这个 agent 的进程和日志；连接如果断了，主机会在下一次对话时自动重连。',
  'panel.verdict.unreachableAdvice': '先检查主机的 agent 地址和凭证是否正确；这不是等待或重连能解决的问题。',
  /** 表单字段名与占位符；示例值也归字典（检查器把带字母的字面量当成品文案）。 */
  'panel.form.fieldName': '名称',
  'panel.form.fieldNamePlaceholder': '如：mac-mini',
  'panel.form.fieldStatus': '状态',
  'panel.form.fieldIp': 'IP',
  'panel.form.ipPlaceholder': '100.101.1.7:3081，或已在跑的 http://IP:端口/?token=',
  'panel.form.addressRequired': '请填写对方 IP',
  /** 地址栏的注记：已经能访问的服务可以直接粘贴带令牌的地址。 */
  'panel.form.addressEmptyNote': 'IP 已经能访问时，粘贴带 ?token= 的完整地址即可。',
  /** 存储姿态行（storagePostureLine）；`{detail}` 是存储层报出的原始原因。 */
  'panel.posture.host': '登记与本机名称保存在这台机器上：换浏览器、换标签页、清缓存都不会丢。',
  'panel.posture.loading': '正在从这台机器读取已保存的登记……',
  'panel.posture.memoryRemotePage': '这个页面由远程机器提供：登记与本机名称只保存在本页内存里，关闭页面就没有了。',
  'panel.posture.memoryNoChannel': '这台机器没有提供设置存储通道（remote.settings）：登记与本机名称只保存在本页内存里，关闭页面就没有了。',
  'panel.posture.degraded': '这台机器上的存储出了问题：{detail}。名单还在本页里；真正存进去之前，换浏览器或清缓存会丢。',
  /** degraded 的 {detail} 值由存储层（host-store.ts）产出的这三种原因填入。 */
  'panel.posture.degradedNoNamespace': '这台机器的设置通道里没有 threadharbor-host-store 命名空间（组合里缺 threadharbor-host-store 行）；名单这次存不进这台机器',
  'panel.posture.degradedReadFailed': '读不到这台机器上已存的名单：{message}',
  'panel.posture.degradedWriteFailed': '没存进这台机器：{message}',
  /** 心跳的久暂措辞（heartbeatWord）；`{n}` 是间隔数值。 */
  'panel.time.justNow': '刚刚',
  'panel.time.secondsAgo': '{n} 秒前',
  'panel.time.minutesAgo': '{n} 分钟前',
  'panel.time.hoursAgo': '{n} 小时前',
  /** 详情页的事实区；`{age}` 是心跳措辞（heartbeatWord）的产物。 */
  'panel.facts.selfLine': '这就是本机：这里显示和编辑的是这个标签页自己声明的身份。',
  'panel.facts.status': '状态：{status}',
  'panel.facts.heartbeat': ' · 最近心跳 {age}',
  'panel.facts.offlineNote': '频道上没有这台主机的报数',
  /** 离线注脚按 DOM 拆成三段：前句、在线名称冒头、句号。 */
  'panel.facts.offlineIdsPrefix': '；现在在线的名称：',
  'panel.facts.offlineEnd': '。',
  /** 在线名称列表的枚举分隔符（join 的胶水，不是句子）；网关缺失清单同用。 */
  'panel.facts.onlineIdsSeparator': '、',
  'panel.facts.match': '（与填写一致）',
  'panel.facts.idMismatch': '（与填写的不一样；两边都保留，把名称改成它，两边就对上了）',
  'panel.facts.reportedTitle': '主机自报名称：{name}',
  /** 删除登记的确认句。 */
  'panel.registry.removeNote': '只从这台机器的登记列表里移除，不动远端那台机器。确定？',
  /** 详情页登记区：经本机网关打开那台主机自己的界面。 */
  'panel.registry.launchLink': '在这里打开这台主机',
  /** 详情页的可达性复查；`{ms}` 是超时毫秒数。 */
  'panel.reach.probeTimeout': '检测超时（{ms} ms）',
  /** 不可探测的两种原因（reach.ts 的探针产出，面板原样显示在状态行）。 */
  'panel.reach.networkFailure': '网络层失败：地址不可达、端口没有监听，或浏览器拦下了这个请求',
  'panel.reach.defaultPort': '正在检测 {url} 的 {port} 端口（地址没写端口）',
  'panel.reach.requestFailed': '请求失败：{name}',
  /** 本机 agent 区。 */
  'panel.agents.loading': '正在读取本机 agent……',
  'panel.agents.failed': '读取失败：{message}',
  'panel.agents.empty': '这台主机没有列出任何 acp agent——可能没有配置预设，或模型目录读取失败；点"刷新"再试。',
  /** 面板上直接渲染的说明。 */
  'panel.notes.selfHeal': '连接由主机自己照看：发现断了会自动丢弃并在下一次对话时自动重连，无需在这里操作。',
  'panel.notes.onlineMeaning': '「在线」= 这台机器的页面在同一个浏览器的同源标签页里开着并按心跳报数；关闭或崩溃的页面过了静默窗口会自动转为未列出。',
  'panel.notes.otherSource': '另一台机器（另一个源）的页面不在这个频道里；它的行以「未连接」出现，靠的是登记。',
  'panel.rollup.emptySessions': '这台主机还没有会话数据——请点「连接」打开远端 DSH，或等待后台拉取。',
  'panel.rollup.crossSourceNote': '跨主机说明：页签间的通道只在同源之间通信。同一台 DSH 的多个标签页会互相看见；另一台机器（另一个源）的页面不在这个频道里，要让它出现，请在那里打开它自己的页面。',
  /** 列表页的空态。 */
  'panel.list.empty': '还没有主机。点「添加新主机」登记第一台。',
  'panel.sessionBar.copy': '复制',
  'panel.sessionBar.copied': '已复制',
  'panel.sessionBar.copyFailed': '复制失败：',


} satisfies Record<string, string>

/** 这份文案的全部键，也是命名空间声明进 `LocaleNamespaceMap` 的键域。 */
export type ClientLocaleKey = keyof typeof zh

/**
 * 运行时层读词典的面：入口接线与各端口模块把它当参数收（面板的
 * `t` 席位、入口 `locale.bind` 的活函数，结构上都满足它）。占位符约定与
 * 宿主 locale 服务一致：`{name}` 记号、`t(key, { name })` 传值。
 */
export type RuntimeT = (key: ClientLocaleKey, params?: Record<string, unknown>) => string

/**
 * locale 服务缺席时的回落：直接读中文词典并替换 `{占位符}`。
 *
 * 产出必须与迁移前散在端口里的硬编码串逐字节一致（无 locale 行为不变，
 * tests/runtime-locale.spec.ts 钉住这一点）；替换用单趟正则、函数形式，
 * 参数里的 `$` 序列按字面落进文案，不当替换模式展开；单趟也保证已替换进去的
 * 值里若含 `{name}` 不会被再替换（与宿主 translate 的单趟语义一致）。
 */

export const fallbackT: RuntimeT = (key, params) => {
  const template: string = zh[key]
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in params ? String(params[name]) : match)
}

/** 英文词典，键域与 zh 完全一致。 */
export const en = {
  'brand.localBuild': 'Local build',
  'session.new': 'New Session',
  'session.new.label': 'New session',
  'toggle.open': 'Open sidebar',
  'toggle.collapse': 'Collapse sidebar',
  'panels.label': 'Global panels',
  'hostRow.label': 'Switch host',
  'hostRow.triggerLabel': 'Multi-host',
  'hostRow.listLabel': 'Hosts',
  'hostRow.selfTag': 'This host',
  'hostRow.selfPlaceholder': 'This host',
  'hostRow.selfWithName': 'This host · {name}',
  'hostRow.offline': 'Offline',
  'hostRow.tunnelDown': 'Tunnel down',
  'hostRow.switching': 'Switching…',
  'hostRow.offlineNotice': '“{title}” is offline; cannot switch to it.',
  'hostRow.tunnelDownNotice': '“{title}” tunnel is down; cannot switch to it right now.',
  'hostRow.switchFailed': 'Switch failed. Try again.',
  'hostRow.stale': 'The host list may be out of date',
  'hostRow.viewing': 'Viewing {nodeId}',
  'hostRow.previous': 'Return to previous host',
  'hostRow.backTo': 'Back to {previous}',
  'hostRow.loading': 'Loading {nodeId}…',
  'hostRow.loadingSlow': 'First load can take a while; please wait.',
  'hostRow.missingCenter': 'The node did not return a valid center address (centralBaseUrl). Check its configuration or open the center directly.',
  'hostRow.crossOriginFailed': 'The host did not confirm it was ready. Check cross-site sign-in restrictions or open the center directly.',
  'hostRow.loadFailed': 'Could not load {nodeId}. Check the connection or switch hosts again.',
  'hostRow.rename.open': 'Rename this host',
  'hostRow.rename.label': 'This host name',
  'hostRow.rename.placeholder': '1–64 characters, no control characters',
  'hostRow.rename.save': 'Save',
  'hostRow.rename.saving': 'Saving…',
  'hostRow.rename.cancel': 'Cancel',
  'hostRow.rename.invalid': 'Name must be 1–64 characters with no control characters.',
  'hostRow.rename.failed': 'Could not save the name. Try again.',
  'hostRow.rename.savedSynced': 'Saved and synced to the host list.',
  'hostRow.rename.savedPending': 'Saved on this host; not yet synced to the host list (this node is not registered with the center or the center is unreachable).',
  'panel.label': 'Hosts',
  /** Answer card: copy button for a turn's final answer. */
  'pairing.label': 'Mobile pairing',
  'pairing.loading': 'Fetching the pairing URL…',
  'pairing.ready.title': 'Scan with your phone',
  'pairing.qr.alt': 'Mobile pairing QR code',
  'pairing.url.hint': 'If scanning is inconvenient, open this URL on the phone:',
  'pairing.ready.loopback': 'That address ({origin}) only works on this machine, so the phone cannot reach it. Set a LAN or Tailscale address under “Mobile access address” below and save.',
  'pairing.guidance.originTitle': 'One step missing: the mobile access address',
  'pairing.guidance.origin': 'This DSH cannot mint an address a phone can open yet. Check that the page address is not localhost; if phones reach this machine through Tailscale or the LAN, enter that address under “Mobile access address” below and save.',
  'pairing.guidance.unreachableTitle': 'Pairing URL unavailable',
  'pairing.guidance.unreachable': 'The pairing URL could not be fetched from this host. Make sure this page is opened from the machine serving DSH, then reload and try again.',
  'pairing.guidance.detail': 'Reason: {detail}',
  'pairing.origin.title': 'Mobile access address',
  'pairing.origin.hint': 'The address phones and other computers use to reach this DSH. Enter just the origin (scheme, host, port), e.g. https://mac1.example.ts.net or http://192.168.1.20:3080, with no path; leave it empty to derive it from the current page address.',
  'pairing.origin.placeholder': 'https://mac1.example.ts.net',
  'pairing.origin.save': 'Save',
  'pairing.origin.saving': 'Saving…',
  'pairing.origin.saved': 'Saved. The pairing URL was regenerated for {origin}.',
  'pairing.origin.cleared': 'Cleared. The pairing URL is derived from the current page address again.',
  'pairing.origin.badSyntax': 'Not saved: the address needs a scheme, e.g. https://mac1.example.ts.net',
  'pairing.origin.badProtocol': 'Not saved: only http/https addresses are supported',
  'pairing.origin.badCredentials': 'Not saved: the address must not contain a user name or password',
  'pairing.origin.loadFailed': 'Could not read the current access address: {detail}',
  'pairing.origin.saveFailed': 'Save failed: {detail}',

  // —— The settings section's three blocks (§8, §11.1, §11.5): connect / cleanup / maintenance ——

  /** Section titles (the panel body and the settings-section row label share them). */
  'panel.title.connect': 'Connect',
  'panel.title.cleanup': 'Old data cleanup',
  'panel.title.selfMaintenance': 'Local maintenance',
  /** Connect page (§8). */
  'panel.connect.title': 'Connect',
  'panel.connect.loading': 'Reading connection info…',
  'panel.connect.unavailable': 'This machine’s plugin does not provide connection info yet.',
  'panel.connect.complete': 'Everything is in place. The command below can be copied and run on the node.',
  'panel.connect.wherePrefix': 'Where to fix it: ',
  'panel.connect.missingName.centralBaseUrl': 'Center address',
  'panel.connect.missingWhere.centralBaseUrl': 'Set the center address in this plugin’s profile config, then restart this DSH',
  'panel.connect.missingName.sharedToken': 'Shared token',
  'panel.connect.missingWhere.sharedToken': 'Set the shared token in this plugin’s profile config, then restart this DSH',
  'panel.connect.missingName.nodeId': 'Node id',
  'panel.connect.missingWhere.nodeId': 'Set the node id in this plugin’s profile config, then restart this DSH',
  'panel.connect.missingName.dshPort': 'Local port',
  'panel.connect.missingWhere.dshPort': 'Set the local DSH port in this plugin’s profile config, then restart this DSH',
  'panel.connect.missingName.displayTitle': 'Display name',
  'panel.connect.missingWhere.displayTitle': 'Carried by center registration; change the display name on the center side',
  'panel.connect.missingName.sshTarget': 'SSH target',
  'panel.connect.missingWhere.sshTarget': 'Set the SSH target in this plugin’s profile config, then restart this DSH',
  'panel.connect.missingName.sshUser': 'SSH user',
  'panel.connect.missingWhere.sshUser': 'Set the SSH user in this plugin’s profile config, then restart this DSH',
  'panel.connect.missingName.sshPort': 'SSH port',
  'panel.connect.missingWhere.sshPort': 'Set the SSH port in this plugin’s profile config, then restart this DSH',
  'panel.connect.missingName.identityFile': 'Private key path',
  'panel.connect.missingWhere.identityFile': 'Set the private key path in this plugin’s profile config, then restart this DSH; with no path the command omits -i and uses the default ssh key',
  'panel.connect.missingName.proxyJump': 'Jump host',
  'panel.connect.missingWhere.proxyJump': 'Set proxyJump in this plugin’s profile config, then restart this DSH',
  'panel.connect.missingName.listenPort': 'Center-assigned port',
  'panel.connect.missingWhere.listenPort': 'The center has not given a port yet: look at the registration error first. A down center, a wrong token, an ignored id, or an exhausted port range all show the §5.2 error there',
  'panel.connect.missingName.trustedHost': 'Startup parameter unconfirmed',
  'panel.connect.missingWhere.trustedHost': 'Add --trusted-host with the center domain to DSH’s startup parameters (§6.3), then restart this DSH',
  'panel.connect.portMismatch': 'The port in the command does not match the port the center gave this time: trust the connection page, do not hand-edit the old script.',
  'panel.connect.tunnelUp': 'Tunnel is up.',
  'panel.connect.tunnelDown': 'Process is online, but the tunnel is down: check the node tunnel process and port forwarding.',
  'panel.connect.tunnelDownHint': 'Run the command below on the node and the tunnel comes up.',
  'panel.connect.tunnelUnknown': 'Tunnel probe unavailable.',
  'panel.connect.tunnelUnknownDetail': 'Tunnel probe unavailable: {detail}',
  'panel.connect.systemd': 'systemd (Linux node)',
  'panel.connect.launchd': 'launchd (macOS node)',
  /** Old data cleanup (§11.1). */
  'panel.cleanup.title': 'Old data cleanup',
  'panel.cleanup.present': 'This machine still carries {n} item(s) of the pre-switch host registry. The center keeps no node list, so these registrations are no longer used.',
  'panel.cleanup.confirmNote': 'Deleting cannot be undone; these registrations are not migrated to the center, and the center has no old data to migrate.',
  'panel.cleanup.askButton': 'Confirm deletion of the old registry',
  'panel.cleanup.confirmButton': 'Yes, delete',
  'panel.cleanup.done': 'The old host registry has been deleted.',
  'panel.cleanup.failed': 'Deletion failed: this machine’s plugin does not provide the cleanup interface yet.',
  'panel.cleanup.failedDetail': 'Deletion failed: {detail}',

  'panel.title.hosts': 'Hosts',
  'panel.title.addHost': 'Add a new host',
  'panel.title.management': 'Host management',
  'panel.title.selfAgents': 'Agents on this machine',
  'panel.title.connectionCare': 'Who minds the connection',
  'panel.title.notes': 'Notes',
  'panel.button.probe': 'Probe',
  'panel.button.add': 'Add',
  'panel.button.edit': 'Edit',
  'panel.button.save': 'Save',
  'panel.button.cancel': 'Cancel',
  'panel.button.back': '‹ Back',
  'panel.button.backToList': 'Back to list',
  'panel.button.deleteRegistration': 'Delete registration',
  'panel.button.confirmRemove': 'Yes, delete',
  'panel.button.refresh': 'Refresh',
  'panel.button.settings': 'Settings',
  'panel.button.copyLink': 'Copy link',
  'panel.button.checkReach': 'Check it opens',
  'panel.status.self': 'This machine',
  'panel.status.online': 'Online',
  'panel.status.offline': 'Not connected',
  'panel.status.connected': 'Connected',
  'panel.status.checking': 'Checking',
  'panel.status.reachableUnsynced': 'Reachable, not synced',
  'panel.status.undeployed': 'Not deployed',
  'panel.status.stopped': 'Not started',
  'panel.status.unknown': 'Unknown',
  'panel.status.unchecked': 'Unchecked',
  'panel.probe.idle': 'Not probed yet',
  'panel.probe.running': 'Probing… (up to a minute)',
  'panel.probe.error': 'Probe failed: {message}',
  'panel.gateway.missing': 'Missing host services: {missing}',
  'panel.gateway.notReady': 'Host services not ready: {error}',
  // Gateway shape-check failures; `{what}` is the English call name (e.g.
  // session.modelCatalog) and stays verbatim.
  'panel.gateway.shapeNotObject': "{what}: the host did not return an object as agreed",
  'panel.gateway.shapeUnexpected': '{what}: the returned value is not the expected shape',
  'panel.gateway.shapeNoOk': '{what}: the returned value lacks the ok field',
  'panel.gateway.noModelCatalog': 'The host has no remote.session.modelCatalog, so no agents can be listed',
  'panel.verdict.advice': 'Advice',
  'panel.verdict.ok': 'OK',
  'panel.verdict.slow': 'Slow',
  'panel.verdict.hung': 'Stuck',
  'panel.verdict.unreachable': 'Unreachable',
  'panel.verdict.hungStartedDetail': 'picked up work within {ms} ms but never finished',
  'panel.verdict.hungSilentDetail': 'no answer within {ms} ms',
  'panel.verdict.okAdvice': 'It answered at normal speed; nothing to do.',
  'panel.verdict.slowAdvice': 'It came back but past the normal threshold — probe it again; slow is not stuck.',
  'panel.verdict.hungStartedAdvice': "The agent took this turn but never handed it back — it is probably stuck on its side. Check the agent's process and logs on the host; if the connection dropped, the host reconnects on its own at the next turn.",
  'panel.verdict.hungSilentAdvice': "Nothing happened by the deadline — the agent is probably not working. Check the agent's process and logs on the host; if the connection dropped, the host reconnects on its own at the next turn.",
  'panel.verdict.unreachableAdvice': "Check the host's agent address and credentials first; no amount of waiting or reconnecting fixes this.",
  'panel.form.fieldName': 'Name',
  'panel.form.fieldNamePlaceholder': 'e.g. mac-mini',
  'panel.form.fieldStatus': 'Status',
  'panel.form.fieldIp': 'IP',
  'panel.form.ipPlaceholder': '100.101.1.7:3081, or a running http://IP:port/?token=',
  'panel.form.addressRequired': "Enter the peer's IP",
  'panel.form.addressEmptyNote': 'When the IP is already reachable, paste the full URL including ?token=.',
  'panel.posture.host': 'Registrations and this machine\'s name are saved on this machine: a different browser or tab, or a cleared cache, loses nothing.',
  'panel.posture.loading': 'Reading saved registrations from this machine…',
  'panel.posture.memoryRemotePage': 'This page is served by a remote machine: registrations and this machine\'s name live only in this page\'s memory and are gone when the page closes.',
  'panel.posture.memoryNoChannel': 'This machine provides no settings-storage channel (remote.settings): registrations and this machine\'s name live only in this page\'s memory and are gone when the page closes.',
  'panel.posture.degraded': 'Storage on this machine is in trouble: {detail}. The list still lives in this page; until it is truly saved, a different browser or a cleared cache loses it.',
  // The degraded `{detail}` is one of these three reasons, produced by the
  // storage layer (host-store.ts).
  'panel.posture.degradedNoNamespace': "This machine's settings channel has no threadharbor-host-store namespace (the threadharbor-host-store row is missing from the bundle); the list could not be saved to this machine this time",
  'panel.posture.degradedReadFailed': 'Could not read the list already saved on this machine: {message}',
  'panel.posture.degradedWriteFailed': 'Not saved to this machine: {message}',
  'panel.time.justNow': 'just now',
  'panel.time.secondsAgo': '{n} seconds ago',
  'panel.time.minutesAgo': '{n} minutes ago',
  'panel.time.hoursAgo': '{n} hours ago',
  'panel.facts.selfLine': 'This is this machine: what shows and edits here is the identity this tab declares for itself.',
  'panel.facts.status': 'Status: {status}',
  'panel.facts.heartbeat': ' · last heartbeat {age}',
  'panel.facts.offlineNote': 'Nothing on the channel announces this host',
  'panel.facts.offlineIdsPrefix': '; announcing now: ',
  'panel.facts.offlineEnd': '.',
  'panel.facts.onlineIdsSeparator': ', ',
  'panel.facts.match': ' (matches what was entered)',
  'panel.facts.idMismatch': ' (differs from what was entered; both stay — set the name to this one and the two line up)',
  'panel.facts.reportedTitle': 'Host-reported name: {name}',
  'panel.registry.removeNote': "Removes it from this machine's registration list only; the remote machine is untouched. Delete?",
  'panel.registry.launchLink': 'Open this host here',
  'panel.reach.probeTimeout': 'The check timed out ({ms} ms)',
  'panel.reach.networkFailure': 'Network-level failure: the address is unreachable, nothing is listening on the port, or the browser blocked the request',
  'panel.reach.defaultPort': 'Probing {url} on port {port} (the address named no port)',
  'panel.reach.requestFailed': 'Request failed: {name}',
  'panel.agents.loading': "Reading this machine's agents…",
  'panel.agents.failed': 'Reading failed: {message}',
  'panel.agents.empty': 'This host lists no acp agents — maybe no preset is configured, or the model catalog read failed; press "Refresh" and try again.',
  'panel.notes.selfHeal': 'The host minds its own connections: a broken one is dropped on its own and reconnected at the next turn — nothing to do here.',
  'panel.notes.onlineMeaning': '"Online" = this machine\'s page is open in a same-origin tab of the same browser and announcing on its heartbeat; a closed or crashed page drops out of the list on its own after the quiet window.',
  'panel.notes.otherSource': "Another machine's page (another origin) is not on this channel; its row shows up as \"Not connected\", carried by the registration.",
  'panel.rollup.emptySessions': 'This host has no session data yet — press "Connect" to open the remote DSH, or wait for the background pull.',
  'panel.rollup.crossSourceNote': 'Cross-host note: the channel between tabs only reaches same-origin tabs. Several tabs of the same DSH see one another; another machine\'s page (another origin) is not on this channel — to make it appear, open its own page on that machine.',
  'panel.list.empty': 'No hosts yet. Press "Add a new host" to register the first one.',

  'panel.sessionBar.copy': 'Copy',
  'panel.sessionBar.copied': 'Copied',
  'panel.sessionBar.copyFailed': 'Copy failed: ',

} satisfies Record<ClientLocaleKey, string>

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** 这份插件自己的文案：侧栏外壳、手机配对与面板本体。 */
    threadharborClient: ClientLocaleKey
  }
}
