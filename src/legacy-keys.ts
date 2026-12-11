/**
 * 旧的主机登记留在哪里（设计文档 §11.1）。
 *
 * 这些键升级后不再被使用，也不迁到中心；实现不在第一次启动时静默删它们，
 * 设置页给用户一条「旧的主机登记还在」，用户点确认之后才由本机插件删除。
 * 这里只负责「还在不在」——键名照设计文档原样写死在本仓，不从宿主包引入，
 * 因为宿主那条线会随旧能力一起删掉这些导出。
 */

/** 设置槽（threadharbor-host-store）里不再使用的旧键。 */
export const LEGACY_DOCUMENT_KEYS: readonly string[] = [
  'dsh.host.registry',
  'dsh.host.identity',
  'dsh.host.self',
  'dsh.tailscale.peers',
  'dsh.tailscale.refresh',
  'dsh.tailscale.refreshed',
  'dsh.tailscale.error',
]

/** 浏览器 localStorage 里不再使用的旧键。 */
export const LEGACY_BROWSER_KEYS: readonly string[] = [
  'threadharbor.sidebarTree',
]

/** 读浏览器存储的那一面；读不动的地方由接线层包住。 */
export type LegacyBrowserStorage = {
  getItem(key: string): string | null
}

/**
 * 现在还留着哪些旧键。
 * @param document - 设置槽里的文档；通道缺席或命名空间不存在时是 undefined。
 * @param browser - 浏览器存储。
 * @returns 还留着值的旧键，按「设置槽在前、浏览器在后」的固定顺序。
 */
export function legacyKeysPresent(
  document: Record<string, string> | undefined,
  browser: LegacyBrowserStorage,
): readonly string[] {
  const present: string[] = []
  for (const key of LEGACY_DOCUMENT_KEYS) {
    const value = document?.[key]
    if (typeof value === 'string' && value !== '') present.push(key)
  }
  for (const key of LEGACY_BROWSER_KEYS) {
    const value = browser.getItem(key)
    if (typeof value === 'string' && value !== '') present.push(key)
  }
  return present
}
