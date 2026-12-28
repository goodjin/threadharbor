# 左侧会话列表树形化：Router 子会话嵌套在父会话下（实施方案）

- 日期：2026-12-21（初稿）；2026-12-21 修订稿 v4（按复审记录 `da7389dc-2114-423e-8a4d-e20dfa0ab6bd` / `d0c0ac50-7225-4bef-ba6f-216a8356e761` 修订：§4.3 路径 B 按官方语义真正写入持久化键并加还原、§4.4 C4 改为单条代理贡献、§4.7 多层递归与父行箭头独立格、§8 测试口径同步）；2026-12-21 修订稿 v2（按设计找茬报告 `fc5218a1-8152-44a3-b97b-e710138638f9` 修订，五处阻断 B1–B5 与五项非阻断 N1–N5 全部处理，见附录 A）；2026-12-21 修订稿 v3（按设计复核记录 `8710557a-f10c-433f-8baf-d05be36a274e` 修订：§4.6 基线时刻与手动收起保留、§4.4 C5 双向同步、§5.1 写入路径保留 `parentSessionId`、§10 D5 口径、§4.3 C2 已核实、§4.4 C3 / C4 实现注意、§4.1 客户端服务声明补齐）；2026-12-24 补记 v5（左栏外壳按官方 `ui-sidebar` 0.3.0-rc.2 重新复制：§4.2 类型依赖升级、兼容层删除，§4.8 外壳的复制范围与设计差异、窄屏浮层与官方抽屉的分工，§8 / §9 同步）；2026-12-25 补记 v6（按用户「展开后使用树形线将各会话连接起来」要求：§4.7 子行连接线改为 `├` / `└` 肘线方案——`::before` 祖先竖线 + `::after` 对角渐变肘线、`data-tree-last` 区分末位子行）；2026-12-26 补记 v9（用户第三轮改造：每行一枚「角色图标」替代原箭头+状态点——图标即展开按钮、活跃时图标呼吸+外圈旋转弧线（§4.7 v9）；树线只留「父→直接子」连接线、每级缩进改 2em、删跨层长树线（§4.7 v10）；行框改细单层、工作区分组栏加框+底色、活跃会话行加低透明底色、子会话徽标去外框（§4.7 v11）；2026-12-26 补记 v12（用户第五轮：整行缩进改 `margin-inline-start` 让图标+框整体右移、角色图标移到框外（`.roleIconCell` + 内层 `.rowBox`，边框/底色/活跃 wash 都落在框上）、徽标去活跃小圆点删 `childBadgeDot`/`treeActiveChildren`（§4.7 v12））；2026-12-26 补记 v14（用户第七轮：行框再细化——`.rowBox`/`.rowBox.selected` 内描边由 1px 改为发丝线 0.5px，token 不变，`.projectRow` 不动，测试与 §4.7 口径同步）；2026-12-26 补记 v15（用户第八轮：框宽自适应——`.rowBox` 由 `flex: 1` 改 `flex: 0 1 auto` 内容自适应并加 `padding-inline: 8px`、父行徽标/`.rowResting`/`.rowActions` 移出框成为行兄弟，测试与 §4.7 口径同步））
- 角色：架构设计工程师
- 任务记录：`d32cc046-a250-4fb2-a874-f1acf0bccecd`
- 事实依据：桌面版已装 DSH 的客户端包源码（`@deepseek-ai/dsh-client-ui-workspace`、`ui-slots`、`ui-renderer`、`ui-context-menu`、`shortcuts`、`ui-sidebar`、`dsh-api-session-controller`，均为 0.3.0-rc.2），以及桌面主进程 `app.asar/lib/main.js`、预加载 `lib/preload-app.cjs`。v2 的行号是 2026-12-21 用只读方式直接从 `app.asar` 解出后核对的（与 `/tmp/dsh-asar-src` 的解包结果逐文件一致）。`threadharbor` main `313bad8`，dsh-router 当前工作区。
- 本仓 `threadharbor/reference/deepseek-harness/` 是 0.2.0-rc.2 的旧参考，与已装版本不一致，**不要**拿它当复制源。

## 1. 结论

唯一推荐路径不变：**threadharbor 的侧栏外壳不再声明 `sidebar.workspaces`**，官方列表条目因此永远不会注册（槽位核心对没被声明的孔是静默等待，不报错）。外壳改声明一个自有孔 `threadharbor.sidebar.sessionTree`，把复制改造的树形浏览器注册进去；树形浏览器用官方原名、原规格声明官方列表的五个子槽，再加一个数据源孔 `threadharbor.sessionTree.sources`。dsh-router 在场时往这个孔里注册一个不渲染可见内容的条目，把「Router 派出的子会话清单」推给树形浏览器。

v2 相对初稿改了五处做法，都是源码核对后发现初稿行不通的：

1. 子行主标题改为**会话标题**，角色名作小标签（用户已定）。
2. 归档提示条里的「显示已归档」是官方代码写官方视图状态；复制件改为**在官方视图动作对象上做一层转发**，让这次写入同时落到复制件自己的视图状态（§4.4 C5）。
3. 展开规则重写：手动收起按父会话记住，不再被「选中会话一变」清掉（§4.6）。
4. 分叉落位不再从会话快照猜（已装版本的分叉子会话在会话清单里**没有**父会话字段，猜不出来），改为**在官方写入分叉落位的那一刻转发到复制件的存储**（§4.3 C2）。
5. 新自有孔必须带上滚动钩子的 inject，并由外壳以 `hookContext` 传入同一个钩子（§4.1）。

另外两处按找茬意见改了写法：⌘K / ⌘O 的按键补偿在 macOS/Windows 桌面版上收不到 DOM 按键，改为**桌面走原生键盘桥、网页版与 Linux 桌面走 window 冒泡阶段监听**两套适配（§4.4 C3）；工作区「…」菜单继续用官方共用弹层，但官方两项动作无法从插件改写，改为**复制件自有菜单目标种类 + 代理转发官方与第三方动作**（§4.4 C4）。

- 不需要改 profile，不需要停用任何官方注册。`ui-workspace` 插件照常加载：导航服务、七个快捷键的注册、会话菜单贡献、行尾按钮条目、改名对话框、归档确认框、提示条都在。
- 代价是官方列表条目带进来的几条私有通道没人消费，要在复制件里补（§4.4）。
- 复制量约 6700 行、15 个文件（§4.2）。

| 需求 / 验收 | 设计决策 | 验证方式 |
| --- | --- | --- |
| 真正的树形列表，顶层行为不变（验收 1、2） | 复制官方浏览器并改造；五个官方子槽原名声明；新孔带滚动钩子（§4.1、§4.2） | 渲染测试；实机看分组、拖拽、置顶、归档、搜索、空白会话、行首与悬停条目 |
| 只画 Router 子会话（验收 3） | 数据源孔 + 契约里的父会话 id（§4.5、§5） | 纯函数测试：非 Router 子会话不进树；父行「n 个子智能体运行中」不变 |
| 点子行在中间整页打开（验收 4） | 子行点击调 `ctx.uiWorkspace.openSession`（§4.7） | 渲染测试断言调用；实机 |
| 默认收起、自动展开、祖先展开（验收 5） | 展开状态机 R0–R3（§4.6） | 状态机单测 |
| ⌘K / ⌘O 可用（验收 1） | 桌面原生键盘桥 + 网页冒泡监听两套适配（§4.4 C3） | 适配器单测；实机桌面与网页各走一遍 |
| 工作区菜单重命名、删除可用且不重复（验收 1） | 自有目标种类 + 代理转发（§4.4 C4） | 解析单测；实机看菜单只有一份且可用 |
| 归档过滤与「显示已归档」（验收 1） | 官方视图动作转发（§4.4 C5） | 单测断言转发；实机 |
| Router 缺席降级；派发后无需刷新（验收 6） | 孔没声明时数据源静默等待；轮询 + 会话变化触发（§5.2、§5.3） | 缺席测试；实机派发后 5 秒内出现子行 |
| 窄轨、嵌入、手机、回滚开关（验收 7） | 外层契约不变；回滚两步（§4.8） | 渲染测试；实机 |
| 两仓门禁（验收 8） | §8 的单测清单 | 各仓自己的门禁全绿 |

## 2. 设计依赖的事实

### 2.1 槽位机制

- 往没被声明的孔注册会抛错（ui-slots `src/client/index.ts:1271`）；single 孔同优先级重复注册抛错（1283）；条目的 `children` 里声明一个已被别人声明的 key 会抛错（1318–1321）。
- `ctx.slots.inject(key, cb)` 在孔没被声明时**静默等待**，不报错（ui-renderer `registry.ts:228–289`）；回调抛错则这条注入永久作废。
- 条目只能渲染自己在 `children` 里声明过的子槽（`scoped-slots.tsx:72–90`，否则 `SlotOwnershipError`）。所以遮蔽官方条目行不通：遮住它，就没人能画它的子槽。
- 条目的 `store` 是自带座位，所有者渲染时不传（官方 `SidebarRoot.tsx:427` 的 `renderSlot` 只传 props 和 `hookContext`）。
- 官方只有 `ui-sidebar` 声明并渲染 `sidebar.workspaces`（`ui-sidebar/src/client/index.ts:105`、`SidebarRoot.tsx:427`）。这一行由本包 `cordis.patch.yml` 停用（`disabled: true`），当前实际声明者是 ForkSidebar。已装的第三方插件产物里没有声明这五个子槽的（grep 无命中）。

### 2.2 钩子随孔传递的机制（v2 新增）

- 孔声明里的 `inject` 可以是一组「钩子工厂」：`{ hooks: { <钩子名>: (standard, hookContext) => 钩子 } }`（ui-renderer `scoped-slots.tsx:27`）。渲染条目时槽位核心对每个钩子名调 `factory(standard, hookContext)`，结果作为标准钩子 prop 交给条目（`scoped-slots.tsx:268-273`）；钩子名 `sectionScroller` 对应的 prop 是 `useSectionScroller`。
- `hookContext` 由渲染方在 `renderSlot(name, props, { hookContext })` 的第三个参数里给（`scoped-slots.tsx:1474-1475`）。孔声明了带上下文的钩子而渲染时没给 `hookContext`，槽位核心直接抛 `SlotAssemblyError`（`scoped-slots.tsx:688-690`）。
- 官方外壳的接法：`ui-sidebar/src/client/index.ts:30` 的孔 inject `hooks: { sectionScroller: (_standard, { useSectionScroller }) => useSectionScroller }`，`SidebarRoot.tsx:189` 用滚动接力的 `useSectionScroller` 组成 `hookContext` 传给 `sidebar.workspaces`。
- 官方浏览器挂载即调 `useSectionScroller()`（`WorkspaceBrowser.tsx:1141`），拿不到就是渲染期抛错，整块列表出不来。

### 2.3 官方列表的注册与私有通道（ui-workspace `src/client/index.ts`）

- 169–171：官方只建一个视图状态实例 `viewInstance`，浏览器条目和 `UiWorkspaceService` 共用它的 `actions` 对象。
- 175–177：`new UiWorkspaceService(ctx, …, viewInstance.actions, notify, …)`；服务在 `navigation.ts:208` 以 `super(ctx, 'uiWorkspace')` 注册成 `ctx.uiWorkspace`，构造参数里的 `view` 在运行时是实例上的普通字段（`navigation.ts:204`，类型上标了 private）。
- 282–283：七个快捷键在 apply 层注册（`shortcuts.ts`）。`session.search` 拨动私有计数器 `searchRequest`，`workspace.add` 拨动 `addRequested`（`shortcuts.ts:38–39, 85–91`），只有列表条目读（406–407）。`session.rename` 拨动 `renameTarget`，由帧级 `shell.overlay` 的改名对话框读（216–223），不依赖列表。
- 292–303：会话菜单的「分叉」调 `uiWorkspace.forkSession(sessionId, 埋点回调, { allowMigration: false })`；快捷键 `session.fork`（`shortcuts.ts:98–112`）直接调 `navigation.forkSession(target.id)`。两条路都经过 `navigation.forkSession`。
- 316–327：提示条动作 `undoArchive`（调服务）、`showArchived`（**写官方视图状态** `viewInstance.actions.setArchivedFilter('show')`，318）、`openForkSource`（调服务）。
- 332–337：工作区菜单的重命名、删除动作写私有请求 `workspaceActionRequest`，只有列表条目消费（410）。
- 347–388：工作区菜单贡献 `workspace.rename`（order 100）、`workspace.archiveAllSessions`（250）、`workspace.delete`（300）在 apply 层注册，目标种类 `workspace`。
- 389–412：列表条目自己的注入面（`workspaceActionRequest`、`contextMenuOpener`、`directoryFlow`、快捷键状态）是条目私有的，别的条目拿不到。
- 419–434：注册 `sidebar.workspaces`，同一次注册里声明五个子槽：`sidebar.workspaces.directoryFlow`（single/root）、`sidebar.workspaces.session.row.action`（list/root）、`sidebar.session.row.leading` 与 `sidebar.session.row.trailing`（list/root/inline）、`sidebar.session.row.hover`（list/root）。
- 435–449：`contextMenu.content` 的 `session` 条目（SessionMenu）声明 `sidebar.workspaces.session.menu.item`；会话菜单动作在 apply 层注册，不依赖列表条目。行尾按钮 `archive`（order 100）、`pin`（order 200）在 apply 层注入。
- 451–462：改名对话框、归档确认框、行提示条（`workspace.row-toast`，声明 keyed 孔 `workspace.toast`）都是帧级 `shell.overlay` 条目，不依赖列表。

### 2.4 分叉是怎么创建并落位的（v2 新增）

- `navigation.ts:340-355`：`forkSession(sessionId, onCreated?, options?)` 调 `this.sessions.fork({ sessionId, increaseTitle: true, onCreated: childId => { onCreated?.(childId); this.placeFork(childId, sessionId) }, … })`。
- `dsh-api-session-controller` 客户端 `src/client/sessions/service.ts:483-515`：`fork` 先把子会话并进会话清单（`this.projectList()`），**紧接着**同步调 `opts.onCreated?.(childId)`，再给子会话改「(n)」标题。
- `navigation.ts:362-371`：`placeFork` 用当时的会话与工作区快照算出参数，调 `this.view.placeForkOrder(childId, sourceId, pinOrderAccounts(items, sourceId), pinOrderSource(...))`——这就是官方写入分叉落位的那一刻，写的对象是 §2.3 的 `viewInstance.actions`。
- **会话清单里认不出分叉子会话**：`manager.ts:553-557` 创建子会话占位摘要时，只有 `origin === 'side'` 的子会话才记 `parentSessionId`；普通分叉的子会话既没有 `parentId` 也没有 `origin`，和一个新建的空会话长得一样。所以初稿「观察快照里带 parentId、非 subagent 的新会话」这条规则永远匹配不到分叉。

