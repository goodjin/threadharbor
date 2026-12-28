# ThreadHarbor

ThreadHarbor 是 DeepSeek Harness 的独立 Web 插件，把外部 agent 接进 DSH：grok、codex、claude code、cursor、qoder 走 ACP，zcode 与 minimaxi 是模型列表里单独的两组（GLM 与 MiniMax）。每个都是一条 preset，会话仍是 DSH 原生会话，由原生的侧栏、会话界面和模型基础设施直接呈现。没有独立的 daemon——连接由提供页面的那台机器上的 DSH 进程持有。

它不是 DeepSeek Harness 的 fork，也不包含 Harness 源码。开发用的 Harness checkout 位于被 Git 忽略的 `reference/deepseek-harness/`。

> **开发与排障请先查官方文档**：本插件的宿主契约（preset 挂载行、客户端模块、联邦路由、
> 会话与持久化等）以 DeepSeek Harness 官方文档为准。本地镜像见
> [`../docs/official/README.md`](../docs/official/README.md)（含按场景的导航表），
> 线上版本见 <https://deepseek-harness.github.io/deepseek-harness/>。
> 排查「preset 出现了但会话建不了」「浏览器侧整块不生效」「路由 404」前先查对应章节。

> 多主机迁移（hostd/gateway 下线）的背景、事实核对与分阶段计划见
> [docs/design/dsh-multi-host-migration.md](docs/design/dsh-multi-host-migration.md)；
> 旧架构描述见 [docs/architecture.zh.md](docs/architecture.zh.md)（文首有过时标注）。

## 安装

要求：dsh ≥ 0.2.1-rc.2，Node ≥ 24（或 22.19），pnpm（corepack 会按 `packageManager` 自动取用）。

1. clone 仓库到本机任意固定路径（不要放 /tmp 之类的别名目录），安装依赖——`prepare`
   钩子会自动构建出客户端包，无需手工构建：

   ```sh
   git clone https://github.com/goodjin/threadharbor && cd threadharbor && pnpm install
   ```

2. 把它接进要装的 dsh profile。编辑 profile 的 `package.json`，加上依赖与 bundle
   声明，然后安装并同步插件软链：

   ```jsonc
   {
     "dependencies": { "threadharbor": "link:<仓库路径>" },
     "dsh": { "profile": { "bundles": [ "…现有 bundles…", "threadharbor" ] } }
   }
   ```

   ```sh
   pnpm install
   <仓库路径>/scripts/profile-link-plugins.sh <profile 目录>
   ```

3. 重启 dsh（桌面版重启应用）。输入框的模型入口应显示「Agent 名 · 模型名」，左侧出现
   「Hosts」面板；七个 agent 的 preset 行由仓库根 `cordis.patch.yml` 带入。

各 agent 的本机命令路径、主机名、模型清单等按机器写在 preset 行里，装完照
[docs/install-plugins.zh.md](docs/install-plugins.zh.md) 逐行核对；那篇文档还有排查
守则（插件装载沉默失败的表现与定位）。不想维护本地 clone 的机器，第 2 步的依赖可以
直接用 git 形式（安装时同样会被自动构建）：

```json
{ "threadharbor": "github:goodjin/threadharbor#v0.1.0" }
```

## 桌面版登记到中心

桌面节点不必固定本机端口：在 profile 的 `threadharbor-central-node` 配置里设 `register: true`，省略 `dshPort`，插件会在宿主开始监听后用实际端口登记。已有固定 `dshPort` 的节点照旧登记；两个选项都不填就是观察者，仍能看中心列表并切换。

