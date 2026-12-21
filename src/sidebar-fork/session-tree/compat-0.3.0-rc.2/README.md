# session-tree compat 0.3.0-rc.2 — 编译期类型兼容层

本目录**只是编译期的类型兼容声明**，没有任何运行时代码（不 vendor 任何 .js / .ts 实现）。

## 为什么存在

`src/sidebar-fork/session-tree/browser/` 是 DSH 官方 `ui-workspace` **0.3.0-rc.2** 浏览器复制件，
但 threadharbor 的 `package.json` 里 `@deepseek-ai/*` 构建依赖仍 pin 在 **0.2.0-rc.2**：

- 一部分 0.3.0-rc.2 的包/子路径在 0.2.0-rc.2 的 node_modules 里根本不存在 → 本目录用
  `declare module '<包名>/client'` 补最小声明（只含复制件实际用到的导出）。
- 另一部分已装 0.2.0-rc.2 但导出形状不同（缺少新子路径或新导出）→ 本目录放「转发声明」文件，
  在 `tsconfig.client.json` 的 `paths` 里把对应子路径指向它；转发文件 `export *` 已装包的真实声明，
  再补 0.3.0-rc.2 新增的导出/字段。
- `Context` 上的新增服务与接口新增字段，用 `declare module` 接口扩展声明（见 `augmentations.d.ts`）。

运行时这些模块全部由宿主（桌面版 0.3.0-rc.2）提供，所以这里**只写类型**。

## 何时删除

**threadharbor 的 `@deepseek-ai/*` 构建依赖升到 0.3.0-rc.2 后，应把整个 `compat-0.3.0-rc.2/`
目录删除，并同步移除 `tsconfig.client.json` 中指向本目录的 `paths`。** 届时真实包的声明即覆盖
这里补的全部内容，保留本目录只会在类型升级后产生冲突。

声明来源：`/tmp/dsh-asar/dsh/node_modules/@deepseek-ai/<pkg>/src/`（0.3.0-rc.2 的 .ts 源码类型签名），
已装 0.2.0-rc.2 的声明在 `node_modules/@deepseek-ai/<pkg>/lib/types/`。

## 文件清单

| 文件 | 作用 |
| --- | --- |
| `dsh-api-workspace-controller__client.d.ts` | `declare module`：0.3.0-rc.2 workspace-controller `/client`（WorkspaceId / WorkspaceView / WorkspaceSnapshot / IWorkspaces 等） |
| `dsh-api-workspace-controller__default-workspace.d.ts` | `declare module`：`workspaceDisplayTitle` |
| `dsh-api-session-controller__client__directories.d.ts` | `declare module`：`selectSessionDirectory`（0.2.0 无此子路径） |
| `dsh-client-shortcuts__client.d.ts` | `declare module`：ShortcutCommand / ShortcutCatalogEntry / Shortcuts 等 |
| `dsh-client-ui-session-status__client.d.ts` | `declare module`：SessionStatusSnapshot / SessionStatus / UiSessionStatus |
| `dsh-client-ui-context-menu__client.d.ts` | `declare module`：ContextMenuTargetMap / ContextMenuBindings / ContextMenuButtonProps |
| `dsh-subagent__client.d.ts` | `declare module`：SubagentAddress |
| `dsh-agent-preset-registry__types.d.ts` | `declare module`：agent-preset 类型入口 |
| `dsh-api-remote-access__client.d.ts` | `declare module`：AccessEffect / RemoteEndpoint / ClientRemoteAccess |
| `dsh-util-workspace-path.d.ts` | `declare module`：abbreviateHomePath / workspaceTitleOf |
| `dsh-util-text-search.d.ts` | `declare module`：TextSearchIndex / SearchKeys |
| `dsh-util-values.d.ts` | `declare module`：assertNever |
| `dsh-api-remotes__client.d.ts` | 转发已装 0.2.0 的 `/client`，补 DirectoryListing / DirectoryEntry / ClientRemote.directoryPicker |
| `dsh-client-ui-slots__client.d.ts` | 转发已装 0.2.0 的 slots 入口到 `/client` 子路径 |
| `dsh-client-ui-primitives__client.d.ts` | 转发已装 0.2.0 的 primitives 入口到 `/client`，补 0.3.0 新增组件/hooks 与 HoverCard/Menu 新增 props |
| `augmentations.d.ts` | 模块扩展：cordis Context 服务、slots GlobalStandardProps / LocaleNamespaceMap / SlotFactoryMap、session-controller 新字段与重载、conversation 草稿初始化接口、typert 错误码 |

## tsconfig.client.json 的 paths

- `@deepseek-ai/dsh-api-remotes/client` → `dsh-api-remotes__client.d.ts`
- `@deepseek-ai/dsh-client-ui-slots/client` → `dsh-client-ui-slots__client.d.ts`
- `@deepseek-ai/dsh-client-ui-primitives/client` → `dsh-client-ui-primitives__client.d.ts`
- `@deepseek-ai/dsh-typert-protocol` / `@deepseek-ai/dsh-workspace/types` → 指向 pnpm 提升目录里已装的 0.2.0 类型（`node_modules/.pnpm/node_modules/@deepseek-ai/...`），让模块扩展与 WorkspaceId 品牌类型和真实包对齐。

注意：`node_modules` 的 `.pnpm/node_modules` 是 pnpm 的提升目录；如果 pnpm 安装布局变化导致这两条解析不到，可改用 `node_modules/@deepseek-ai/dsh-typert-protocol` 与 `node_modules/@deepseek-ai/dsh-workspace/types`（当前顶层未提升）。