### 2.5 快捷键的两条派发路径（v2 新增）

- `dsh-client-shortcuts/src/client/index.ts:76-80`：桌面 macOS/Windows 时 `installKeyboard(window, registry, …, native = true)`；其余环境 `native = false`。
- `dom.ts:91`：`native` 为真时 DOM 按键路径**不派发**已注册命令，只喂固定序列；`native` 为假时在 `window` 冒泡阶段派发（`dom.ts:92-93, 99-100`）。
- 桌面主进程 `app.asar/lib/main.js` 的 `installDesktopShortcuts`：`scopedDesktop = windows || macos`；`before-input-event` 命中已注册按键后 `event.preventDefault()`，页面收不到这个 keydown，改经 IPC `shortcutsInput` 送到渲染进程。渲染侧 `native.ts:15-31` 收到后按当前焦点与弹层算出上下文，调 `registry.dispatch`，桌面 macOS/Windows 下忽略输入区域与弹层限制（`registry.ts:161-162, 169`）。
- 渲染侧拿 IPC 的入口是预加载暴露的 `window.dshDesktop.keyboard.subscribe(listener)`（`lib/preload-app.cjs`），返回取消函数；消息形如 `{ kind: 'keyboard' | 'iframe' | 'webview' | 'menu', revision, frameName, code, secondCode?, repeat, control, alt, shift, meta }`，接收方要核对 `revision` 与当前快捷键配置一致（`native.ts:18`）。
- 有效按键在目录里：`ctx.shortcuts.catalog` 的每一行带 `binding`（已含用户改键，`registry.ts:119-129`）、`modified`、`issue`、`conflicts`；有冲突或加载中时该行不可用（`registry.ts:122-126`）。
- `observeFixedInput` 走不通：原生路径只向固定序列监听者发 `reset`（`native.ts:19`），不发 keydown。

### 2.6 右键菜单的注册与解析（v2 新增）

- `ui-context-menu/src/client/registry.ts:44-61`：同一目标种类下重复 id 抛错。`resolve(target)` 每次开菜单生成一个独立实例，按 `target.kind` 过滤贡献（74），动作 id 形如 `<encodeURIComponent(贡献 id)>/<encodeURIComponent(动作 id)>`（109、115），视图里去掉 `run` 与 `failureLabel`（112–113）；`select(id)` 只执行本次解析里登记的回调（161–169）。
- 共用弹层（`index.ts:115-137` 的 `show`）直接调闭包里的 `registry.resolve`；工厂按钮 `contextMenu.button` 的 `toggle` 调 `contextMenus.open`（`index.ts:139-149`）。插件侧没有任何口子能替换或隐藏别人已注册的动作。
- `ctx.contextMenus.resolve(target)` 是公开接口，返回 `MenuResolution`（`types.ts:111-123`）：`source`（动作视图快照）、`ready`、`select`、`dispose`。文档写明用于「不开共用弹层、自己解析一个内嵌菜单」。
- 目标种类 `workspace` 的贡献者不止 ui-workspace：`dsh-client-ui-open-in-app` 注册了 `open-in-app.workspace`（order 200，「在文件管理器中显示」，`lib/client.js`）。所以不能靠「换一个目标种类、只重注册三项」来绕开官方两项，否则会丢掉这一项和第三方贡献。

### 2.7 官方列表的数据与行

- `tree.ts`：`sessionVisible` 对 subagent、side 来源一律返回 false（249–256）；`runningChildCount` 读 `projectionsBySession[parentId].values.subagentCatalog`（401–404）；`deriveGroups`（451）、`deriveFlat`（524）、`deriveSearchResults`（600）。
- 会话目录 `subagentCatalog` 只增不减：`manager.ts` 的 `applyMutation` 对目录只做追加，已结束的子会话不会从目录消失（找茬报告已核实）。目录里的子会话由 `service.ts` 的 `projectList` 并进 `ctx.sessions.list.byId`，带 `parentId: <父会话 id>`、`origin: 'subagent'`、`displayTitle`。
- 视图状态 `stores.ts`：持久化键 `dsh.workspace.view.v5`（98）；`pinSessionOrder`（127–133）、`placeForkOrder`（134–145，只对手动排序生效、子会话已在顺序里时跳过）、`setArchivedFilter`（146）。
- 官方列表自带归档过滤入口：视图选项菜单 `ViewOptionsMenu` 的「隐藏 / 显示 / 只看已归档」（`WorkspaceBrowser.tsx:144-185, 1336-1339`），写的是列表自己的视图状态。
- 行结构 `Rows.tsx:636–700`：行首状态格或 leading 槽 → 标题（双击改名）→ 时间与状态、trailing 槽、置顶标记 → 「…」菜单按钮（`contextMenu.button` 工厂，678）与 row.action 槽；整行包在悬停卡片里（405 渲染 hover 槽）；行上挂着拖拽处理。工作区头的右键与「…」按钮传的目标是 `{ kind: 'workspace', value: { workspaceId, path, displayTitle } }`（221、244–245）。
- 点子会话整页打开是官方能力：`navigation.ts:309-311` 的 `openSession` 走 `replaceMain(…, 'reveal')`，会记下 `subagentAddress`。
- 提示条：`toast/register.ts:21-45` 的归档提示带两个动作——「撤销」（调服务，正常）和「显示已归档」（`filterAction.onClick` → `actions.showArchived()`，40–44）；三个归档类 key 的条目绑着官方视图实例 `store: viewStore`（114–118），`ArchiveToastEntry` 读它的 `archivedFilter` 决定是否显示「显示已归档」（`Toast.tsx:21-31`）。其余提示条要么没有动作，要么动作只调服务（「打开源会话」，`register.ts:105-113`）。

### 2.8 dsh-router 的记录

- 分工记录落盘在 `<base>/roots/<sha256(rootSessionId)>/tasks/<taskId>/<recordId>.json`。现有读接口强制按根会话查，没有「列出全部根」的接口。
- 记录样例：`{ kind: 'assignment', taskId, rootSessionId, id, title: '调研员：…', body, createdAt, updatedAt, workLabel: '待处理', sessions: [{ sessionId, label: '调研员' }] }`。角色名在 `sessions[].label`，工作状态在 `workLabel`；记录里目前没有父会话 id。
- 派发时父会话是已知的：`dsh-router/src/collaboration/dispatch.ts:1048` 的 `const parentSessionId = agentId(parent)`。
- 浏览器侧 `collaboration-store.ts` 没有轮询；全仓没有 SSE，也没有可订阅的宿主事件。

## 3. 方案总览

### 3.1 装配

```
ForkSidebar（threadharbor，fork 开关开）
├─ 声明并渲染 threadharbor.sidebar.sessionTree        ← 新的孔
│    │   孔声明带 inject: SIDEBAR_SECTION_INJECT（滚动钩子工厂）
│    │   渲染时传 { hookContext: sectionHookContext }（与现在给 sidebar.workspaces 的同一个）
│    └─ 树形浏览器（复制改造），自带一份视图状态
│         ├─ 声明 sidebar.workspaces.directoryFlow       官方原名
│         ├─ 声明 sidebar.workspaces.session.row.action  官方原名
│         ├─ 声明 sidebar.session.row.leading            官方原名
│         ├─ 声明 sidebar.session.row.trailing           官方原名
│         ├─ 声明 sidebar.session.row.hover              官方原名
│         └─ 声明 threadharbor.sessionTree.sources       ← 新的孔
│              └─ dsh-router 的数据源条目（不渲染可见内容；没有它就空着）
└─ 不再声明 sidebar.workspaces
     └─ 官方浏览器条目：永远等不到声明，静默不注册
```

### 3.2 为什么不需要改 profile、不需要停用官方注册

官方列表是通过 `ctx.slots.inject('sidebar.workspaces', …)` 注册的（`index.ts:419`）。只要没人声明这个孔，这条注入就一直等着，既不报错也不注册。声明权现在在 ForkSidebar 手里，把它换成自有孔即可。`ui-workspace` 的其余注册都在 apply 层，与列表条目无关（§2.3）。

### 3.3 被排除的方案

| 方案 | 不采用的原因 |
| --- | --- |
| 按 priority 遮蔽官方条目 | 遮住之后没人能画它的子槽，第三方行标记会消失（§2.1） |
| 抢先声明子槽，让官方注册抛错 | 抛错有声音、该次注册永久作废，还依赖加载时序 |
| 停用整个 `ui-workspace` | 会丢掉导航服务、快捷键、会话菜单、对话框 |
| 手工读 `ctx.slots.entries` 渲染 | 绕过注入、store、locale 与错误边界 |
| 改孔的 kind | 会改变别人已注册条目的行为 |
| 声明 `sidebar.workspaces` 只为拿到官方视图实例、不渲染 | 官方条目会一并声明五个子槽，复制件再声明就重复抛错（§2.1） |
| 分叉落位靠观察会话清单 | 分叉子会话在清单里没有父会话字段（§2.4） |
| ⌘K / ⌘O 只挂 window 冒泡监听 | macOS/Windows 桌面版页面收不到这两个按键（§2.5） |
| ⌘K / ⌘O 用 `observeFixedInput` | 原生路径只发 reset，不发 keydown（§2.5） |
| 工作区菜单自绘弹层 | 丢掉官方弹层的图标、禁用态、键盘导航、失败文案（找茬 N2） |
| 工作区菜单换成自有种类、只重注册官方三项 | 会丢掉 `open-in-app.workspace` 与第三方贡献（§2.6） |
| 用浏览器侧服务（cordis `ctx.set`）做登记口 | 客户端半边没找到用 `ctx.set` 提供服务的先例，未核实，不作为设计基础 |
| 用 `provideRoot` 根钩子做登记口 | 语义未核实；而且官方列表用到的钩子是条目私有的 |

## 4. threadharbor 侧

### 4.1 槽位与注册

- `src/sidebar-fork/register.ts`：
  - `SIDEBAR_SECTION_INJECT`（37–44）原样保留。
  - `SIDEBAR_FORK_CHILDREN` 去掉 `'sidebar.workspaces'`，加上 `'threadharbor.sidebar.sessionTree': { kind: 'single', scope: 'root', inject: SIDEBAR_SECTION_INJECT }`。
- `ForkSidebar.tsx:283-290`：把 `renderSlot('sidebar.workspaces', { wide, expandSidebar }, { hookContext: sectionHookContext })` 改成渲染 `'threadharbor.sidebar.sessionTree'`，props 与第三个参数**原样不动**。`sectionHookContext` 仍是 139–145 用滚动接力做出来的 `{ useSectionScroller }`。
- 接法的因果（§2.2）：孔声明的 `inject` 告诉槽位核心「这个孔有带上下文的钩子 `sectionScroller`」；外壳渲染时给的 `hookContext` 被喂给钩子工厂，工厂从里面取出 `useSectionScroller` 交给条目。两样缺一不可：少了 inject，条目拿到的 `useSectionScroller` 是 undefined，`WorkspaceBrowser.tsx:1141` 调用即抛错；少了 `hookContext`，槽位核心直接抛 `SlotAssemblyError`。
- 新建 `src/sidebar-fork/session-tree/register.ts`：往新孔注入并注册树形浏览器。条目 id 用 `threadharbor.session-tree-browser`；`children` 按 §3.1 声明；`store` 用复制来的 `createWorkspaceViewStore()`（§4.3）；条目自己的 `inject` 只提供浏览器业务回调（对应官方 `browserInjected`，`index.ts:389-412`），**不要**在条目 inject 里再声明一次 `sectionScroller` 钩子（那会与孔声明的重复）。
- 复制件用到的浏览器服务比 threadharbor 现在声明的多（`shortcuts`、`contextMenus`、`remoteAccess`、`workspaces` 等，以复制件实际用到的为准），需要补进注册处的客户端 `inject` 与 `package.json` 的 `dsh.client.inject`，保证宿主客户端模块图里这些服务先到（不改依赖版本，不属于依赖变更）。
- **不得**声明 `sidebar.workspaces.session.menu.item`，它由官方 SessionMenu 条目声明。行上继续用 `contextMenu.button` 工厂开菜单。
- 实现第一步先做一次全量核对：已装客户端包里，除官方浏览器外没有别的在册条目声明这五个子槽。已确认第三方插件产物无命中，官方包里 `sidebar.workspaces` 只有 ui-sidebar 声明而它已被覆盖层关掉。若发现别的声明者，复制件的声明会抛错，要退回讨论。

### 4.2 复制清单与改名规则

| 文件（已装 0.3.0-rc.2） | 行数 | 说明 |
| --- | --- | --- |
| `rows/WorkspaceBrowser.tsx` | 1480 | 主体；树形改造的渲染接入点（`treeBody` 三处：685、753、884） |
| `rows/Rows.tsx` | 709 | 会话行；父行加展开箭头；工作区头菜单改传自有目标种类（§4.4 C4） |
| `tree.ts` | 684 | 推导；保持原样，树形推导放新模块 |
| `locales.ts` | 1136 | 文案；新增树形文案 |
| `contract/slots.ts` | 590 | 孔类型；改成 fork 自有声明；补自有菜单目标种类 |
| `WorkspacePicker.tsx` | 313 | 它声明的是 `conversation.hero.workspace.directoryFlow` 与 `workspace.picker.directoryFlow`，与本方案不冲突 |
| `stores.ts` | 152 | 视图状态；改持久化键 |
| `WorkspaceDialogs.tsx` | 141 | 工作区重命名 / 删除 / 添加对话框 |
| `RenameSession.tsx` | 95 | 复制件自带的行内改名对话框 |
| `toast/Toast.tsx`、`toast/register.ts`、`contract/toast.ts`、`RowActionToast.tsx` | 44 / 136 / 68 / 14 | 复制件自带的提示条面（§4.4 C5） |
| `recent-views.ts`、`pin-order.ts`、`derived.ts`、`path-suffix.ts` | 155 / 51 / 26 / 27 | 按导入闭包带 |
| `rows/WorkspaceBrowser.module.css`、`rows/Rows.module.css` | 649 / 489 | 样式；子行样式另建文件 |

规则：

