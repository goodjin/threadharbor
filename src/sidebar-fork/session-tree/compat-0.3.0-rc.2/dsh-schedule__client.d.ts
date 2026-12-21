/**
 * 编译期兼容声明：@deepseek-ai/dsh-schedule/client 子路径。
 * 0.2.0-rc.2 的 node_modules 里没有这个子路径导出。
 * 来源：@deepseek-ai/dsh-schedule/client@0.3.0-rc.2 package.json exports；复制件只用到它的
 * 类型合并副作用（SessionActivity family key 扩展等），运行时不消费。
 * 升级 threadharbor 的 @deepseek-ai/* 依赖到 0.3.0-rc.2 后删除本文件。
 */
declare module '@deepseek-ai/dsh-schedule/client' {
  export {}
}
