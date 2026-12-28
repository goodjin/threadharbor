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