- 来源是已装 0.3.0-rc.2 的解包源码，不用 reference 目录。
- 放在 `src/sidebar-fork/session-tree/browser/`，文件名、组件名、CSS 模块类名都不改，减少对照成本。
- 每个文件头写注释：来源包与版本、解包日期、本地改动逐条、升级时怎么对照。
- 不复制：`index.ts`（换成 fork 的 register）、`navigation.ts`（只有 `contract/slots.ts` 用它的 `StartSessionOptions` 类型，该类型在复制件的 contract 里就地声明）、`recent-views.ts`（只有 `navigation.ts` 用）、`shortcuts.ts`（不能重注册）、`context-menus.tsx`、`SessionMenu.tsx`（apply 层官方注册，保留）。
- `ArchiveSession.tsx`、`PinSession.tsx`：行尾按钮是官方 apply 层条目，照常渲染进复制件的 row.action 槽，不复制；归档确认框同理——复制件没有任何会发起归档的回调，官方那一份是唯一会弹的，不复制。
- **类型依赖（2026-12-24 已升级）**：threadharbor 的 `@deepseek-ai/*` 开发依赖原先钉在 0.2.0-rc.2、落后于已装的 0.3.0-rc.2，初版靠 `src/sidebar-fork/session-tree/compat-0.3.0-rc.2/` 这层编译期声明桥接。现已全部升到 0.3.0-rc.2（开发依赖写精确版本，`engines.dsh` 与 peers 收成 `>=0.3.0-rc.2 <0.4`），兼容层整目录删除，`tsconfig.client.json` 的 `paths` 一并撤掉，复制件与外壳直接用官方类型。0.3.0 的包入口约定：包根是宿主装载入口（空 `apply`），浏览器代码在 `/client` 子路径，根的类型也指向客户端声明——所以**运行时**一律从 `@deepseek-ai/<包>/client` 取，只取类型时根与 `/client` 都行。仍然**不 vendor 任何运行时代码**：客户端产物只把 react / react-dom / immer / zustand / cordis / `dsh-client-store` / `dsh-client-ui-primitives`（根与 `/client`）留作外部模块，由宿主的模块表提供。宿主的客户端模块图若要求先到的包声明（`package.json` 的 `dsh.client.inject`），把复制件运行时真正 import 的宿主客户端包加进去。

### 4.3 视图状态与手动排序下的落位

- **C1 视图状态**：复制 `stores.ts`，持久化键改成 `dsh.workspace.view.v5.threadharbor`。首次创建时从官方键读一份做种子（用官方键再建一个只读实例读一次 `getSnapshot()`，不写它），之后只写自己的键。不用同一个键：官方 store 实例还在，置顶和分叉时会写它，两份状态会互相覆盖。回滚后官方读自己的旧键，fork 期间的排序改动不带回，可接受。实现时核对：用官方键建第二个实例不会触发一次落盘写回（若会，改用只读方式读持久化内容）。
- **C2 置顶与分叉在手动排序下的落位（v2 重写，实现定稿 A+B）**：不再观察会话快照，改为**在官方写入的那一刻转发**。实现里做成 A 优先、B 兜底两条路径，由 `register.ts` 的 `wrapViewOrderForward` 承担：
  - 挂在哪一步：官方视图实例的 `actions` 对象（`index.ts:169-171`）同时被 `UiWorkspaceService`（`index.ts:176` → `navigation.ts:204` 的 `view` 字段）和官方提示条（`index.ts:318`）持有。官方置顶走 `navigation` 的 `pinSessionOrder`，分叉走 `forkSession` 的 `onCreated` → `placeFork`（`navigation.ts:348-351, 362-371`）→ `this.view.placeForkOrder(childId, sourceId, accountKeys, source)`。
  - **路径 A（优先）**：注册时用 `(ctx.get('uiWorkspace') as unknown as { view?: { actions?: ... } }).view?.actions` 取官方 `actions`；`view` 的 `private` 只是 TypeScript 的可见性标记，运行时实例上就是普通字段（cordis 对非函数、无跟踪标记的属性原样返回）。取到且 `placeForkOrder` / `pinSessionOrder` 都在时，在**官方 actions 上**包转发：保留原函数引用，先用完全相同的实参调原函数（官方行为保留），再把同样的实参写入复制件自己的独立 store。这样复制件的落位与官方在同一时刻、用同一份快照参数算出来，分叉子会话直接落在源会话上方，与官方一致。
  - **路径 B（兜底）**：取不到官方 `view.actions`（或 `placeForkOrder` / `pinSessionOrder` 任一缺失）时，改在**复制件自己的 actions** 上包转发：先调复制件原函数，再按官方 `stores.ts` 的 `pinSessionOrder` / `placeForkOrder` 语义，把结果写进官方持久化键 `dsh.workspace.view.v5`（`writePersistedOfficialOrder`）：先读整份顶层 JSON，只改 `sessionOrderByAccount`（`pinSessionOrder`：对 `source.members` 每个账户先用 `reconcileManualOrder` 整理，选中账户把新会话置顶并去重；`placeForkOrder`：仅 `orderBy === 'manual'` 时，对选中且尚无该子会话的账户算出 order、去掉 childId 后插到 sourceId 之前），其余字段（`orderBy`、`groupBy`、`groupExpansion`、`archivedFilter` 等）原样保留；官方键从未写过时不凭空创建。两份 store 始终是彼此独立的实例，互不共用同一对象，所以转发不会递归。
  - 防重复与还原：转发函数上打 `__threadharborForward` 标记，重复挂载不重复包；`wrapViewOrderForward` / `installArchivedFilterMemorySync` / `installArchivedFilterMirror` 都返回还原函数，在 `apply()` 里经 `ctx.effect` 注册，HMR/重载时把原函数放回去，不链式二次包装。两条分叉入口（会话菜单 `index.ts:292-303`、快捷键 `shortcuts.ts:98-112`）都经过 `navigation.forkSession`，一处转发全覆盖。
  - 测试口径：用两份真实不同的 store（`createWorkspaceViewStore` 各自 `create()`）验证——路径 A 官方行为保留、复制件 store 被写入、原函数实参一致、调用次数不放大（不递归）、重复包装不叠加、还原函数放回原函数；路径 B 复制件 store 与官方持久化键同时得到同一落位、其余字段保留、官方键缺席时不创建、`pinSessionOrder` 与 `placeForkOrder` 两条都覆盖。
  - 默认的「按更新时间」排序下两者都不起作用（`stores.ts:135` 的 `orderBy !== 'manual'` 直接返回），行为与官方一致。

### 4.4 私有通道的连带影响与补偿

| # | 通道 | 官方怎么走 | 复制件怎么处理 | 状态 |
| --- | --- | --- | --- | --- |
| C1 | 视图状态 | 官方 store，键 `dsh.workspace.view.v5` | 独立键 + 首次种子（§4.3） | 设计定 |
| C2 | 置顶 / 分叉在手动排序下的落位 | 官方服务写官方 `view` 动作 | 在同一个动作对象上转发到复制件 store（§4.3） | 设计定，入口可达性实现时核对 |
| C3 | ⌘K 搜索、⌘O 添加工作区 | 官方注册还在，拨动的私有计数器没人读 | 桌面走原生键盘桥、其余走 window 冒泡监听；按 catalog 有效按键匹配；驱动复制件自己的搜索框与添加对话框 | **已定**（用户选择：加补偿） |
| C4 | 工作区「…」菜单的重命名、删除 | 写私有请求，没人消费 | 继续用官方共用弹层；复制件的工作区头改传自有目标种类 `threadharborWorkspace`，该种类上只注册**一条代理贡献**：用 `ctx.contextMenus.resolve` 解析官方 `workspace` 目标并逐项转发（id 沿用原视图 id），官方的 `open-in-app.workspace`、归档与第三方贡献全部保留；只有 rename / delete 两项的 `run` 换成打开复制件自己的对话框 | **已定**（用户选择：复制件自带对话框，不出现两份；实现按代理转发落地） |
| C5 | 行内提示条与「显示已归档」 | 帧级条目，归档提示的「显示已归档」写官方视图状态 | 复制件自带提示条面（自己的 overlay 条目与 keyed 孔）；归档过滤在官方与复制件两份视图状态之间**双向同步**：官方 actions 可达时做内存态双向转发（`installArchivedFilterMemorySync`，复制件写与官方写都落到两个保存下来的纯写入器上，不递归），不可达时退回官方持久化键的顶层字段写回（`installArchivedFilterMirror`） | 设计定，内存态同步已实现并测试 |
| C6 | 行内双击改名 | 官方行调注入的 `requestRename` | 复制件自带改名对话框（复制 `RenameSession.tsx`，自己的状态与 overlay 条目 id）；确认时照官方 `renameSession` 的写法调一次 `sessions.using(…, { source: 'workspaceOperation' }, …)` | 设计定 |
| C7 | 导航服务：打开、新建、取消归档（归档当前会话、分叉、置顶则全部经官方原件发起） | 官方 apply 构造**唯一**的 `UiWorkspaceService`（`super(ctx, 'uiWorkspace')`），启动恢复时由它持有当前会话的 main-view 引用 | 复制件只调 `ctx.get('uiWorkspace')`，**不构造第二个实例**；官方服务缺席时注册层直接报错，不退回私有实例 | **已修**（2026-12-23 现场，见下） |

照常、不需要处理：会话行菜单六项、官方改名对话框（快捷键路径）、归档确认框、分叉与已读、目录选择流程、行首 / 行尾 / 悬停槽里的第三方条目、`workspace.archiveAllSessions`、提示条的「撤销」「打开源会话」（都只调官方服务，不写视图状态）。

**C7 的来由（2026-12-23 现场）。** 实现曾偏离本节：复制了 `navigation.ts` 并在注册层 `new` 了一份不继承 `Service` 的 `UiWorkspaceService`，行的打开 / 新建 / 取消归档都走它。主区显示哪个会话由 `dsh-client-ui-session` 的 `publishMain()` 按 `retainedBy.mainView` **引用计数**判定——当前会话只要还剩一份 main-view 引用就不换。两个服务实例各自启动恢复：持久化的「当前会话」是**真实会话**时，两边都走同步的 `replaceMain(saved)`，各攥一份引用；点 B 时复制件只放掉自己那份 A，官方那份 A 永远在，A、B 各剩一份，主区钉死在 A——此后点任何会话都切不过去，归档当前会话也清不掉主区。全新数据目录里不复现：没有持久化选择时两边的恢复都走 `beginNavigation()`，后到的把先到的取消，只剩一个持有者，所以只看「DOM 里出现了孔」的检查和全新 profile 上的手点都是绿的。

**C7 的纪律。** 复制件相对官方只多「父子树形」这层展示；凡是改变状态的动作，一律调官方已经注册好的服务或原件，不再起任何与官方并行的逻辑实例。交付和 DSH 升级后必须跑 `scripts/probe-session-navigation.mjs`（隔离实例里真实点击：先点一次让「当前会话」成为真实会话，刷新，再点另一行，主区必须换过去）。

**C3 的细节（⌘K / ⌘O）。**

- 匹配规则（两种环境共用）：从 `ctx.shortcuts.catalog` 取 `session.search` 与 `workspace.add` 两行；行不可用（`binding` 为空、`issue` 非空、`conflicts` 非空、配置仍在加载）时不处理。按键按注册表同样的方式比对：`code` 加四个修饰键（`registry.ts:156-159`），忽略 `repeat`，忽略输入法组合中的按键。用户改键、网页版默认键不同（网页版默认带 ⌥）都由 catalog 的有效按键自动覆盖，不另写默认键。
- 何时处理：桌面 macOS/Windows 与注册表一致，不看输入区域与弹层；网页版与 Linux 桌面按注册表的规则——输入焦点在终端时不处理，有弹层且不是侧栏时不处理（`registry.ts:161-162, 169`；两个命令的区域都是 page 与 editable，所以焦点在输入框里时照常处理）。
- 桌面适配（`ctx.shortcuts.runtime === 'desktop'` 且平台是 macOS 或 Windows，等价于 `index.ts:78` 的 `native` 条件）：订阅 `window.dshDesktop.keyboard.subscribe`，只处理 `kind === 'keyboard'` 且 `revision` 等于 `ctx.shortcuts.config.getSnapshot().revision` 的消息；卸载时取消订阅。桥不存在时不装这一套，只记一条 warn。
- 网页 / Linux 适配：在 `window` **冒泡阶段**挂 `keydown`（与官方派发同一个阶段，不抢先、不拦截其它快捷键），卸载时移除。另外挂一个只记录不拦截的捕获阶段监听器，记下「到达 window 之前事件是否已被本地控件处理」（`defaultPrevented`），冒泡监听器发现已处理就不动——这正是官方注册表放弃派发的条件（`registry.ts:155`）。不用 `defaultPrevented` 的「真」做判断，因为网页版下官方派发处理后也会把它置真。
- 实现注意（网页 / Linux）：复制件要自己判断「焦点区域」与「当前弹层」，照搬官方 `native.ts:17-25` 的做法：从 `document.activeElement`（穿透 shadowRoot）算出区域（终端 / 输入框 / 页面）；用 `ui-primitives` 导出的 `modalSelector` 取最后一个弹层节点，读它的 `data-shortcutModal` 属性作为弹层标识；再按 `registry.ts:161-162, 169` 的限制判断是否处理。
- 实现注意（桌面桥消息种类）：`window.dshDesktop.keyboard.subscribe` 的消息除 `keyboard` 外还有 `menu` / `webview` / `iframe` 三类（`native.ts:26-44`）；复制件只处理 `kind === 'keyboard'`，其它三类忽略，卸载时取消订阅。
- 去重：官方注册对这两个命令的效果只是拨动没人读的计数器，用户可见的动作只由复制件做一次；复制件不再注册同 id 的快捷键（重复注册会抛错，`registry.ts:85`）；一次按键最多触发一次复制件动作；复制件未挂载时没有监听。`workspace.add` 沿用官方的可用性判断（`shortcuts.ts:70-72`）：没有目录选择流程条目、或目录流程正忙时不打开对话框，和官方一样静默。
- 覆盖不到的地方（如实列出）：桌面原生菜单若直接调这两个命令（`registry.invoke`，`registry.ts:140-145`）仍走官方私有通道；嵌入式侧栏 iframe 里的按键由原生桥交给顶层窗口的注册表，复制件在 iframe 内收不到。两处都与官方现状相同，不额外处理。

**C4 的细节（工作区菜单）。**

