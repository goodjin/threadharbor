/**
 * Type-safe reader for the Router-subagent tree locale keys (§4.6 v5). The
 * browser root's `t` is typed against the official workspace namespace, so the
 * fork-owned keys go through this small helper: same "{name}" interpolation,
 * missing keys echo the key name (the test convention).
 */
export type TreeTranslate = (key: string, params?: Record<string, unknown>) => string

/** Build a TreeTranslate from any `{n}`-interpolating locale reader. */
export function treeTranslateFrom(t: (key: string, params?: Record<string, unknown>) => string): TreeTranslate {
  return t
}

