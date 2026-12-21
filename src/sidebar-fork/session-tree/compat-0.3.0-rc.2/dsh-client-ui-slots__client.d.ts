/**
 * 转发声明（编译期兼容层）：@deepseek-ai/dsh-client-ui-slots@0.2.0-rc.2 已装，但 0.2.0-rc.2 的
 * package.json exports 只有 `.` 与 `./src/*`，没有复制件 import 的 `/client` 子路径。
 * 这里转发已装包的真实入口声明；0.3.0-rc.2 新增的字段（如 `inline`）在 augmentations.d.ts 里补。
 * 由 tsconfig.client.json 的 paths 把 `@deepseek-ai/dsh-client-ui-slots/client` 指到本文件。
 * 升级 threadharbor 的 @deepseek-ai/* 依赖到 0.3.0-rc.2 后删除本文件与对应 paths。
 */
export * from '../../../../node_modules/@deepseek-ai/dsh-client-ui-slots/lib/types/index.js'