- 复制件 `contract/slots.ts` 里给 `ContextMenuTargetMap` 增加一个自有种类 `threadharborWorkspace`，值的形状与官方 `workspace` 相同（`workspaceId`、`path`、`displayTitle`）。`Rows.tsx:221, 244-245` 两处目标改成这个种类，按钮仍是 `contextMenu.button` 工厂，弹层仍是官方共用弹层。
- 复制件在自有种类 `threadharborWorkspace` 上只注册**一条**代理贡献（id `threadharbor.workspace.menu`，order 0）；官方 `workspace` 种类上不新增任何注册。`resolve` 里用公开接口 `ctx.contextMenus.resolve({ kind: 'workspace', value: { workspaceId, path, displayTitle } })` 解析官方目标，等它 `ready` 后把 `source.getSnapshot()` 的动作视图逐项转成本贡献的动作：标签、图标、禁用态、危险标记、分隔线、快捷键提示都照搬；`run` 改成对那次解析调 `select(原动作 id)`，于是官方的 `archiveAllSessions`、`open-in-app.workspace` 与任何第三方贡献都照常执行，失败文案也由官方那次解析按原动作处理。原解析在 `signal` 取消时 `dispose`（`resolveWorkspaceMenuProxy`）。
- 只有两项例外：菜单项 id 是注册表投影后的复合 id（官方 `registry.ts:109-115` 投影成 `<encodeURIComponent(providerId)>/<encodeURIComponent(actionId)>`，官方项实际为 `workspace.rename/rename` 与 `workspace.delete/delete`），所以按解码后的末段动作名匹配 `rename` / `delete`（`workspaceMenuActionName`），匹配上时 `run` 改为向复制件自己的工作区动作请求 store 写入 `{ action, workspaceId, displayTitle, storedTitle }`（与官方 `requestWorkspaceAction` 写的形状相同，`index.ts:333-337`，可用性判断也照它：工作区存在且 `remoteAccess` 允许），转发出去的视图保留原 id（外层注册表再投影一次）；复制件的 `WorkspaceDialogs` 读这个 store 打开重命名 / 删除对话框（`WorkspaceBrowser.tsx:1149, 1475-1477` 的原样逻辑）。
- 结果：菜单里只有一份「重命名」「删除」，外观与流程同官方；官方那两项因为弹层只解析自有种类而不再出现，不需要也无法去删它们的注册；其它官方与第三方工作区贡献通过代理照常出现、照常执行。
- 实现注意（动作 id）：代理动作的 id 直接沿用原视图里的 id（注册表投影后的复合 id，如 `workspace.rename/rename`），外层注册表投影到本贡献时会再包一层；同一贡献里重复 id 会抛错（`registry.ts:44-61`），不要重新起名。判断 rename/delete 必须解码复合 id 的末段动作名（或匹配完整复合 id），裸 id 比较不会命中。
- 实现注意（observe）：贡献的 `observe` 没有代理，菜单动作来自官方解析 `ready` 之后的快照，会比官方慢一拍出现，可接受。
- 代价与核对：代理动作的 `failureLabel` 在视图里已被剥掉（`registry.ts:112-113`），被代理的第三方动作失败时只会显示通用失败提示；测试在菜单注册表层用真实的官方/第三方贡献验证代理路径（原 id 保留、`open-in-app` 等走 `select`、rename/delete 不走官方解析）。

**C5 的细节（提示条与「显示已归档」）。**

- 复制件自带提示条面：复制 `toast/`、`contract/toast.ts`、`RowActionToast.tsx`，用自己的 overlay 条目 id 与自己的 keyed 孔 `threadharbor.sessionTree.toast`，文案键沿用 `workspace` 命名空间（复制件已经带着 `locales.ts`）。复制件自己的动作（打开已归档会话被拒、工作区动作失败等）走这条面。
- 官方动作触发的归档提示（行尾归档按钮、会话菜单归档、快捷键归档、`archiveAllSessions`）仍由官方 `notify` 送到官方提示条，复制件不拦。其中「撤销」「打开源会话」只调服务，照常有效；只有「显示已归档」写的是官方视图状态（`index.ts:318`）。
- 做法：与 C2 同一个 `actions` 对象上，把归档过滤做成**双向同步**（v3 补反方向），拆成两个内部入口避免递归：
  - 官方→复制件：给官方 `actions.setArchivedFilter` 套转发——先调复制件 store 的纯写入 `applyArchivedFilter(同一个值)`（只写复制件自己的状态），再调原函数。用户点官方提示条的「显示已归档」时（`index.ts:318`），官方那份照旧更新（提示条据此隐藏按钮，`Toast.tsx:23`），复制件的列表同时切到「显示已归档」。
  - 复制件→官方：复制件 store 的 `setArchivedFilter(值)` 写自己的状态后，再调保存下来的**官方原始** `setArchivedFilter(同一个值)`（直接调原始函数，不经转发，避免递归）。复制件的两处写入口都走它：视图选项菜单 `onArchivedFilterPick`（`WorkspaceBrowser.tsx:1339`）与离开「只看已归档」的 `leaveArchivedOnly`（`WorkspaceBrowser.tsx:1007`）。不写回的话，用户点过「显示已归档」后再在复制件菜单里选「隐藏已归档」，官方那份仍是「显示」且会持久化，下次归档时官方提示条（`Toast.tsx:23` 只在官方状态为默认时画按钮）就不再出现「显示已归档」按钮。
  - 两份状态在每次写入时同步；复制件的提示条 `ArchiveToastEntry` 读复制件 store 的 `archivedFilter`，与官方一致。`stores.ts:146` 的 `setArchivedFilter` 不依赖排序模式，没有别的副作用。
- 其它会写官方私有状态的提示条按钮：逐条核过，官方提示条里带动作的只有归档类的「撤销」「显示已归档」和分叉类的「打开源会话」（`register.ts:28, 43, 110`），后两者之外都没有同类问题；复制件自己的提示条按钮只写复制件状态。

**C6 的细节。** 复制 `RenameSession.tsx`，改名请求与对话框都放在复制件自己的状态里；行内双击改名与官方一样经注入的 `requestRename` 打开。快捷键 `session.rename` 走的是官方改名对话框，不依赖列表，照常。

### 4.5 树形数据与推导（实现定稿：注册层 → 数据源孔 → 浏览器订阅 sourcesBridge）

实际接线（`session-tree/register.ts` ↔ `WorkspaceBrowser.tsx` ↔ `sources.ts`）：

1. **注册层建单例**：`apply()` 里 `createSessionTreeSourcesStore()` 建一份合并快照存储 `sourcesBridge`（`{ rows, subscribe, publish }`），生命周期覆盖整个 `apply`；它作为 `sourcesBridge` 注入面传给浏览器，同时注册的孔 `threadharbor.sessionTree.sources`（list）允许 dsh-router 等生产者注册条目。
2. **浏览器渲染数据源孔**：`WorkspaceBrowser` 在列表区渲染 `renderSlot('threadharbor.sessionTree.sources', { sourceId: SESSION_TREE_SOURCE_ID, publish: publishSourceRows })`；`publishSourceRows` 直接写 `sourcesBridge.publish(rows)`。条目组件不渲染可见内容，挂载后调用 `publish(rows)`（`null` 表示撤回）。
3. **浏览器订阅合并存储**：`SessionTree` / `FlatList` 用 `useSyncExternalStore(sourcesBridge.subscribe, () => sourcesBridge.rows)` 订阅，生产者晚到发布时树会即时重渲染；`useRouterChildIndex(sessions, sourceRows)` 再据此推导父子索引。
4. **合并规则（`sources.ts`）**：`publish` 按 `childSessionId` 合并，同一 id 取 `updatedAt` 大者（旧推送不覆盖新状态）；`publish(null)` 清空快照。没有生产者发布时 `rows` 为 `null`，浏览器按官方平铺列表渲染（退化、不报错）。

数据源孔的契约（由树形浏览器传给条目的 props）：

```ts
interface SessionTreeSourceEntry {
  readonly sourceId: string
  readonly publish: (rows: readonly SessionTreeSourceRow[] | null) => void   // null = 撤回
}

interface SessionTreeSourceRow {
  readonly childSessionId: string
  readonly parentSessionId?: string      // 派发时已知；旧记录可能缺
  readonly roleName?: string
  readonly workLabel?: string
  readonly running?: boolean
  readonly createdAt?: number
  readonly updatedAt?: number
}
```

- 推导 `router-children.ts`（纯函数）：

```ts
buildRouterChildTree(rows, childrenOf, maxDepth = 8)
  → { childrenByParent: Map<parentId, TreeChildNode[]>, parentOf: Map<childId, parentId> }
```

  - 父会话的来源：优先用行里的 `parentSessionId`（Router 在派发时写入，§5.1）；行里没有时回退到会话目录 `childrenOf(sessionId)`（目录条目缺 `parentId` 时不算有父）。两条路都定不出父会话的行不进树，**不回退成自环**（`useRouterChildSources.ts`）。
  - 只保留在合并索引里的 id；非 Router 来源的子会话即使出现在目录里也不进树。
  - 兄弟排序：`buildRouterChildTree` 的基础排序仍按 `createdAt` 升序、再按 id（测试依赖它，不改）。
  - **展示顺序（2026-12-26 补记 v13，用户要求「子会话列表里活跃的会话也要放前面」）**：同一父会话的直接子会话在界面上**活跃排前面、不活跃排后面**，两组内部保持基础排序（`createdAt` 升序、再按 id）。活跃口径与隐藏规则一致：实时状态表 running → 会话清单 running → 数据源行 running → workLabel「进行中」，或 `lastActivity` 距今 < 10 分钟；当前选中的子会话视为活跃（与「选中例外」一致）。只改展示顺序，不改数据推导与计数徽标；不活跃的行仍在 `all` 模式才显示。纯函数 `sortChildNodesByActivity(nodes, isActive)`（`router-children.ts`），`WorkspaceBrowser` 的两处展示 memo（SessionTree / FlatList 的 `routerChildEntries`）与递归组件 `RouterChildBranch` 都按它排序。
  - **展示顺序 v25 修订（2026-12-28 用户第十六轮：「工作区下面的会话排序，子会话排序都要按活跃排，最近活跃的也要排前面，正在运行的排最前面」）**：v13 的「活跃」把「正在运行」和「10 分钟内有过活动」混为一谈，且组内仍按 `createdAt` 升序——最近活跃的并没有排前面。v25 把展示排序改成三档：**正在运行的排最前**（同为运行中，最近活跃的在前）→ 其余按最近活跃时间倒序（`node.lastActivity ?? node.createdAt`）→ 并列时 `createdAt` 升序、再按 `childSessionId`。「正在运行」的口径收窄为 `nodeActivityFor(node).running`（实时状态表优先，回退数据源行），**不再把「10 分钟内活跃」当作运行中**——那是 §4.6 v5 的可见性规则，不是排序规则。`active` 模式的可见性过滤（`childActiveAt` / `rowFilter`）口径不变，只改展示顺序。等待用户处理的分支（`pendingBranches`）仍排在最前，这个行为不回退。纯函数签名随之改为 `sortChildNodesByActivity(nodes, isRunning)`；`RouterChildBranch` 的入参从 `childIsActive` 换成 `childIsRunning`。
  - visited 集防环；深度超过 `maxDepth` 不再展开（Router 实际上限 2 层，8 只是保险）。
  - 同一子会话出现在两个父会话下时，按确定性顺序取第一个。
- 子行显示口径（N4/N5）：
  - 主标题取会话标题；取不到回退角色名，再回退会话 id；
  - 角色名作小标签；工作状态（`workLabel`）照记录原样显示；
  - 运行状态点以会话清单里该子会话的运行状态（`sessions.byId[childId].running`）为准；清单取不到时按工作状态「进行中」显示（`childRowRunning`）。
- 展开判定（N3）：见 §4.6——按父会话的成员集合变化判定新子会话，不用 `createdAt > baselineAt`。
- 显示行：在官方 `deriveFlat` / `deriveGroups` 的结果之后，把每个顶层行换成「顶层行 +（展开时）它的子树」，按 `node.id`（会话 id，不是工作区 key）挂接。子行只作为渲染片段插在父行后面，拖拽、置顶、归档仍只认顶层 id 列表。搜索态不展开，搜索结果不显展开标记。
- `WorkspaceBrowser.tsx` 的 `SessionTree` / `FlatList` 两处渲染点都接了子行；搜索态（`SearchResults`）保持官方平铺结果，不显展开标记。父行状态点（如「n 个子智能体运行中」）与展开箭头并存，父行既有指标不变。

### 4.6 展开状态机（v5 重写：三态 collapsed / active / all + 10 分钟不活跃隐藏）

`expansion-store.ts`，纯状态机，内存里，不持久化。每个有 Router 子会话的父会话行带一个模式：

- `collapsed` — 子会话块不渲染。
- `active` — 自动展开态：只渲染**活跃**子会话（运行中，或最近一次活动在 10 分钟内），外加当前选中的子会话（选中例外）。
- `all` — 全部渲染，含不活跃的。

```ts
createTreeExpansionStore(): {
  isExpanded(id): boolean
  cycle(id): void           // 用户按按钮：collapsed → all、active → all、all → collapsed（统一入口，父行/子行共用）
  modeOf(id): ExpansionMode
  isManuallyCollapsed(id): boolean
  childActiveAt(child, now): boolean
  reconcile(input: {
    selectedSessionId?: string
    childrenByParent: ReadonlyMap<string, readonly { id: string }[]>
    parentOf: ReadonlyMap<string, string>
    childActivity?: ReadonlyMap<string, { running: boolean; lastActivity?: number }>
    now?: number
  }): void
  subscribe(listener): () => void
}
```

内部状态：`modes`（每个父会话的模式）、`knownChildren`（每个父会话的基线成员集合：第一次见到子会话时的成员集合）、`manualCollapse`（用户手动收起的父会话集合）、`lastSelected`。

规则（这是 Router 定的默认做法，用户可推翻）：

