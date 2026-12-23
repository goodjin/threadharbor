# vendor/ — 非客户端模块的本地内联复制件

## 为什么存在

threadharbor 的浏览器半边（`src/sidebar-fork/session-tree/browser/`）是官方
`ui-workspace` 0.3.0-rc.2 的复制件，它 import 了几个 **既不是客户端模块、也没有
`dsh.client` 的普通包**：

- `@deepseek-ai/dsh-util-text-search`
- `@deepseek-ai/dsh-util-values`
- `@deepseek-ai/dsh-util-workspace-path`
- `@deepseek-ai/dsh-api-workspace-controller/default-workspace`

宿主浏览器的模块表（`dsh-client-modules` 的 `resolveModuleId`）只认三类：

1. 静态基线（`react`、`react-dom`、`react/jsx-runtime` 等）；
2. `provides` 提供的（如 `dsh-client-store` 由 ui-primitives 提供）；
3. 有 `dsh.client` 的客户端模块包，其 `/client` 后缀会被剥成包名去查表。

上面 4 个包都不属于这三类，所以一旦在 `client.js` 里留成 `require("@deepseek-ai/…")`，
真实页面加载时会报
`import failed: … missed the module table — not a materialized module, and no registered package factory`，
整个 threadharbor 客户端插件装不上 → 侧栏 fork 没注册 → 左栏退回官方平铺列表。

官方 `ui-workspace` 的产物是把这些**内联**进自己 bundle 的（它只 require
primitives / client-store / cordis）。本目录做同样的事：把这些包里复制件
**实际用到的函数**以本地文件的形式内联进来，`tsdown` 会把它们打进 `lib/client.js`，
运行时零外部依赖。

## 文件清单

| 文件 | 来源包 / 版本 | 复制了什么 | 本地改动 |
| --- | --- | --- | --- |
| `text-search.ts` | `@deepseek-ai/dsh-util-text-search` 0.3.0-rc.2（`src/index.ts`） | 整份 `TextSearchIndex` / `SearchKeys` | `fuzzysort` 改指本地 `./fuzzysort`；`LocalizedText` 类型改用本地最小声明（复制件未用到 `localizedValues`）；`.ts` 后缀去掉 |
| `fuzzysort.ts` | `fuzzysort` 4.0.2（`fuzzysort.js`） | 整份默认导出（`single/go/highlight/score/remap/prepare/snapshot/cleanup`） | 无（仅加文件头） |
| `fuzzysort.d.ts` | 无（上游 4.0.2 未随包发 `.d.ts`） | `Prepared` 类型与默认导出形状 | 本地最小声明，覆盖复制件用到的 `prepare` / `single` |
| `values.ts` | `@deepseek-ai/dsh-util-values` 0.3.0-rc.2（`src/index.ts`） | 只复制用到的 `assertNever` | 带来源 JSDoc；只保留这一个函数 |
| `workspace-path.ts` | `@deepseek-ai/dsh-util-workspace-path` 0.3.0-rc.2（`src/index.ts`） | 只复制用到的 `abbreviateHomePath` / `workspaceTitleOf` 及其内部 helper | 带来源 JSDoc；未复制 `file-address`（两个用到的函数都不依赖它） |
| `default-workspace.ts` | `@deepseek-ai/dsh-api-workspace-controller` 0.3.0-rc.2（`src/default-workspace.ts`） | 整份 `workspaceDisplayTitle` / `DEFAULT_WORKSPACE_DIRECTORY` | 无（仅加文件头） |
| `fuzzysort-LICENSE` | `fuzzysort` 4.0.2 | 上游 MIT 许可证原文 | 无 |

所有复制件保持与官方**逐字一致的行为**，只改 import 指向本地文件。

## 构建期注意：纯 JS 复制件要手工拷进 lib/types

`tsc` 未开 `allowJs`，`vendor/fuzzysort.js`（上游逐字节拷贝的纯 JS）不会被编译
输出到 `lib/types/`；而 tsdown 是**从 `lib/types/` 打包**的，text-search 按
相对路径引它，缺了就 `UNRESOLVED_IMPORT: Could not resolve './fuzzysort.js'`。
`scripts/build.sh` 在两条 tsc 之后把 `src/.../vendor/*.js` 原样拷到
`lib/types/.../vendor/`——新增纯 JS 复制件时无需额外配置，但要保持 `.js`
后缀（`.ts` 会被 tsc 严格类型检查，上游无类型注定红）。

## 何时删除

当 threadharbor 的浏览器半边不再从这 4 个包 import 任何东西（例如树形功能下线、
或官方把这些做进真正由宿主提供的客户端模块）时，删除对应 vendor 文件与引用。
若官方把 `dsh-util-text-search` 等升成有 `dsh.client` 的客户端模块并加进宿主模块表，
可改回直接 import，删除对应 vendor 文件。