设 `managedTunnel: true` 才会自动启动 SSH，此时 SSH 地址、用户、绝对私钥路径等必须写在可信 profile 的 `managedTunnelSsh` 中，浏览器设置不参与。只开 `managedTunnel`、没允许登记时，连接页会指出缺失配置，不会启动 SSH。若同一中心端口已有可识别的本机隧道，插件只提示 PID 和端口，不会停止它。见[桌面配置示例、切换与恢复步骤](docs/design/2026-12-11-multi-host-central-switch.md#631-桌面版随机端口与自管隧道)。

## 当前能力

以下每条都以当前代码为准（核对时间 2026-10-16；「真机可达」按 `tests/wiring.spec.ts` 从宿主加载入口做的传递可达性检查口径）：

- 五个 agent（grok、codex、claude code、cursor、qoder）走同一套通用 ACP 接入层（[goodjin/dsh-acp-agent](https://github.com/goodjin/dsh-acp-agent)，`@goodjin2/dsh-acp-agent`，2026-11-02 起独立出仓）：stdio 与 WebSocket 两种传输、各家的帧方言、帧到 DSH 会话事件的投影、终端与文件两个子协议的应答。zcode 不走这条路：它在模型列表里单独成一组 GLM，用本机 ZCode 的登录密钥直连 Coding Plan，文字和工具调用交回 DSH 自己的循环。它的 5 小时/周套餐限额也带到了界面上（核对时间 2026-10-16）：GLM 会话的输入框下方、token 用量同一排有两枚胶囊，显示已用百分比，悬停看已用/总量和重置时刻，详见 [docs/agent-acp/zcode.md](../dsh-acp-agent/docs/agent-acp/zcode.md)。 minimaxi 是同一条路的第二个模型插件：模型列表里单独一组 MiniMax，用本机 MiniMax Code 的登录凭据直连托管网关，凭据的读取与刷新采用官方那套实现，与桌面版共用同一个文件和同一把锁（核对时间 2026-10-20，国内站真机已跑通含工具调用的多轮），详见 [docs/agent-acp/minimaxi.md](../dsh-acp-agent/docs/agent-acp/minimaxi.md)。
- 权限请求桥接到 DSH 审批服务：请求在回合内发起，应答是回带同一 id 的 JSON-RPC 响应帧；宿主没有审批服务时一律拒绝并在启动自报里写明 `approvals=refuse-all`。
- 流式：回合进行中经 `agent/assistant-stream` 通道增量下发，回合结束后落一条内嵌压缩流的持久 `assistant/message`；两段靠同一 attemptId 对上。
- 断连与进程退出会判明并结束回合，不再无限等待；会话按会话 id 隔离外部对话，一个会话一个外部会话。
- 中途切换 agent（判定 / 历史交接 / 执行三段）：已经在说话的会话锁死了预设，只能在目标预设上新建会话继续。切换时整段对话既作为上下文交给新 agent，也原样回填到新会话自己的记录上——打开新会话看到的还是刚才那段对话，只是底下接上了新的内容；旧会话留下一条交接提示并自动跳过去。轮次历史的可读性同理有兜底：「被打断且全程没有正文」的轮次（长工具轮次遇重启的常态）会在轮次结尾出现一条找回入口，一键展开全部过程内容（核对时间 2026-10-16）。
- 切换过程看得见：面板整个换掉，所以切换一开始就在窗口顶部挂一条进度（准备 → 读新会话的历史 → 就绪），同时先把新会话的首屏读出来，读完才跳过去，跳过去时内容已经在屏幕上。首屏读不出来或迟迟不来都不卡住跳转，最多等 4 秒。历史长不长都只取首屏（DSH 自带的分页，约 50 条消息起），更早的用「加载更早」按页取。
- 主机侧的 agent 探测（发一条真实小任务看是否回应）与重启已实现，但目前没有界面入口。
- 云主机中转通道（核对时间 2026-10-16，2026-11-02 起独立出仓）：[goodjin/dsh-mobile-relay](https://github.com/goodjin/dsh-mobile-relay)（`@goodjin2/dsh-mobile-relay`）让手机只经公网 HTTPS 连一台云主机、不装 Tailscale，即可切换多台机器——数据面是 SSH 本地隧道，tailnet 只做在线发现。手机页（原 mobile-entry）随中转一并出仓。需要中转的 profile 单独安装挂载，本仓库不再分发。
- 手机直连（核对时间 2026-10-22）：手机装 Tailscale，扫桌面端右侧边栏「手机配对」面板的二维码，打开的是该机的**完整 DSH 界面**（配对网址由 `/threadharbor/federation/pair-url` 生成，带进程令牌）。面板里的「手机访问地址」保存这台机器的对外源（`dsh.host.accessOrigin`），保存即生效；地址是 loopback 时面板会提示手机进不来。手机宽度下侧栏变抽屉、主机列表隐去 IP 列；从主机面板或远端页顶部的切换器可整页切到其余已登记主机。主机之间由 `threadharbor-federation-sync` 互推「自己 + 登记簿」与令牌入口，对端只补缺失、不改本机事实。可达性由 `tailscale serve --bg` 提供，dsh 启动须带 `--trusted-host`；`scripts/mobile-setup.sh <dsh端口>` 一键完成发布并打印步骤，详见 [docs/mobile-client.zh.md](docs/mobile-client.zh.md)。云主机中转那条精简手机页通道见上一条。
- 左侧整列只留主机与工作区（2026-12-18）：顶部品牌行（鱼标/品牌名/版本号）与「新会话」长条按钮、窄轨里的新会话图标都去掉了——展开态第一行是「多主机管理」，收起/展开按钮留着（macOS 在顶部条右侧，其它平台在主机行右侧），折叠成 56px 窄轨时只剩展开按钮。新建会话照旧走快捷键与工作区列表里的入口。左栏也不再列「手机配对」「插件」「自动化任务」「上下文洞察」这四行。
- 上面那四个入口搬到了右侧边栏（2026-12-18）：会话右侧那条标签列的引导页里多了四个入口胶囊，与文件/浏览器/终端/上下文并列。「手机配对」点开后在右侧边栏里画出二维码面板；「上下文洞察」「插件」「自动化任务」点开后在右侧主内容区打开对应整页（各自由它自己的插件绘制，官方包与 dsh-context 包零改动）。
- 已知限制：回滚开关 `threadharbor.sidebarFork=off` 只回滚左栏外壳（官方 `ui-sidebar` 那行回到 profile 覆盖层里），不回滚四入口这次搬迁——左栏行与 main 整页已不再注册，右侧边栏的四个胶囊仍在。
- 同一窗口管理多台主机（核对时间 2026-10-18）：左侧树列出本机和其他已登记主机的项目与会话。点其他主机，主区通过本机网关打开那台机器自己的 DSH 界面，浏览器调的还是那套接口，只是地址换成了登记簿里的那台；审批、流式、模型选择和上传都在这个界面里。会话仍跑在那台主机上。登录 cookie 留在本机网关，不写进浏览器。
- 原生 dsh preset 的行为不受影响：组合行只认得自己 presetId 下的会话，其余一律不接管。
- 会话区 Markdown 里的 Mermaid 图（核对时间 2026-10-30）：助手回复与 `.md` 阅读卡片中的 mermaid 代码块会画成图，预览头可在「图表 / 源码」间切换（切到源码仍是原来的代码块，复制按钮照常复制源码）。Mermaid 运行时由本机 `/threadharbor/mermaid.js` 按需提供——第一次遇到图才加载，客户端包不内联 3.5 MB；同一登录准入，ETag/304 缓存；网关下的页面按 `<base href>` 从网关取。
- 各 agent 的端到端活测（建会话 → 提问 → 收到回答 → 工具调用正确投影、权限批准后回合继续）默认跳过，带 `THREADHARBOR_LIVE_ACP=1` 运行；见下文「真机活测」。
- ACP 五家里的委派看得见（核对时间 2026-10-20）：握手声明 [ACP 子代理草案](https://github.com/agentclientprotocol/agent-client-protocol/pull/1992)的 `subagents` 能力后，codex 与 claude 的子代理委派、claude 的后台任务以原生帧（`subagent_spawned` 等）到达，实时投成 `subagent` / `async_task` 卡片，子会话内容不漏进父回答（单测照真实抓包钉死投影行为；codex / claude / grok 三家帧级真机验收均已通过，2026-10-20）；grok 不实现草案但发自己的一套子代理帧（私有方法名＋蛇形字段，经方言归一化后同样投成卡片，真机抓包已钉死）；cursor 与 qoder 忽略该字段。帧表与投影规则见 [docs/agent-acp/README.md](../dsh-acp-agent/docs/agent-acp/README.md)。

**已知未接的部分**：当前没有。

## 左侧会话树

桌面版左侧会话列表是树形：Router 派出的子会话嵌套显示在父会话行下面，其余行为与官方会话列表一致。

- **怎么工作**：复制改造的官方工作区浏览器注册在 `threadharbor.sidebar.sessionTree` 孔里。数据源孔 `threadharbor.sessionTree.sources` 由注册层渲染，给每个已注册的数据源条目传入 `{ sourceId, publish }`；dsh-router 的条目取到子会话后调用 `publish(rows)`，写进注册层的合并存储 `sourcesBridge`，浏览器订阅该存储并据此推导父子树。非 Router 来源的子会话不进树。
- **只加展示，不加逻辑**：会话树相对官方只多出「父子树形」这一层展示，凡会改变状态的动作都走官方已经注册好的那一套。打开、新建、取消归档调官方 `uiWorkspace` 服务——本包不构造第二个实例：主区按 main-view 引用计数判定当前会话，第二个实例会让「上次查看的是真实会话」之后的所有点击都切不过去（2026-12-23 现场）。行内的归档/置顶按钮、右键菜单、工作区快捷键、归档确认框、官方动作的提示条，都是官方 `ui-workspace` 注册的原件。本包自己只留三类视图副本：行内双击改名的对话框、自有通知的提示条、工作区重命名/删除对话框（经菜单代理接入）。
- **左栏外壳**：`ForkSidebar` 是官方 `ui-sidebar` 0.3.0-rc.2 `SidebarRoot` 的逐字复制件，官方行为照旧（抽屉模式、面板固定与「更多」菜单、面板行的图标与角标、滚轮接力与拖拽边缘滚动、焦点管理），只保留本包的设计：主机行在最上、不显示品牌行、没有「新会话」按钮、`plugins` / `schedules` / `dsh-context` / `threadharbor-pairing` 四个入口留在右侧边栏。左栏有面板行时，面板区末尾会出现官方的「更多」。
- **验证**：交付或 DSH 升级后跑 `scripts/probe-session-navigation.mjs`（隔离实例里真实点击一行、确认主区换成那个会话）和 `scripts/probe-sidebar-shell.mjs`（外壳的官方行为与本包设计，40 项），步骤见各自文件头。只看「DOM 里出现了会话树的孔」不够——2026-12-23 的故障在那种检查下一直是绿的。
- **展开规则**：每个有子会话的行（父行或子行）带一个模式——`collapsed`（收起）/ `active`（自动展开，只显示活跃子会话）/ `all`（全部显示）。默认收起；当前选中的会话下出现新成员时自动进 `active`（并清掉早先的手动收起）；用户点展开按钮：`collapsed` → `all`（显示全部）、`active` → `all`、`all` → `collapsed`（再点收起）；手动收起后保持收起，直到用户再展开或该会话下又出现新成员；选中变化时若祖先链里有手动收起的祖先则整条不动。「活跃」= 子会话正在运行，或最近一次活动距今不到 10 分钟；`active` 模式下被隐藏的不活跃子会话不再单独提示（原「+N」提示已去掉），点展开按钮进 `all` 全部显示。当前选中的子会话无论是否不活跃都保持可见。
- **子会话徽标**：父行右侧显示「(已完成/总数)」纯数字（如 `(2/5)`，半角括号、无空格；中英同格式）——**v17 起分子 = 直接子会话里已经停止运行（不管成功还是失败）的个数**——与行内运行图标同一口径判断是否在跑，不在跑的算已完成（不再看 workLabel「已报告」）；分母 = 直接子会话总数。（v12 起）不带强调点，只显示已完成/总数；折叠态徽标可点（快捷展开），展开态为纯文本。文案走 `threadharbor-tree` 自有命名空间的 `tree.progress` / `tree.progressAria`，8 种语言齐。**展示顺序（v13，v25 修订）**：同一父会话的直接子会话在列表里**正在运行的排最前**，其余按**最近活跃时间倒序**（并列时按创建时间、再按会话 id）；多层子会话（孙辈）同样如此。运行中的口径只看「此刻真的在跑」（实时状态表优先，回退数据源行）——「10 分钟内有过活动」只是隐藏规则，不参与排序；等待用户处理的分支仍排在最前。只改展示顺序，不改数据推导与徽标计数，不活跃的行仍在 `all` 模式才显示。
- **子行**：主标题取会话标题；**v24 起**标题字段为空（宿主对 subagent 行首次建行时不带 `title`，之后标题只投影进 `projectionValues.title`）时回读 `projectionValues.title`；有角色名且标题里还没有它时，标题后面用全角括号附上角色名（如「任务摘要（执行者）」，标题已含角色名则不重复）；真无标题显示「未命名」，空白会话「新会话」，列表里查不到仍是会话 id。是否运行中（决定角色图标是否带呼吸/弧线动效）以会话清单里该子会话的运行状态为准，取不到时按工作状态「进行中」显示；点击子行在中间整页打开该子会话。子行不拖拽、不置顶、不归档、不进搜索。
- **行样式（v11）**：每个会话行（含子行）只有**一层 0.5px 发丝线边框**（比 v11 的单层 1px 再细一档，HiDPI 面板上 1px 仍偏粗；未选中用更浅的 `l3`、选中升一档到 `l4`）与 2px 行间距（v12 起这层框落在行内的 `.rowBox` 上，见下）；工作区这一栏同样加 1px 细框并加一层底色，看起来像一块分组标题条，hover 时略加深（v22 起底色改为业务强调色 10% 混入底层的淡色：亮色主题淡蓝灰、暗色主题淡蓝黑；hover/菜单打开 16%）。**v23**：工作区栏悬停时前面的文件夹图标保持原位不隐藏，只变颜色（普通工作区图标变深，当前工作区保持品牌色），行底色同时加深；名称不再左移晃动。**运行中的会话行**（父行自身 running 或子代理 running、子行 running）在行本身叠一层很淡的状态色背景（`data-row-running`，行内一条低透明 `color-mix` 底色），选中/hover 仍能分辨。每个会话行只显示**一枚角色图标**（约 20px）代替原展开箭头+状态点——父行有子会话用主管图标、无子会话用默认图标，子行按角色名映射（程序员/评审/调研/架构/执行者/缺陷/文档/部署/安全/性能/算法/契约/浏览器/设计/清理类，取不到用默认图标）。**图标即展开按钮**：有子会话时点击图标走三态循环（collapsed→all、active→all、all→collapsed），无子会话时图标是纯装饰；运行中（自身或子代理 running）时图标本体呼吸 + 外圈一圈旋转弧线（纯 CSS，`prefers-reduced-motion` 下停）。父行右侧的子会话徽标「(已完成/总数)」是**纯数字**，没有外框（折叠态是可点按钮，按钮的默认方框被重置掉）。每级子会话缩进 2em（两个字），树线只留「父→直接子」的 2px 连接线（竖线从父行图标列下来 + 横肘到子行图标，末位子行 `└`、中间 `├`），不再有跨层长树线。**v12（用户第五轮）**：每行是 `[图标][框 .rowBox]` 两截——角色图标移到框外左侧（细边框、hover/选中底色、活跃 wash 都落在 `.rowBox` 上，图标不带框）；缩进体现在**整行**上（`.sessionRow`/`.routerChildRow` 用 `margin-inline-start` 让图标+框整体每级右移 2em，`.rowBox` 用 `flex:1` 占满剩余宽度、右缘仍贴侧栏边），所以子会话一眼能看出缩进；徽标去掉「运行中的量」的活跃小圆点，只留 `(已完成/总数)` 纯数字。**v15（用户第八轮）**：父行的 `.rowBox` 由 `flex:1`（拉满整行）改为 `flex: 0 1 auto` 内容自适应、并加 `padding-inline: 8px` 水平内边距——框现在只包住标题，不再铺满整行；徽标连同 `.rowResting`（时间/状态槽/徽标/置顶标记）与 hover 操作按钮（`.rowActions`）都移出框、成为框之后的行兄弟节点（徽标居中靠右、hover 操作在行末），hover 展开不再改变框宽。子行（`RouterChildRow`）框内仍是「标题 + 角色标签 + 工作/时间标签」，无徽标、无操作。**v16**：时间与徽标收进行最右的 `.rowMeta`（`margin-inline-start: auto`）——徽标是行内最右一项、始终在框外，hover 时只让位时间、徽标不消失；悬停/选中/菜单打开的底色只落在 `.rowBox` 上（框外的角色图标不再带底色）。**v19**：框改回等宽贴右（`flex: 1`，不再随标题长短变化），时间、徽标和 hover 出现的行尾操作（重命名/归档/更多）都回到框内末尾；子行主标题显示会话标题（无标题显示「未命名」、空白会话「新会话」），角色名改到角色图标的悬停提示上，不再显示角色标签和工作状态文案，右侧只显示相对时间。**v20**：顶层会话列表（工作区组、未分组、平铺）里正在运行的会话自动排到同组最前（组内其余顺序不变）；子会话较多时每个父会话默认只显示前 5 个，底部有「展开其余 N 个会话」按钮，点一次多加载 5 个，全部显示后按钮消失（不再一次全展开，当前选中的子会话不会被挡住）。**v25**：顶层会话的「运行中」口径与行上图标对齐——会话自己在跑、或它有正在运行的子代理（行上本来就显示运行中）都算；这批会话里按最近更新时间倒序（最近活跃的在前），并列按会话 id。**v21**：只要某行有后代子会话（不止直属子会话），就在右侧显示「(已完成/总数)」徽标——数字递归统计整棵子树（子、孙、…）的总量与其中已停止运行的量；子会话行若有自己的后代同样显示，折叠态是可点开合三态的按钮、展开态为纯文本，叶子行不显示，分页不影响计数。
- **退化**：dsh-router 未安装（或没有数据源往孔里发布）时，`sourcesBridge` 保持为空，浏览器按官方平铺列表显示，不报错。
- **窄轨与看远端**：侧栏折叠成窄轨、或正在看远端主机（嵌入远端页面）时不渲染会话树。窄窗口的官方抽屉里照常渲染，点会话行后抽屉自动收起；抽屉断点之上、1024px 以下由本包的窄屏浮层接手（`src/mobile-layout.ts`）。
- **回到官方左栏（两步，缺一不可）**：本包的 `cordis.patch.yml` 里停用了官方 `ui-sidebar`（左列改由 ForkSidebar 接管，两个同名 `sidebar` 注册会冲突）。回滚时先把浏览器 localStorage 里的 `threadharbor.sidebarFork` 设为 `off`（ForkSidebar 不再注册，它声明的孔与工厂都不再声明）；再在 profile 覆盖层写一条 `- id: ui-sidebar` 并设 `disabled: false`，覆盖掉本包 patch 里的停用，让官方 `sidebar` 行恢复并声明 `sidebar.workspaces`。只做第二步会出现两个同名 `sidebar` 注册，启动即失败。

## 插件清单

`cordis.patch.yml` 是安装到 DSH Web profile 的标准 bundle patch。本包同时声明两个角色（`dsh.bundle` 宿主侧 + `dsh.client` 浏览器侧），前后端一体、同一个插件。它插入下面这些条目，装载器按行 id 导入对应模块并执行其 `apply`（`host-store` 是纯声明式的一行，只提供一个 volatile 设置字段）。

浏览器侧的联邦界面（主机面板、跨机侧栏、「各主机」设置、手机配对二维码、SSH 部署界面）由本包的 `dsh.client` 角色提供（构建产物 `lib/client.js`，组合行 `@goodjin2/dsh-threadharbor/client`）。agent 相关界面（配额胶囊、模型入口、屏蔽栏、切换反馈）与宿主侧的 agent/配额挂载在 [goodjin/dsh-acp-agent](https://github.com/goodjin/dsh-acp-agent)（`@goodjin2/dsh-acp-agent`），需要完整 agent 功能时一并安装。本仓库的 patch 只保留多主机相关的宿主侧插件行。

### 运行时插件

| 插件 | 组合行 id | 用途 |
| --- | --- | --- |
| `@goodjin2/dsh-host-federation/host-store` | `threadharbor-host-store` | 宿主侧设置槽：把主机登记簿、本机默认身份、提供方/模型屏蔽等选择存进这台机器的 profile 文档（浏览器经 `remote.settings` 读写），换浏览器或清缓存都不会丢。 |
| `@goodjin2/dsh-host-federation/tailscale` | `threadharbor-tailscale` | 在提供页面的机器上运行 `tailscale status --json`，把 peer 清单写进 host-store 的 `data` 字典，供「从 Tailscale 选主机」使用。 |
| `@goodjin2/dsh-host-federation/ssh-deploy` | `threadharbor-ssh-deploy` | 主机侧 SSH 部署与远端操作接口：检查连通性、安装/启动远端 DSH、读取远端会话和执行运维操作。 |
| `@goodjin2/dsh-host-federation/host-gateway` | `threadharbor-host-gateway` | 同源反向代理：浏览器把普通 DSH 请求发到本机 `/threadharbor/gateway/<主机标识>/`，由它转到登记主机自己的 DSH；登录 cookie 留在网关，不进浏览器。 |
| `@goodjin2/dsh-threadharbor/client` | `threadharbor-client` | 浏览器联邦 UI（主机面板、跨机侧栏、手机配对、SSH 部署界面），由 `dsh.client` 角色装载，构建产物 `lib/client.js`。 |

agent 相关宿主插件（`roster-filter`、`zcode-quota`、`mermaid-asset`）与七条 agent preset 行已迁到 [goodjin/dsh-acp-agent](https://github.com/goodjin/dsh-acp-agent)，不在本 patch 里。

### Agent preset 行（在 @goodjin2/dsh-acp-agent 仓库）

七个 agent 不是七个 ThreadHarbor 插件包，而是七条 DSH 的 `@deepseek-ai/dsh-agent-preset` 组合行；每条内嵌同一个 `@goodjin2/dsh-acp-agent`（binding），只是配置不同。dispatch 负责把外部 agent 的回合、流式输出、审批/提问、模型目录、会话交接与写回接进 DSH 原生会话。这些行在 [goodjin/dsh-acp-agent](https://github.com/goodjin/dsh-acp-agent) 的 `cordis.patch.yml` 里。

| preset / 组合行 | 名称 | 接入方式与用途 |
| --- | --- | --- |
| `acp-codex` / `acp-codex-binding` | Codex | stdio ACP，拉起本机 `codex-acp`；模型清单写在 preset 配置里。 |
| `acp-claude` / `acp-claude-binding` | Claude | stdio ACP，拉起本机 `claude-agent-acp`；默认使用逐次询问的 `default` 模式。 |
| `acp-grok` / `acp-grok-binding` | Grok | WebSocket 传输：先拉起 `grok agent serve`（随机端口、密钥、就绪等待、退出回收），再连接它返回的 ws 地址。 |
| `acp-cursor` / `acp-cursor-binding` | Cursor | stdio ACP，拉起 `cursor-agent` 并补上 `acp --trust`；模型 id 按配置组合独立成行，不按推理档归并。 |
| `acp-zcode` / `acp-zcode-binding` | ZCode | 模型插件，不拉进程：解密本机 ZCode 登录凭据后直连 GLM Coding Plan；工具调用和会话记录仍由 DSH 自己的循环处理。 |
| `acp-minimax` / `acp-minimax-binding` | MiniMax | 模型插件，不拉进程：读取并刷新本机 MiniMax Code 凭据，直连 MiniMax 托管网关；区域从凭据目录自动判断。 |
| `acp-qoder` / `acp-qoder-binding` | Qoder | stdio ACP，拉起 `qoderclicn` 并补上 `--acp`；启动时剥掉 IDE 注入的 SDK 环境变量。 |

### 只作为库引用的包

这些包没有独立的组合行，被上面的插件 import：

- `@goodjin2/dsh-host-federation`（主入口） — 主机身份、登记簿、跨标签页通道、分组视图与网关路径等共享库；上面挂载的是它的 `host-store` / `tailscale` / `ssh-deploy` / `host-gateway` 子路径入口。

## 安装到 DeepSeek Harness

完整安装、升级、卸载见 [docs/install.zh.md](docs/install.zh.md)；如何把各家 agent 组合成 preset 见 [docs/install-plugins.zh.md](docs/install-plugins.zh.md)。

npm 包发布后可直接作为标准 DSH bundle 安装：

```sh
dsh plugin --profile web add threadharbor
dsh --profile web
```

当前仓库可直接从源码链接安装：

```sh
git clone https://github.com/goodjin/threadharbor.git
cd threadharbor
corepack pnpm install
pnpm run build
dsh plugin --profile web add link:.
dsh --profile web
```

源码链接安装依赖这个 checkout 及其 `node_modules` 和 `lib`，不要在卸载前移动或删除目录。`npm run reference:checkout` 只创建被忽略的 `reference/deepseek-harness/`，用于开发时核对公开 API；运行和打包均不需要该参考目录。

装好后 agent 不会自动出现：每个 agent 需要在 profile 组合里加一条 preset 行（`@deepseek-ai/dsh-agent-preset` 内嵌 `@goodjin2/dsh-acp-agent`），写明 `presetId`、`agent` 与连接方式。配置支持可选的 `args`；省略时按 `agent` 补上它说 ACP 所必需的默认参数（cursor 是 `acp --trust`，qoder 是 `--acp`），显式写了则完全以配置为准。qoder 子进程还会剥掉 IDE 注入的 SDK 入口环境变量（`QODER_*`、`CLAUDE*`、`VSCODE_*` 等），否则从 Qoder IDE 终端启动时会直接退出。

`@goodjin2/dsh-acp-agent` 不在本仓库的软链范围内，profile 需单独引用它的 checkout：在 profile 的 `package.json` 依赖里加 `"@goodjin2/dsh-acp-agent": "link:~/github/dsh-plugins/dsh-acp-agent"` 再 `pnpm install`（bundle 组合里 `@goodjin/...` 的行都指向它）。agent 相关宿主插件行（`roster-filter`、`zcode-quota`、`mermaid-asset`）也在那个仓库的 patch 里，要一并装。

preset 行注册后，agent 的模型会进全局模型目录，从模型列表即可切换；binding 上的 `hideFromRoster: true` 让 `threadharbor-roster-filter` 按标记把这些 preset 从选择器名册里隐藏（切换机制依赖注册本身，不能直接删行），细节见 [docs/install-plugins.zh.md](docs/install-plugins.zh.md)。

## 真机活测

独立仓库里的 live 测试会拉起真实的 agent 二进制跑完整回合，默认跳过：

```sh
cd ~/github/dsh-plugins/dsh-acp-agent && THREADHARBOR_LIVE_ACP=1 npx vitest run tests/live.spec.ts
```

需要 PATH 上有 `claude-agent-acp`、`codex-acp`、`cursor-agent`、`grok` 和 `qoderclicn`（国际版为 `qodercli`）；可用 `THREADHARBOR_CLAUDE_ACP` / `THREADHARBOR_CODEX_ACP` / `THREADHARBOR_CURSOR_ACP` / `THREADHARBOR_QODER_ACP` 覆盖二进制路径。Qoder 需先在本机完成一次 `qoderclicn login`。活测驱动真实模型，一轮要几十秒。

## 仓库结构

```text
packages/dsh-host-federation/  跨主机汇总的库与宿主插件：主机身份、设置存储、Tailscale 桥、SSH 部署、同源网关
src/client/                   浏览器联邦 UI（主机面板、跨机侧栏、右侧边栏的四个入口、手机配对、SSH 部署界面），由 dsh.client 角色构建
tests-client/                 浏览器联邦 UI 的测试
tests/wiring.spec.ts          「代码对」与「代码跑得到」分开检查；到不了的模块登记在 KNOWN_UNWIRED
cordis.patch.yml              安装到 DSH Web profile 的标准 bundle patch（多主机宿主插件 + 浏览器 UI）
reference/                    被 Git 忽略的 DeepSeek Harness 参考源码
```

设计说明见 [docs/design/dsh-multi-host-migration.md](docs/design/dsh-multi-host-migration.md)，各 agent 的对接实测见 [docs/agent-acp/](../dsh-acp-agent/docs/agent-acp/README.md)，AgentHarbor/SessionPort 对比见 [docs/landscape.zh.md](docs/landscape.zh.md)。主机添加、SSH 部署与失败排查见 [docs/ops.zh.md](docs/ops.zh.md)（[ssh-deploy.zh.md](docs/ssh-deploy.zh.md) 为 API 与状态机补充）。手机端（Android）的通道、配对与手机页见 [docs/mobile-client.zh.md](docs/mobile-client.zh.md)。zcode 与 minimaxi 两组模型贴着 ZCode 与 MiniMax Code 两个上游走，依赖哪些上游事实、上游更新时如何判断要不要跟，见 [docs/upstream-sync.zh.md](docs/upstream-sync.zh.md)。

## 开发检查

```sh
npm run typecheck          # 宿主侧
npm run typecheck:client   # 浏览器侧
npm run test               # 宿主侧
npm run test:client        # 浏览器侧
npm run build              # 宿主侧 + 浏览器侧 + verify-client-build
```

`npm run test` 里包含 wiring 检查：凡是从宿主加载入口走不到、又没有在 `KNOWN_UNWIRED` 登记说明的模块，测试直接失败。`npm run build` 末尾跑 `verify-client-build.mjs`：浏览器产物必须自注册、单文件、携带源码声明的全部导出。

## 本地开发与双通道

`scripts/dev.sh` 管理本地 DSH Web 开发实例，动作 `start | stop | restart | status`，目标只有 `web | all`（hostd 目标已随阶段 6 删除）：

```sh
scripts/dev.sh status            # 默认 channel test，端口 3081
scripts/dev.sh restart web       # 重启前先 npm run build
```

常用覆盖变量见脚本头部注释：`THREADHARBOR_DSH_BIN`、`THREADHARBOR_CHANNEL` / `THREADHARBOR_WEB_PORT` / `THREADHARBOR_DSH_HOME` 等。web 的日志/pid 在 `$DSH_HOME/threadharbor-runtime/{web.log,web.pid}`。

stable / test 双通道发版规范见 [docs/release-channel.zh.md](docs/release-channel.zh.md)。原来的按频道补丁文件 `deploy/channels/<channel>.patch.yml` 已随 hostd 部署一起删除；`dev.sh` 与 `release-channel.mjs` 现在把补丁当可选项——目录里有就用，没有就以 profile 自己的组合启动。

## 安全原则

- 凭据不经过浏览器：agent 用自己机器上的登录态，Web 侧只见会话内容。
- 权限决定权在人：外部 agent 的权限请求走 DSH 审批服务，桥接层宁可拒绝错、不可放行错；没有审批服务时全拒。
- 配置只声明 agent 入口（`url`，或 `command` + 可选 `args`），浏览器不能提交可执行文件或 shell。
- MIT License。


## Version anchor tags

This repo participates in the container's DSH version-correspondence mechanism: every
plugin repo carries tags named `dsh-<dsh版本>` (e.g. `dsh-0.2.2-rc.1`), each an annotated
tag recording the dsh version it was verified against, the check result, and the date.
The tag is the immutable "known-good coordinate" of that dsh version — a snapshot of
`main` taken the moment the whole-plugin row check went green on every installed host.

- **Why tags instead of releases**: the desktop app reads this checkout by path and the
  web install pulls `repo#ref` — a git tag is already the furthest installable form, so
  no npm publish or GitHub Release is needed.
- **Rollback**: `scripts/pin-to-dsh.sh 0.2.2-rc.1` (from the container) checks out the
  tag in every repo at once; `scripts/check-host-rows.mjs --report` shows which repos are
  on the anchor for the running dsh version.
- **Do not move or delete a `dsh-*` tag**; it is a rollback coordinate. A follow-up fix on
  the same dsh version adds a `-p2` (then `-p3`) suffixed tag instead.
- New tags are cut after each dsh upgrade, as step 4 of the upgrade runbook — see the
  container's `AGENTS.md` for the full flow.