- **R0 初始与成员基线**：`reconcile` 时，对每个当前有子会话、但之前没有基线的父会话，把当时在场的子会话集合记进 `knownChildren` 作为基线；这些子会话都算基线，不算新增，不触发自动展开，全部收起——包括当前选中的会话已经有子会话的情况。之后**只有不在基线集合里的新成员**才算「新增」。判定用成员集合变化，不用 `createdAt`：dsh-router 的 `createdAt` 是分工记录的时间戳（记录补写/改写会变），不是子会话创建时间，不能拿来和基线时刻比较。这样能区分「数据晚到」和「真的来了新子会话」：首帧 `childrenByParent` 为空（数据源还没取到数），数据到达时该父会话是第一次从空变成有子会话，当场记基线、不展开。随后按 R2 处理首次选中。
- **R1 选中会话下面出现新成员（自动进入 active）**：`reconcile` 时，对每个已有基线的父会话算出「当前子会话集合减去基线集合」作为新增成员；若这个父会话就是当前选中的会话且新增非空，把它设为 `active` 模式并清掉 `manualCollapse`（派生的新成员胜过早先的手动收起，与 §4.6 原规则一致）。非选中父会话出现新成员不展开，也不动它的 `manualCollapse`。`knownChildren` 始终更新为当前集合。
- **父会话变空**：子会话集合从非空变成空（含父会话从 `childrenByParent` 消失、空数组、数据源撤回 `publish(null)`、插件重载、HMR 导致集合清空）时，只清 `knownChildren` 与 `modes` 里该父会话的条目，**保留 `manualCollapse`**；数据重新到达时按「第一次从空变成有子会话」重记基线，不触发 R1，手动收起的状态不丢。
- **R2 选中会话变化（自动展开 ②）**：**只在选中的会话 id 变化时执行**（含首次从无到有；同一选中下不重跑）。若新选中的会话在 `parentOf` 里（它本身是 Router 子会话），沿 `parentOf` 向上收集祖先链；只有当祖先链里存在收起的祖先、且**这些收起的祖先都不在 `manualCollapse` 里**时，才把收起的祖先全部设为 `active` 模式，让选中行可见。**只要有一个收起的祖先是用户手动收起的，整条链什么都不动**。选中变化**不修改** `manualCollapse`。
- **R3 手动（用户按按钮）**：调 `cycle`。`collapsed` → `all`（显示全部子会话，含不活跃的，清 `manualCollapse`）；`all` → `collapsed`（记 `manualCollapse`）。`active` 视同已展开：在 `active` 下按按钮进 `all`。父行与子行的展开按钮都调 `cycle`，无第二个入口。
- **不活跃隐藏（10 分钟）**：`active` 模式下，子会话若「没在运行 且 当前时间 − 最近一次活动 ≥ 10 分钟」则不渲染；`all` 模式下全部渲染。最近一次活动取以下各项的较新者：会话清单 `sessions.byId[child].updatedAt`、数据源行的 `updatedAt` / `createdAt`、分工记录的 `createdAt`。当前选中的子会话（`currentId` 命中）无论是否不活跃都保持可见（选中例外），并保持其祖先链展开。 WorkspaceBrowser 在确实有 Router 子会话行时开一个每 30 秒触发一次重渲染的计时器（卸载 / 无子会话时关），让一个子会话到 10 分钟那一刻自己消失、重新活动或运行又自己出现。

对应测试点：

| 用例 | 期望 |
| --- | --- |
| 首帧：选中会话已有 3 个子会话 | 全部收起（R0：记成员基线，不算新增） |
| 首帧无数据、数据晚到（选中会话下 3 个子会话） | 不展开（R0：第一次从空变成有子会话，记成员基线） |
| 数据晚到之后又来新成员（父会话是选中会话） | 进入 active（R1：成员集合变化，不看 `createdAt`） |
| 数据源撤回再重推（父会话曾被手动收起） | 手动收起保持，不展开（变空时保留 `manualCollapse`，重推记新基线） |
| 首帧：选中的是一个第二层子会话，祖先是根 | 根、第一层父都进入 active（R2） |
| 选中会话派生出第 1 个子会话 | 先记基线不展开；再来新成员进入 active（R1） |
| 选中会话此前手动收起，之后派生新子会话 | 自动展开并清手动标记（R1：派生成员胜过早先收起） |
| 非选中父会话派生新子会话 | 不展开，也不动它的手动收起标记（R1） |
| 手动收起 S，点一下别的会话再点回 S | S 仍收起（R2/R3 不清手动标记） |
| 手动收起祖先 G，之后选中 G 下面的子会话 | G 仍收起（R2 尊重手动标记） |
| 一个收起祖先是手动收起、另一个收起祖先不是 | 整条祖先链都不动（R2 设计口径） |
| 同一选中下祖先因数据撤回被清掉 | R2 不重跑，祖先保持收起（只在选中变化时执行） |
| 非手动收起的祖先 G 处于收起（如初始状态），选中 G 下面的子会话 | G 进入 active（R2） |
| 父会话的子会话全部消失再出现（含父会话从 map 消失/空数组） | 消失时清 `knownChildren` / `modes`、保留 `manualCollapse`；再出现记新基线，不自动展开 |
| active 模式下有不活跃子会话 | 子会话仍在 active 模式下被隐藏（默认不渲染），无「+N」提示；点展开按钮进 all |
| all / active 模式下点击展开按钮 | 回 collapsed，记 manualCollapse |
| 选中的子会话不活跃 | 仍显示，保持祖先链展开（选中例外） |

### 4.7 子行（v2 改主标题；v4 改多层递归与父行箭头位置；v5 改样式与父行徽标；v9 改角色图标；v10 改树线与缩进；v11 改行框/工作区底色/活跃底色；v12 改整行缩进/图标移到框外/徽标去活跃点；v13 改子会话列表活跃优先；v14 改发丝线；v15 改框自适应/徽标与操作移出框；v16 改徽标贴最右/底色只落框上；v17 改已完成口径 = 已停止运行；v18 肘臂止于图标前；v19 子行标题/时间、等宽框、恢复行尾按钮；v20 顶层活跃优先排序 + 子会话分页（展示更多）；v21 徽标递归统计整棵子树并覆盖子行；v22 工作区栏改为品牌色淡底；v23 工作区图标悬停不再隐藏/位移（只变色）；v24 子行标题取投影标题并附（角色名）；v25 活跃排序改为运行中优先 + 最近活跃在前）

- 新组件 `RouterChildRow.tsx`：子行自身有 Router 子会话时也显示展开箭头（`hasChildren` / `expanded` / `onCycleExpand`，与父行共用同一个 `expansionStore`，点箭头 `stopPropagation` 不打开会话）。`hasChildren` 由未过滤的推导结果（`allChildrenByParent`）判断，渲染用过滤后的可见集合，所以 `active` 模式下被隐藏的子行仍显示自己的展开箭头。子行不显示「+N」提示（该提示已随 v8 口径整体去掉）。
- 多层递归：`WorkspaceBrowser` 的 `RouterChildBranch` 递归渲染子节点（SessionTree 与 FlatList 两处都走它），用 `allChildrenByParent.get(childSessionId)` 判断该子行是否有下一层、用 `expansionStore.isExpanded(childSessionId)` / `cycle(childSessionId)` 控制展开收起；每层有独立 `role="group"` 容器。**展示顺序**：递归渲染的子节点与顶层一样按「运行中优先 + 最近活跃在前」排序（v25：同一父会话的直接子会话里正在运行的排前、其余按最近活跃时间倒序），即 `sortChildNodesByActivity` 递归路径同样生效。
- 行上的内容：**主标题是会话标题**（`displayTitle`）；角色名作为小标签显示在主标题旁边；工作状态（`workLabel`）作为副文本；运行中显示状态点（与官方行首状态点同源）。运行判定顺序：官方实时状态表 `status?.running`（`useSessionStatus`，键为 childId）→ 会话清单 `sessions.byId[child].running` → 数据源行 `running` → `workLabel === '进行中'`。
- 点击整行调 `injected.open(childSessionId)`（即 `ctx.uiWorkspace.openSession`）；选中态用官方行同一套类名。
- 不挂拖拽、菜单、悬停卡片、行尾按钮，不进搜索。
- 父行的展开入口在有 Router 子会话时出现，**包括 collapsed 默认态**（入口是唯一入口，折叠后必须还能看到并点到）；v9 起这枚入口是**角色图标本身**（`roleIconCell`，父行有子会话用主管图标、无子会话用默认图标），状态点不再画在会话行（被角色图标取代）；`sidebar.session.row.leading` 第三方条目仍照常渲染；点图标只切换展开，不打开会话。父行右侧的子会话进度徽标（`childBadge`，§4.6 v5 style 3 / v8 / v17）读「(已完成/总数)」纯数字：**v17 起分子 = 该父会话直接子会话里已经停止运行的个数（不管成功还是失败）**——用与行内运行图标同一份口径判断是否在跑（实时状态 → 会话清单 running → 数据源行 → workLabel「进行中」兜底），不在跑的都算已完成；不再看记录的 workLabel「已报告」（它经常停在「待处理」，导致分子显示 0）；分母 = 直接子会话总数（与徽标总数同源 `rawChildren`）；格式 `(done/total)`（半角括号、无空格，中英同格式）。collapsed 态下徽标是可点的快捷方式（点它进 `all`），expanded 态下是纯文本；它不是唯一入口。徽标文案走 fork 自有 `threadharbor-tree` 命名空间的 `tree.progress`（`({done}/{total})`）与 `tree.progressAria` 键，8 种语言齐。
- **样式（v6）**：① 展开按钮放大到约 24×24 热区、图标约 14px，hover 有淡底色圆角高亮，旋转（`arrowOpen`）保持；② 子行左侧画**真正的树形连接线**（用户要求：「展开后使用树形线将各会话连接起来，关系看得更清晰」）：`::before` 画比本行更深的祖先层竖线（每层一条，连续贯穿），`::after` 用一条 `to bottom right` 对角渐变勾出本行的肘线——主干从行顶（贴父行底部）下来在行内容左侧的肘点拐向行首格，`├` 形（中间子行，主干穿过继续向下）与 `└` 形（末位子行 `data-tree-last`，主干在肘点收住），拐角由渐变的硬停带宽自然带出圆角；主干对齐父行展开箭头那一列（`--dsh-router-trunk-x`，按 `--dsh-sidebar-row-padding` / `--dsh-workspace-indent` 变量算，不写死像素），肘线水平段连到行内容起点（状态点 / 标题）；线色用 `--dsw-alias-border-l4` 低对比 token、暗亮主题自适应，`pointer-events: none` 放背景层，不压 hover / 选中底色，不动行高、缩进与点击热区；引导线用专用规则类 `.routerChildRow`（直接挂在子行上），不用 `[class*='routerChild']` 子串匹配（CSS modules 哈希后子串匹配会失效）；③ 父行右侧加子会话进度徽标「(done/total)」，有活跃子会话时带强调点；④ 沿用现有视觉 token（`--dsw-alias-*` 等）与既有 class 名，不引入新 UI 依赖。
- **样式（v7，2026-12-25 用户第二轮反馈）**：① 运行中状态点放大（父行与子行统一 16px ongoing / 11px 实心，经 `SessionStatusDots` 的 `size` 传入），与展开箭头之间留 6px 间隙（`treeToggleCell` 去掉负 margin）；② 箭头图标从 14px 放大到 16px、热区加到约 28px，与标题首字之间收紧到 2–4px（`.sessionRow:has(.treeToggleCell) .title` 只对有箭头的行生效）；③ 所有会话行（顶层 + 子行）加 1px 低对比边框（`box-shadow: inset` 双层：外沿 1px + 内沿 paint-inset 1px）与 2px 行间距（`margin-block`），选中态边框升一档到 `l3`，拖拽预览恢复平铺；④ 树线重画：主干从 1px `l4` 改为 2px `l3`（更深一档，用户要求「稍微深一点颜色稍微粗一点」），肘线从对角渐变楔改为 `--dsh-router-elbow-radius` 圆角（`└` 形），主干竖线跨行间距连续（`inset-block: -2px`）；行内容用 `z-index: 1` 浮在引导线之上。

- **样式（v9，2026-12-26 用户第三轮：角色图标）**：每枚会话行只显示**一枚角色图标**（约 20px）替代原「展开箭头 + 状态点」：① 图标映射（`role-icons.ts`，`resolveRoleIcon`）——角色名先按首个分隔符（`：:(（·` 空格）切出基名再精确匹配，匹配不到按关键字兜底，最后默认 `IconAgentPresetOutlineRegular`；父行有 Router 子会话用主管图标 `IconUsersOutlineRegular`、无子会话用默认图标；子行按 `roleName` 映射（程序员→代码、评审/找茬/审核→对比/眼睛、调研→搜索、架构→分层、执行者→终端、缺陷→检查、文档→归档、部署→上传、安全→盾、性能→仪表、算法→数据、契约→链接、浏览器→浏览、设计→闪光、清理类→滑块、测试→代码）；② **图标即展开按钮**——有子会话的行图标是 `<button>`，点击 `stopPropagation` 后调 `expansionStore.cycle(id)`（三态循环 collapsed→all、active→all、all→collapsed 不变），按钮带 `data-tree-toggle` / `data-tree-state` / `data-tree-open` / `data-role-icon`；无子会话的行图标是纯装饰 `span`；③ **活跃动效**——运行中（`row.running || runningSubagentCount > 0`；子行按清单/记录 running）时图标本体呼吸（scale 0.94↔1.06 + 透明度，约 1.6s 循环）+ 图标外一圈旋转弧线（`::after` 画一段圆环 border-top 着色，约 1.4s 一圈），纯 CSS；`prefers-reduced-motion: reduce` 时停动画保留静态图标；测试用 `data-icon-running` 断言；④ 徽标 `(已完成/总数)` 行为不变（collapsed 态可点、展开态纯文本）。会话行不再渲染状态点（`SessionStatusDots` / `StateDot` 已从会话行移除，仅搜索结果行与 hover 卡仍用）；`sidebar.session.row.leading` 第三方条目仍渲染在图标之前；行内只有这一枚角色图标。
- **样式（v10，2026-12-26 用户第三轮：树线与缩进）**：① **只留「父→直接子」的连接线**——删掉 v6 的跨层祖先竖线（`repeating-linear-gradient` 贯穿整棵子树的那套），每个子行自己画：一条从父行图标那一列下来的 2px 竖线（`::before`，`--dsh-router-trunk-x` = 父行缩进偏移 + `row-padding − paint-inset + 6px + 12px`（= 父行图标中心列），`inset-block: -2px` 保证行间距处连续、父行图标到第一个子行、相邻子行之间都接上）+ 在行垂直中线伸向子行内容起点的 2px 横肘（行背景图，同一列到本行图标中心）；末位子行竖线在肘处收住（`data-tree-last` 保留），中间子行竖线穿过（├）；② **每级缩进 2em**（约 28px，14px 字号下两个字）——`--dsh-router-indent-step: 2em`，`--dsh-workspace-indent = depth × 2em`（depth 1 就比父行缩进两个字，替换原每级 12px 的 `--dsh-sidebar-row-padding × depth`）；`--dsh-router-depth-offset = (depth−1) × 2em` 用于推父行图标列，`--dsh-router-arm-len = 2em`（从父行图标列正好到本行图标中心）；全部用 CSS 变量推导，不写死像素；③ 线色沿用 `--dsw-alias-label-caption`、2px，放背景层不压 hover/选中底色，不动行高与点击热区。

