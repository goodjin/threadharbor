/**
 * 编译期兼容声明：@deepseek-ai/dsh-util-text-search@0.3.0-rc.2。
 * 0.2.0-rc.2 的 node_modules 里没有这个包（包内对 fuzzysort 的运行时依赖与本类型层无关）。
 * 来源：src/index.ts（只补复制件实际用到的导出）。
 * 升级 threadharbor 的 @deepseek-ai/* 依赖到 0.3.0-rc.2 后删除本文件。
 */
declare module '@deepseek-ai/dsh-util-text-search' {
  /** The text one item offers to a search; absent and empty values never match. */
  export interface SearchKeys {
    readonly fuzzy?: readonly (string | undefined)[]
    readonly substring?: readonly (string | undefined)[]
  }

  /** Search index over one list; the constructor prepares every key of every item. */
  export class TextSearchIndex<T> {
    constructor(items: readonly T[], keys: (item: T) => SearchKeys)
    update(items: readonly T[], keys: (item: T) => SearchKeys): TextSearchIndex<T>
    search(query: string): readonly T[]
  }
}
