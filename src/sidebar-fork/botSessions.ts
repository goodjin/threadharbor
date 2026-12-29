// Only hide sessions confirmed by the active Bot list, never infer from title or preset.
let ids = new Set<string>()
const listeners = new Set<() => void>()
export function publishBots(next: string[]) {
  if (ids.size === next.length && next.every(id => ids.has(id))) return
  ids = new Set(next)
  for (const listener of listeners) listener()
}
export const botSessions = {
  snapshot: (): ReadonlySet<string> => ids,
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
}

/**
 * 从会话列表快照里去掉 Bot 的长期会话：既不在 Worker 列表出现，也不进所属工作区的行。
 * 只动 ids 和 byId，其余字段原样保留；没有 Bot 时原样返回。
 */
export function withoutBotSessions<T extends { ids: readonly string[]; byId: Record<string, unknown> }>(
  list: T,
  bots: ReadonlySet<string>,
): T {
  if (bots.size === 0) return list
  const byId = { ...list.byId }
  for (const id of bots) delete byId[id]
  return { ...list, ids: list.ids.filter((id) => !bots.has(id)), byId }
}