- **样式（v11，2026-12-26 用户第四轮：行框/工作区底色/活跃底色）**：用户嫌会话行框太粗、子会话徽标数字带外框、工作区分组栏没有框与底色、活跃会话只在图标上有动效而会话本身没有标识。逐条：① **会话行框改细**——`.sessionRow, .routerChildRow` 的框由「1px + paint-inset 1px 两层」改成**单层 1px**（`box-shadow: inset 0 0 0 1px`），未选中用更浅一档的 `--dsw-alias-border-l3`、选中态升一档到 `--dsw-alias-border-l4`（仍单层）；`margin-block: 2px` 行间距、`--dsw-radius-md` 圆角、dragPreview 无框都不变；② **子会话徽标去外框**——`.childBadge` 折叠态是 `<button>`，CSS 重置掉 UA 默认按钮方框（`border: 0; background: none; padding: 0; font: inherit`），展开态是 `<span>`，两态都是纯数字 `(done/total)` + 活跃小点，hover 只把文字加深一档，不出现任何边框/底色块；③ **工作区分组栏加框 + 底色**——`.projectRow` 同样加单层 1px 细框（`l3`）+ 低对比底色 `--dsw-alias-bg-layer-1`，hover 加深到 `--dsw-alias-interactive-bg-hover`、菜单展开时保持该底色，行高 32px/圆角不变，只给工作区行加、不误伤会话行；④ **活跃会话行加底色**——running 的会话（父行 `row.running || runningSubagentCount > 0`，即与图标同一个 `iconRunning` 口径；子行 `child.running`）在行本身叠一层很淡的状态色：行上打 `data-row-running`，CSS 用行 `::after`（`z-index: 0`，在行内容 `z-index: 1` 之下、在行自身底色之上）铺一条 `color-mix(in srgb, var(--dsw-alias-state-business-primary) 9%, transparent)` 低透明底色——这样它与选中/hover 底色叠加时仍可分辨（选中/hover 是不透明实底，活跃底色是低透明 wash 叠在其上），暗亮主题都看得清；拖放插入标记（`dropBefore`/`dropAfter`）会占用行 `::before`/`::after`，此时活跃底色让位（`:not(.dropBefore):not(.dropAfter)`）。行框、树线、角色图标动效都不受影响。

-- **样式（v14，2026-12-26 用户第七轮：行框再细化）**：用户看真机反馈「会话的外框线还是很粗」。v12 起框已收敛为落在 `.rowBox` 上的单层框，但单层 1px 在 HiDPI 面板上仍偏粗；本轮把 `.rowBox` 与 `.rowBox.selected` 的 `box-shadow` 内描边由 `inset 0 0 0 1px` 改为**发丝线 0.5px**（token 不变：静止 `l3`、选中升 `l4`）；圆角、`margin-block`、底色、hover/选中/活跃 wash 一律不动，`.projectRow` 工作区栏的 1px 框保持不变。测试口径同步改为 0.5px 断言。

- **样式（v15，2026-12-26 用户第八轮：框自适应、徽标/操作移出框）**：用户看真机反馈父行外框拉满整行、徽标与操作按钮挤在框内、框无水平内边距。逐条：① **框宽自适应**——`.rowBox` 由 `flex: 1`（拉满整行）改为 `flex: 0 1 auto`（内容自适应、可收缩），边框/圆角/hover/选中底色/活跃 wash（`§4.7 v12`）仍落在框上，但框现在只包住标题；② **框加水平内边距**——`.rowBox` 加 `padding-inline: 8px`，标题不再靠 12px label gap 撑开；`.sessionRow .title` 的 margin 相应收小、`.sessionRow:has(.roleIconCell) .rowBox .title` 去掉额外 leading gap；③ **徽标移到框外**——父行的 `.childBadge`（`(已完成/总数)`）连同 `.rowResting`（时间/状态槽/徽标/置顶标记）整体移出 `.rowBox`，成为框之后的行兄弟节点（`.rowBox` 之后），同行垂直居中；徽标仍是折叠态可点 button、展开态纯文本，行为不变；④ **操作按钮移到框外**——`.rowActions`（`contextMenu.button` + `sidebar.workspaces.session.row.action` 槽）也移出框，放到徽标之后、行末，hover 出现不再改变框宽；子行（`RouterChildRow`）框内仍是「标题 + 角色标签 + 工作/时间标签」（无徽标、无操作），`.routerChildRow` 共用同一条 `.rowBox` 规则也一并变为内容自适应。行高 32px、`margin-block` 行间距、树线/缩进变量（图标列位置不变，故肘线仍对齐）都不动，`.projectRow` 工作区栏不动。
- - **工作区图标悬停稳定（v23，2026-12-28 用户第十四轮）**：用户反馈鼠标移过工作区栏前面的图标会消失、名称左移晃动，要求保持稳定、只用颜色变化表示悬停。原因：`Rows.module.css` 里残留的「悬停换箭头」规则 `.projectRow:hover .folder { display: none }`（而工作区行早已不渲染 chevron 元素），悬停时文件夹槽位整格被隐藏，标题左移一个槽宽。v23 删除 `.projectRow .chevron { display: none }` / `.projectRow:hover .chevron` / `.projectRow:hover .folder { display: none }`；新增 `.folder` 常态色（label-tertiary，120ms 过渡）与 `.projectRow:hover .folder:not(.folderActive) { color: var(--dsw-alias-label-primary) }`，当前工作区用 `.folder.folderActive` 保持品牌色；悬停时只有图标颜色和行底色（v22 的 16% 淡色）变化，槽位、文字位置一律不动。
- **子行标题取投影标题 + 附角色名（v24，2026-12-28 用户第十五轮）**：用户反馈 Router 子会话在左栏子行里仍显示「未命名」，要求显示真实标题并在后面用全角括号附上角色名（如「任务摘要（执行者）」）。根因：宿主 `projectList()` 对 subagent 目录行首次建行时若还没有 title 就不带 `title` 字段，之后标题只投影进 `displayTitle` 与 `projectionValues.title`，不会回头补 `title`——v19 的子行标题只读 `node.title`，空串落到「未命名」。v24 改 `WorkspaceBrowser` 两处 `childTitle`（分组 `SessionTree`、平铺 `FlatList`）：`title` 为空（缺字段或空串）时回读 `projectionValues.title`（不读 `displayTitle`——它还带 `child.label` / 会话 id 兜底，不是标题）；`blank` 仍是「新会话」，列表里查不到仍是会话 id，真无标题仍「未命名」（v19 口径不变）。新增 `withRoleSuffix(title, roleName)`：有角色名且标题文本未包含它时追加全角括号 `标题（角色名）`，标题已含角色名（Router 新自动标题格式 `任务摘要（角色名）`，dsh-router 同日改）不重复追加。`RouterChildBranch` 的 `childTitle` 签名本就带 `roleName?`，两处实现此前都没用它，本轮接上。测试：`session-tree-browser.spec.tsx` 补 `withRoleSuffix` 单测 + 会话清单里 child-2 改为「缺 `title` 但有 `projectionValues.title`」的真实形状并断言投影标题与角色名后缀；`session-tree-child-row.spec.ts` 断言标题已含角色名不重复。注：v23 编号已被「工作区图标悬停稳定」占用（同日另一轮），本轮子行改动记为 v24。

- **工作区栏着色（v22，2026-12-27 用户第十三轮）**：用户反馈「工作区的框现在是白底，增加一个合适的颜色来表示」。v11 起工作区行的底色是 `--dsw-alias-bg-layer-1`，在亮色主题里是纯白（等于没有颜色）；v22 改为把业务强调色混进底色：`.projectRow` 定义 `--dsh-workspace-row-fill = color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, var(--dsw-alias-bg-layer-1))`（静止）与 `--dsh-workspace-row-fill-hover`（16%，hover 与菜单打开时），亮色主题呈淡蓝灰、暗色主题呈淡蓝黑，两种主题都能把工作区分组栏与会话行区分开；细框、圆角、行高不变。
- **徽标覆盖整棵子树（v21，2026-12-27 用户第十二轮）**：用户要求「有子会话时都要在后面展示总量和已结束的量，而且这个量要包含所有子会话，不止是直属子会话量」。① 新增 `descendantProgress(childrenByParent, isRunning)`（WorkspaceBrowser）：对每个父会话递归统计**所有后代**（子、孙、曾孙…）的数量 `total` 与其中已停止运行（不在跑，成败都算，口径同 v17）的 `done`；② 顶层会话行与**子会话行**都带这枚 `(done/total)` 徽标——只要该行有任意后代（`total > 0`）；父行仍只在折叠态是可点快捷方式（点击循环展开），子行同样：折叠态是 `<button>`（`onCycleExpand` 循环自己的孩子展开三态），`active`/`all` 态是纯文本 `<span>`，均带 `data-child-count` / `data-child-done` / `tree.progressAria`；③ 徽标放在行内 `.rowBox` 的右端读数组 `.rowMeta`（时间之后），叶子行不显示；④ 徽标数字与可见性不受分页（v20）或 active 过滤影响，始终是整棵子树的总量。
- **排序与分页（v20，2026-12-27 用户第十一轮）**：① **顶层会话活跃优先**——`tree.ts` 的 `sectionMembers` 在占位行之后新增一层「活跃（running）」分组：`(statuses.get(id)?.running ?? summary.running) === true` 的会话排到同组最前（平铺模式、未分组、工作区组都走这条），其后才是置顶与普通行，各组内部保持调用方给的顺序（更新排序 / 手动排序都不变）；运行状态变化（`list` / `statuses` 更新）会触发重新推导，所以会话开始运行就自动冒到前面。子会话的活跃优先沿用 §4.7 v13 的 `sortChildNodesByActivity`。② **子会话分页（展示更多）**——`RouterChildBranch` 新增本地 `limit` 状态：每个父会话默认只渲染前 `SESSION_WATERMARK_BASE`（5）个（排序后的）子会话，其余不渲染；底部出现与官方同款的文字按钮「展开其余 {n} 个会话」（`sessions.expand`，`data-child-overflow=<parentId>`，按层缩进），点一次多加载一批（+5），全部展示后按钮消失；当前选中的子会话不会被分页挡在按钮后面（limit 至少覆盖到它）；收起父会话会卸载该分支，下次展开重新从第一批开始。`active` 模式先过滤再分页。
- **活跃排序修订（v25，2026-12-28 用户第十六轮）**：用户要求「工作区下面的会话排序，子会话排序都要按活跃排，最近活跃的也要排前面，正在运行的排最前面」。① **顶层会话**：`sectionMembers` 的运行分组口径从「会话自身 running」扩到「会话自身 running **或** 有正在运行的子代理（`runningChildCount(list, id, statuses) > 0`，与行上运行图标同一口径）」——父会话有子代理在跑时行上本来就显示运行中，排序要跟图标一致；分组内按 `updatedAt` 倒序（最近活跃在前），并列按 id。占位行（当前 New Session）仍排最前，其后是置顶行（现有语义不变），再之后是其余行，保持调用方给的顺序（「按更新时间」模式下即 `updatedAt` 倒序，手动排序模式下手动顺序不动）。为此 `sectionMembers` 增加 `list` 参数，`deriveGroups` 与 `deriveFlat` 两处都传。② **子会话**：`sortChildNodesByActivity` 的分组键从「活跃（含 10 分钟内活动）」收窄为「正在运行」（`nodeActivityFor(node).running`），组内按最近活跃时间倒序、并列按 `createdAt` 升序再按 id；详见 §4.5 的 v25 补记。运行状态变化仍会触发重新推导，会话开始运行就自动冒到前面。
- **样式（v19，2026-12-27 用户第十轮：子行标题/时间、等宽框贴右、恢复行尾按钮）**：用户反馈四点：① **子会话标题改回会话标题**——原来 `childTitle` 在会话标题为空时回退成角色名（子代理会话多数没有自动标题），导致主标题与角色标签都是角色名；v19 改成与其他会话一样的显示口径（`blank` → 「新会话」，有标题 → 标题，无标题 → 「未命名」，列表中查不到 → 会话 id）；② **角色名挪到图标悬停提示**——子行角色图标（button / span）加 `title={roleName}`，鼠标移上去显示角色名；③ **子行尾部只显示时间**——删掉 `routerChildRoleTag` 角色标签与 workLabel 文案，右侧只留相对时间（`timeLabel(lastActivity ?? createdAt)`，与其他会话同一格式）；④ **框等宽贴右 + 恢复行尾操作**——`.rowBox` 由 `flex: 0 1 auto`（随标题长短变化）改回 `flex: 1`，每行框同宽、右缘对齐到行尾；`.rowMeta`（时间 + 徽标，`margin-inline-start: auto`）与 `.rowActions`（重命名/归档/更多，hover 出现）都回到框内末尾——hover 时时间区隐藏、操作按钮原地出现，徽标保留在最右；之前 v15/v16 把操作条放在框外且被 auto margin 挤到可视区外，导致按钮“不见了”。
- **样式（v18，2026-12-27：肘臂止于图标前）**：用户反馈「树线位置有点错位，插入到会话图标里面去了」。肘臂 `--dsh-router-arm-len` 原来是 `2em`（正好到本行图标中心），横线会伸进 24px 的图标盒里；v18 改为 `calc(2em - 12px - 2px)`——一个缩进步到图标中心，减去半个图标盒（12px）再留 2px 间隙，横肘停在图标左侧、不碰图标；主干列（父图标中心）与肘线高度（18px）不变。
- **口径（v17，2026-12-27：已完成 = 已停止运行）**：用户指出「已完成的子会话数量是指已经停止的，不管是成功还是失败；现在很多是 0，但总数不是 0，实际都停止运行了」。徽标分子从「`workLabel === '已报告'` 的个数」改为「直接子会话里**不在运行**（已停止，不论成功或失败）的个数」：判定与子行运行图标同一口径（`nodeActivityFor(node).running` = 实时状态 `status.running` → 会话清单 `summary.running` → 数据源行 `row.running` → workLabel「进行中」兜底），所以 `nodeActivityFor` 依赖实时状态表与会话清单，任一变化都会重算；分母不变（`rawChildren.length`）。
**样式（v16，2026-12-26 用户第九轮：徽标贴最右、底色只落在框上）**：用户反馈「已完成的子会话数量没放到最右侧、图标还在框内」（实际是桌面版当时加载着早上 08:11 的旧包，见下方验证补记；同时按反馈把两处做对）：① **右端读数组**——父行新增 `.rowMeta` 包住 `.rowResting`（时间/状态槽/置顶标记）与 `.childBadge`，`margin-inline-start: auto` 把它整组推到行最右；组内徽标是最后一个（最右）子项，在框外；hover 时 `.rowResting` 照旧隐藏让位给行尾操作按钮，徽标保留在右端不跳动；② **hover/选中/菜单打开底色只落在框上**——`.sessionRow:hover .rowBox`、`.rowBox.selected`、`.sessionRow.menuOpen .rowBox` 取 `--dsw-alias-interactive-bg-hover`，删掉原来落在整行 `.sessionRow` 上的 `.sessionRow:hover` / `.sessionRow.selected` / `.sessionRow.menuOpen` 底色，所以框外的角色图标不再被一块整行底色包住。

- **样式（v12，2026-12-26 用户第五轮：整行缩进 + 图标移到框外 + 徽标去活跃点）**：用户看真机反馈三点：子会话没有缩进、角色图标被框包在里面、徽标还在显示运行中的量。逐条：① **整行缩进**——`.sessionRow` 原来只把缩进加在 `.title` 的 `padding-inline-start`（内容右挪），行的外框仍从最左铺满整宽；改成每行是 flex 行 `[图标格][框 .rowBox]`，`.sessionRow`/`.routerChildRow` 用 `margin-inline-start: var(--dsh-workspace-indent)` 让**图标 + 框整体**每级右移 2em（父行 depth 0 不缩进），并去掉原来的内容 padding 缩进；`.rowBox` 用 `flex: 1` 占满剩余宽度，右缘仍贴侧栏边（不因为缩进而变窄）。② **图标移到框外**——每行拆成 `.roleIconCell`（框外左侧格，宽约 24px）+ 内层 `.rowBox`（边框 + 圆角 + hover/选中底色 + 活跃 wash 都改落在框上）；细边框、hover/选中底色、活跃会话的淡色 wash（`data-row-running` 现选到 `.rowBox::after`）、行高 32px/圆角/行间距都不变；图标与框之间留 4–6px 小间距；`.projectRow` 工作区栏不动。③ **徽标去活跃小圆点**——删掉 `childBadgeDot`、`data-child-active` 与 `treeActiveChildren` 传参（含 WorkspaceBrowser 里 `activeChildren` 计算一并清掉），徽标只显示 `(已完成/总数)` 纯数字（折叠态可点 button、展开态纯文本，`data-child-count`/`data-child-done`/aria 不变）；树线、图标即展开按钮、`data-tree-toggle`/`data-role-icon`/`data-icon-running`、徽标可点快捷方式等 v9/v10/v11 行为都不变。


### 4.8 布局、回滚、生命周期

- 外层契约不变（`wide`、`expandSidebar`、section scroller 钩子），所以窄轨（不渲染列表）、嵌入（同一个 ForkSidebar 跑在 iframe 里）、手机布局都不受影响。快照查看器用自己的列表，不接树。官方抽屉模式（0.3.0-rc.2 起，视口窄于帧的 768px 断点）下外壳同样是 `wide`，会话树照常渲染在抽屉里；在抽屉里点会话行之后，官方帧自己把抽屉收起。
- **外壳的来源（2026-12-24 重做）**：`ForkSidebar.tsx`、`ForkSidebar.module.css`、`ForkLeading.tsx`、`scroll-handoff.ts`、`panel-pins.ts`、`PanelIcon.tsx` 是官方 `ui-sidebar` 0.3.0-rc.2 的 `SidebarRoot` / `HeaderLeadingControls` 及其依赖的逐字复制件（样式前 918 行与官方逐字节一致），本地改动一律标 `threadharbor:`。与官方的差异只有设计上定下的几条：主机行是列的第一块（macOS 桌面版在标题栏条之后）、不渲染品牌行、没有「新会话」按钮、`plugins` / `schedules` / `dsh-context` / `threadharbor-pairing` 四个入口留在右侧边栏（`RIGHT_SIDEBAR_PANEL_IDS`，不进左栏面板行）。孔与工厂照官方：外壳声明官方 `sidebar` 注册的八个孔（`threadharbor.sidebar.sessionTree` 顶替 `sidebar.workspaces`），并注册 `sidebar.panel.icon`、`sidebar.panel.trailing` 两个工厂，由工厂声明 `sidebar.panellist` 与 `sidebar.panellist.trailing`；`sidebar.panellist.actions` 由官方入口定制插件注册，所以左栏有面板行时面板区末尾会出现官方的「更多」（取消固定的入口、浏览插件、创建插件）。由此补齐的官方行为：抽屉模式（`role=dialog`、`aria-modal`、`data-shortcut-modal`、遮罩、焦点落位与交还）、面板固定 / 取消固定、「更多」菜单、面板行的图标与角标工厂、滚轮接力与拖拽边缘滚动、四个侧栏几何变量（`--dsh-sidebar-inline-padding` 等；会话区的行内边距读它们，旧外壳没给，取到的是空值）。
- **窄屏浮层与官方抽屉的分工**：`src/mobile-layout.ts` 是本包自己的模块，只在帧的抽屉断点（768px）之上、1024px 之下接手——那里官方帧仍把侧栏当作第一列，本包让侧栏浮在页面上，点遮罩或点导航之后替用户按一下官方的收起按钮。窄于 768px 时官方帧自己就是抽屉，本模块整个让位：不加样式、不拦点击。它按外壳的标记（`data-threadharbor-sidebar`、`data-sidebar-toggle`、`data-sidebar-scrollport`）认侧栏列，**不按「帧的第一个子元素」认**——抽屉模式下排在最前的是官方遮罩，2026-12-24 之前因此抽屉里点会话行、点收起按钮都没有响应。
- 回滚（现状是**两步**，缺一不可）：
  1. localStorage 里把 `threadharbor.sidebarFork` 设为 `off`，ForkSidebar 不再注册（开关在 `src/sidebar-fork/register.ts`，读 `SIDEBAR_FORK_STORAGE_KEY`），八个孔与两个工厂都不声明。
  2. 官方 `ui-sidebar` 的停用写在本包 `cordis.patch.yml`（`- id: ui-sidebar` / `disabled: true`，随插件分发）；回滚时在 profile 覆盖层写一条同 id、`disabled: false` 的补丁覆盖它，官方 `sidebar` 行恢复后声明 `sidebar.workspaces`，官方浏览器照旧注册并渲染。
  只做第 2 步不做第 1 步会出现两个 `sidebar` 注册，启动即失败。回滚后 dsh-router 往 `threadharbor.sessionTree.sources` 的注入因为没有声明者而静默等待，不取数、不报错。
- 生命周期：数据源条目随树形浏览器挂载、卸载；`sources` store 在浏览器注册作用域里创建，随 `dispose` 清空；C2 / C5 的动作转发随同一个作用域安装与还原；C3 的监听随浏览器组件挂载与卸载；HMR 下注入寿命跟随声明者。

## 5. dsh-router 侧

### 5.1 宿主侧汇总路由

- `GET /router/collaboration/dispatched-sessions` → `{ rows, generatedAt }`，带 `ETag`（rows 的稳定哈希），支持 `If-None-Match` 返回 304。沿用 `routes.ts` 现有 handle 的鉴权与同源约定，只读。
- 新模块 `src/collaboration/dispatched-sessions.ts`：
  - 遍历 `roots/*/tasks/*/*.json`，沿用 `records.ts` 的 path-guard；只取 `kind === 'assignment'`。
  - 每条记录的每个 `sessions[]` 项生成一行：`childSessionId`、`parentSessionId`（取自该项，见下）、`roleName`（`label` 缺失时取 `title` 里「：」前的部分）、`workLabel`、`createdAt`、`updatedAt`；`rootSessionId` 与 `taskId` 只用于排查，不进契约。
  - **父会话 id 的来源（v2 新增）**：派发时父会话已知（`dispatch.ts:1048` 的 `agentId(parent)`），在写分工记录时把它写进 `sessions[]` 项的一个可选字段 `parentSessionId`。这是对记录形状的一次**只增不改**的扩展：`records.ts` 的读取与校验要放行这个可选字段，旧记录没有它也能读。不新增其它写盘路径。
  - **写入路径要一并保留 `parentSessionId`（v3 补）**：`records.ts` 的会话项映射原本只保留 `sessionId` / `label`，新增的可选 `parentSessionId` 要在两处一并保留——`create` 的快照（约 284–285 行）与 `update` 的补丁快照（约 406–407 行）；dsh-router 一侧的实现已经这样做了，这里写明以防实现漂移。
  - 同一个 `childSessionId` 出现多次（续派、多次分工）时取 `updatedAt` 最大者。
  - 缓存：按文件路径 + mtime + size 缓存解析结果；每次请求先 stat，只重读变化的文件；整次扫描 2 秒内复用。
  - `workLabel` 原样透传，未知值不拦。

### 5.2 浏览器侧数据源条目

新模块 `src/client/sidebar-tree-source.ts`：

- `ctx.slots.inject('threadharbor.sessionTree.sources', () => ctx.slots.register({ name: 'threadharbor.sessionTree.sources', id: 'dsh-router' }, RouterSessionTreeSource))`。slots 不可用时警告并跳过，写法照 `applyWorkbench` 现有的守卫。
- 组件不渲染可见内容。挂载时开始取数并 `publish(rows)`，数据变化时再推，卸载时停表并 `publish(null)`。
- 推送前补父会话：行里没有 `parentSessionId` 时（派发本功能上线前的旧记录），用会话清单 `ctx.sessions.list.byId[childId]?.parentId` 补上（`projectList` 给目录里的子会话带了这个字段，§2.7）；补不到就不补，由树形浏览器回退到目录推导。
- 取数与门控：先按官方会话清单快照（`ctx.sessions.list` 的 `byId`）判断有没有 `origin === 'subagent'` 的子会话——没有就不拉取、不轮询，只订阅清单（清单变化时回调，不靠轮询判断）；清单里出现 subagent 子会话后去抖 250ms 拉一次。有子会话才拉取并 `publish(rows)`；拉到的行非空时每 4 秒轮询（接住 `workLabel` 这类只改记录、不改会话清单的变化），拉到 0 行时停止轮询、回到等清单变化的待命状态（比如存在的只是非 Router 来源的子智能体）。清单里已经没有 subagent 子会话时撤回已发布的行（`publish([])`）并停轮询。其余不变：页面不可见时暂停、恢复可见时立即拉一次；会话列表快照变化时去抖 250ms 拉一次，这样派发后不用等轮询。同一时刻只有一个在途请求，卸载后丢弃响应。失败时保留上一次的好数据、记一次 warn，间隔退避到最长 30 秒后恢复。
- 复用 `createCollaborationApi` 的同源 fetch 写法。
- 契约文本同时写进两仓文档。dsh-router 只依赖孔名和 props 形状（字符串常量），不依赖 threadharbor 包。

### 5.3 缺席、顺序、卸载

- threadharbor 不在场或 fork 关闭：孔不声明，注入静默等待，不取数、不报错。
- 加载顺序无关：注入等声明。
- 卸载：注册随插件卸载撤销；组件卸载时撤回数据。
- 两仓互不 import。

## 6. 代表性路径

1. 用户在会话 S 里让 Router 派发一个 worker。宿主侧 `router_dispatch` 建子会话 C（subagent 来源，父会话 S），写下分工记录（含 `parentSessionId: S`）。
2. dsh-router 的数据源条目在会话列表变化时立即拉一次汇总路由，把 C 推给树形浏览器。
3. 树形浏览器发现 S 的子会话集合多了 C，且 S 是当前选中的会话 → R1 展开 S。S 行下面出现子行：会话标题 + 角色名小标签 + 「待处理」。
4. worker 开始干活，下一次轮询把状态换成「进行中」，子行出现运行中状态点。
5. 用户点子行 → `ctx.uiWorkspace.openSession(C)`，C 在中间整页打开并成为选中会话。R2 保证 C 的祖先保持展开。
6. 用户手动收起 S → 保持收起，直到用户自己再展开，或 S（此时为选中会话）又派生出新子会话。
7. 用户在手动排序下对 S 的某个会话行分叉 → 官方 `placeFork` 写官方 store 的同一刻，复制件 store 收到同样的落位，新分叉直接落在源会话上方。
8. 用户归档一个会话后在提示条点「显示已归档」→ 官方视图状态与复制件视图状态同时切到「显示已归档」，左侧列表显示已归档行。
9. 失败与清理：dsh-router 没装 → 没有数据源，列表就是官方平铺；拉取失败 → 保留上一次的数据并记一条 warn；侧栏收起、浏览器卸载 → 数据源撤回、停表、动作转发还原。

## 7. 不做的事

- 不改官方包，不改 profile，不停用官方注册。
- 不改 Router 的记录读取接口与路径约定；记录形状只增加一个可选字段 `parentSessionId`（§5.1），不新增写盘路径。
- 展开状态不持久化。
- 子行不拖拽、不置顶、不归档、不进搜索、不挂菜单和悬停卡片。
- 快照查看器不接树。
- 不升级 threadharbor 钉住的依赖版本，不 vendor 运行时代码。
- 不做 SSE 或宿主事件（现在没有可用的）。
- 不为桌面原生菜单里的 ⌘K / ⌘O 菜单项另做补偿（§4.4 C3 已列）。

## 8. 验证与测试计划

threadharbor（实现已按下列测试文件落地）：

| 测试（文件） | 覆盖 |
| --- | --- |
| `router-children` 单测（`tests-client/session-tree-derivation.spec.ts`） | 父会话优先取契约里的 `parentSessionId`；缺省时回退目录；非 Router 子会话过滤；多层嵌套与缩进深度；防环；深度封顶；兄弟排序；父会话解析不到时不画 |
| `expansion-store` 单测（`session-tree-expansion.spec.ts`） | §4.6 的全部用例（成员变化口径）：首帧无数据、数据晚到 → 不展开；晚到后出现新成员 → 展开；数据源撤回再重推 → 手动收起保持；R2 仅选中变化执行、有手动收起祖先时整链不动 |
| `sources` / 数据源推导单测（`session-tree-parent-row.spec.ts`） | 数据源缺席（null/空数组）→ 空索引整树平铺；有行时按父子链接进树；目录回退只用真实 `parentId`、不回退成自环；运行点口径（实时状态表优先、其次会话清单、其次记录 running、缺省按「进行中」）；工作状态原样透传；标题回退角色名再回退 id |
| 视图 store 单测（`session-tree-view-store.spec.ts`） | 独立持久化键；首次从官方键取种子；pin/fork 排序动作 |
| 动作转发单测（C2、C5，`session-tree-archived-sync.spec.ts`） | 路径 A：`placeForkOrder`、`pinSessionOrder` 的转发，复制件 store 与原函数各收到一次同样的实参、`placeForkOrder` 落位正确、重复安装不重复包、还原函数放回原函数；路径 B：复制件写入后官方持久化键收到同一落位（pin 与 fork 两条）、只改 `sessionOrderByAccount` 其余字段保留、官方键缺席时不创建；归档过滤双向同步：**真实官方 store 实例的内存态联动**（复制件写 → 官方内存/持久化同步、官方写 → 复制件内存同步、每次写入各调一次底层写入器不递归）；持久化键回退路径保留官方其它字段、不凭空造键 |
| 按键适配单测（C3，`session-tree-shortcuts.spec.ts`） | 桌面桥：只处理 `keyboard` 种类、核对当前配置 `revision`、忽略 `repeat`/composing、卸载取消订阅、Linux 桌面不订阅桥；网页：真实 `keydown` 派发，官方监听先 `preventDefault` 时仍执行一次，本地控件已处理时不执行，`repeat` 忽略，catalog 冲突/issue 不匹配，改键（⌥ 组合）生效，非侧栏弹层不触发，一次按键只触发一次 |
| 菜单注册表 / 注册面单测（C4 + B1，`session-tree-register.spec.ts`） | `inject` 包含复制件读取的全部服务（含 `remote.directoryPicker`、`uiSession`、`uiSession.sessionStatus`）；`applySessionTree` 后 `threadharbor.sidebar.sessionTree` 孔有 `WorkspaceBrowser` 占用者、声明数据源孔、行提示条 overlay 条目声明 keyed 孔；官方 `workspace` 种类上没有新增注册、自有种类上恰好一条代理贡献；解析自有种类得到且仅一份菜单（含 `open-in-app` 与第三方贡献、id 沿用原视图、rename/delete 不走官方解析而走复制件请求、其它项走 `select`）；`signal` 取消时释放嵌套解析 |
| 浏览器挂载测试（`session-tree-browser.spec.tsx`） | 挂载真实 `WorkspaceBrowser` + 真实形状 workspaces/sessions：数据源孔收到 `{ sourceId, publish }`；父行出现展开标记、默认收起；展开后子行渲染（标题/角色标签/工作状态/运行点/缩进）；点击子行调用 `open(childId)`；父行「n 个子智能体运行中」不变；三层树（root→child→grandchild）在 SessionTree 与 FlatList 两种模式下孙辈渲染、缩进递增（12px→24px）、孙辈展开标记与点击打开；数据源缺席整树平铺；搜索结果不显展开标记、不渲染子行；窄轨不渲染行 |
| 布局门禁测试（`session-tree-layout.spec.tsx`） | 窄轨折叠时不渲染 `threadharbor.sidebar.sessionTree` 孔（父行/子行不挂载）；看远端（嵌入远端页面）时不渲染会话树孔 |
| 子行/父行组件测试（`session-tree-child-row.spec.ts`、`session-tree-row.spec.tsx`） | 子行标题回退角色名→id、角色标签、工作状态、缩进、点击打开、选中高亮、中英双语；v12：角色图标在框外（`[class*="rowBox"]` 之外）、标题/角色标签/工作标签在框内、徽标无活跃小圆点（无 `.childBadgeDot`/`data-child-active`）、CSS 框落在 `.rowBox`（单层 0.5px 发丝线、无 paint-inset、选中升 l4）、`.rowBox` 用 `flex: 0 1 auto`（内容自适应）并带 `padding-inline: 8px`、工作区分组栏加框+底色（`.projectRow` 有 `box-shadow` 与 `background-color`）；v15：父行徽标与 `.rowResting`、`.rowActions` 移出 `.rowBox`（徽标是框的兄弟、在框之后，不在框内）；父行有子会话才出箭头、展开态切换、无子会话不画箭头；父行同时渲染展开箭头与行首槽（`sidebar.session.row.leading` 不被箭头吞掉，箭头在独立格）；v11：父行 `data-row-running`（自身 running 或有运行子会话）与子行 `data-row-running`（running）断言、CSS 低对比底色规则（选到 `.rowBox`）；子会话徽标去外框（`.childBadge` 无 border/background/padding）的 CSS 文本断言 |
| 注册与钩子测试（`sidebar-fork.spec.ts`、`session-tree-overlay.spec.ts`） | 新孔声明带 `inject: SIDEBAR_SECTION_INJECT`；外壳渲染新孔时传 `hookContext`；复制件 overlay 条目 id 不与官方相撞；行提示条渲染到 `threadharbor.sessionTree.toast` |
| 导航走官方服务（C7，`session-tree-navigation.spec.ts`） | 注册期不调用 `sessions.retain`（没有第二个 main-view 持有者）；点击 / 新建 / 取消归档逐个落到官方 `uiWorkspace` 的同名方法、实参原样透传；行内改名确认 = 一次 `workspaceOperation` retain 包住 `session.rename`、Host 拒绝时抛错；官方服务缺席时报错不退回私有实例；只注册改名与提示条两个 overlay |
| 外壳注册与渲染（`sidebar-fork.spec.ts`、`sidebar-fork-render.spec.ts`） | 注册顺序与官方一致（两个工厂先于 `sidebar`，随后 `shell.leading`）；八个孔与两个工厂的子孔声明；注入面与官方 `SidebarRootInjected` 同键（`startSession` / `toggleSidebar` / `selectPanel` / `setPinned` / `trackEntryClick` / hooks）；埋点走 `sidebar_menu_click`；设计：主机行在首、无品牌行、无「新会话」、四个入口不进左栏面板行；面板行经工厂渲染图标与角标、「更多」菜单、取消固定与固定回去、`plugins` 不可取消固定；`data-sidebar-*` 标记；抽屉属性（`role=dialog`、`aria-modal`、可访问名、`data-shortcut-modal`）与焦点交还；`ForkLeading` 的打开按钮带 `data-sidebar-opener` |
| 窄屏布局（`mobile-layout.spec.ts`） | 浮层标记；点遮罩不透给主列并收起；点导航后收起；桌面宽度不插手；壳晚挂载补标记；dispose。官方抽屉模式下让位：不标记、不加样式、抽屉里的点击原样放行、进出抽屉模式时标记撤掉与补回 |
| 真实槽位核心（`panel-mount.spec.ts`、`pairing-panel.spec.ts`，加载器 `tests-client/helpers/host-client-module.ts`） | 用宿主的模块表加载器加载已装 `dsh-client-ui-slots` 的真实 `SlotCore`，断言工厂与孔在真实核心里登记成功——`/client` 入口与模块表格式的问题，替身核心测不出来 |

dsh-router：

| 测试 | 覆盖 |
| --- | --- |
| 宿主 `dispatched-sessions` 单测 | 多个根会话汇总；同一子会话取最新记录；`parentSessionId` 从记录带出、旧记录缺省；`label` 缺失时的回退；非 assignment 记录忽略；path-guard；文件变化后缓存失效 |
| 记录读写单测 | `sessions[]` 项带可选 `parentSessionId` 能写能读（`create` 与 `update` 两条写入路径都保留该字段）；旧记录无此字段照常读 |
| 派发单测 | 派发写分工记录时带上 `parentSessionId` |
| 浏览器数据源单测 | 孔没声明时不注册；挂载推送、卸载撤回；缺 `parentSessionId` 的行用会话清单补；页面不可见时暂停；失败保留旧数据 |

门禁：两仓各自按自己的 README / AGENTS.md 跑类型检查、测试、构建。实机验收走两步：先在隔离实例里跑 `scripts/probe-session-navigation.mjs`（真实点击 24 项，含「上次查看的是真实会话」后的切换、官方新建 / 归档当前会话 / 撤销 / 置顶、复制件改名、⌘K，步骤见文件头；2026-12-23 修复时同一脚本在旧代码上 21/24、新代码 24/24）；左栏外壳另有 `scripts/probe-sidebar-shell.mjs`（真实浏览器 40 项：设计、几何变量、面板行 /「更多」/ 取消固定、窄轨、抽屉、768–1023px 浮层、模拟 macOS 分支，步骤见文件头；2026-12-24 重做外壳时，旧外壳在同一脚本里恰好只在官方行为那几项上失败——几何变量为空、没有滚动视口、没有工厂图标与角标、没有「更多」、没有 `data-sidebar-opener`——并复现抽屉里点击无响应）；再由用户重启桌面版后走 §6 的路径，并逐条对照验收 1–7；网页版另走一遍 ⌘K / ⌘O。

## 9. 风险与未验证项

1. **动作转发的入口可达性**（C2、C5）：**已核实**——`ctx.uiWorkspace.view` 是运行时的普通字段（官方视图实例的 `actions` 传给 `UiWorkspaceService` 存成普通字段），cordis 对非函数、无跟踪标记的对象原样返回，`actions` 是稳定对象（§4.3 C2）；退路（在 `ctx.sessions.fork` 上包装）仍要在实现时先验证再用。
2. **桌面键盘桥是产品内部接口**（C3）：`window.dshDesktop.keyboard` 的消息形状来自预加载脚本，DSH 升级可能变；变了的表现是桌面上 ⌘K / ⌘O 重新失效，不影响其它功能。
3. **工作区菜单代理的失败文案**（C4）：被代理的第三方动作失败时只显示通用提示（原动作的 `failureLabel` 不在视图里）。
4. **类型依赖随 DSH 漂移**：2026-12-24 已把 `@deepseek-ai/*` 开发依赖升到 0.3.0-rc.2、删掉 `compat-0.3.0-rc.2/`，复制件与外壳直接用官方类型（§4.2）。残留的风险是 DSH 下一次升级后同样的漂移再来一遍；信号是两套类型检查报错与探针失败，届时升级依赖并重新对照复制件，不再加兼容层。
5. **别的声明者**：五个子槽在已装客户端包里的其它声明者，实现第一步全量核对（§4.1）。
6. **外壳与已装 ui-sidebar 的漂移**：2026-12-24 已解决——外壳按 0.3.0-rc.2 的 `SidebarRoot` 重新复制，缺的官方行为（抽屉、面板固定与「更多」、图标 / 角标工厂、滚轮接力与拖拽边缘滚动、焦点管理、`data-sidebar-*` 标记、几何变量）全部补齐，设计差异见 §4.8。尚未在真机验证的：macOS 桌面版的标题栏条与窗口角座位只在网页里模拟过（把 `data-platform` 标成 `darwin`），窗口半透明材质与红黄绿按钮属于 Electron 外壳；Windows 标题栏分支只有类型检查与替身单测覆盖。外壳连同样式约 2200 行，DSH 每次升级都要与官方重新对照（对照办法见容器 `docs/EXPERIENCE.md`）。
7. **复制件的升级成本**：约 6700 行，DSH 每次升级要重新对照；本方案额外依赖了三处官方内部位置（§2.4 的 `placeFork`、§2.5 的键盘桥、§2.6 的动作 id 拼法），升级时要一并对照。
8. **轮询**：4 秒一次的小请求，宿主侧靠 mtime 缓存兜住；没有事件通道可换。

## 10. 已定事项

| # | 事项 | 用户的决定 |
| --- | --- | --- |
| D1 | 工作区「…」菜单的重命名、删除 | **复制件自带对话框和菜单项，去掉官方失效的两项，不出现两份**（§4.4 C4） |
| D2 | ⌘K 搜索、⌘O 添加工作区两个快捷键 | **加按键监听补偿，接回复制件**（§4.4 C3；桌面需走原生键盘桥） |
| D3 | 刚打开时，选中会话已有的 Router 子会话是否展开 | **保持收起**（默认收起，包括这种情况；§4.6 R0） |
| D4 | 子行主标题 | **会话标题为主标题，角色名作为小标签显示在旁边**，工作状态与运行状态点照旧（§4.7） |
| D5 | 展开 / 收起 | **默认收起；当前选中的会话派生出新子会话时自动展开并保持，直到用户手动收起；手动收起按父会话记住，直到用户再展开或该父会话下出现新子会话**（§4.6）。非选中的父会话来了新子会话时，既不清它的手动收起标记、也不自动展开；只有当前选中的会话下出现新子会话才自动展开（Router 已认可的保守读法） |
| D6 | 进树的子会话 | Router 派出的所有子会话，不论角色；其它来源保持现状（§4.5） |

## 11. 拆分建议

- **threadharbor（一条线，顺序做）**：先复制 + 注册（含新孔的滚动钩子）+ 视图状态 + 各项补偿（C1–C6，不含树）并过门禁；再做纯函数（推导、展开状态机、sources）、子行组件、接三处渲染点。补偿里 C2 / C5 的入口可达性核对放在最前面，不成立就先报告。
- **dsh-router（并行）**：记录可选字段 + 宿主汇总路由 + 浏览器数据源 + 文档。
- **联调**：两仓都合入工作区分支后，在桌面实机走 §6 的路径，再进代码评审与独立测试。

## 附录 A：找茬意见与本稿的对应

| 找茬 | 落在哪 | 最终做法 |
| --- | --- | --- |
| B1 子行主标题 | §4.7、§10 D4 | 会话标题为主，角色名小标签 |
| B2 「显示已归档」 | §4.4 C5、§2.7 | 在官方 `actions.setArchivedFilter` 上转发到复制件状态；其余提示条按钮核过无同类问题 |
| B3 展开规则 | §4.6 | 手动收起按父会话记住；自动展开只有 R1、R2 两种情况 |
| B4 分叉落位 | §2.4、§4.3 C2 | 在官方写落位的那一刻（`placeFork` → `view.placeForkOrder`）转发 |
| B5 滚动钩子 | §2.2、§4.1 | 新孔声明带 `inject: SIDEBAR_SECTION_INJECT`，外壳渲染时传 `hookContext` |
| N1 快捷键 | §2.5、§4.4 C3 | 网页 / Linux 走冒泡阶段；桌面走原生键盘桥；处理焦点、弹层、改键、网页默认键；不重复触发 |
| N2 工作区菜单 | §2.6、§4.4 C4 | 仍用官方共用弹层；自有目标种类 + 代理转发，只换两项动作 |
| N3 父会话 id | §4.5、§5.1 | 契约加 `parentSessionId`，派发时写入记录；旧记录用会话清单补 |
| N4 测试 | §8 | 补快捷键去重、菜单不重复、归档过滤、分叉落位、滚动钩子、窄轨 / 嵌入 / 手机 |
| N5 文档 | §10、§4.8、§9 | 四项改为已定；回滚两步写明；「已结束子会话会消失」这条风险已划掉（目录只增不减） |
