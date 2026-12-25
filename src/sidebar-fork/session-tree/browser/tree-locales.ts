/**
 * Fork-owned tree locale dictionaries, registered under the
 * `threadharbor-tree` namespace so the official `workspace` registration
 * (which runs first) does not shadow these fork-only keys.
 *
 * The keys are extracted from `locales.ts` dictionaries (the `tree.*` prefix)
 * so a single source of truth stays in `locales.ts`. Any new `tree.*` key
 * added to a locale there should be mirrored here.
 */
import { zh, en, ja, es, fr, de, ru, pt } from './locales.ts'

/** Namespace name for the fork-owned tree keys. */
export const TREE_NS = 'threadharbor-tree'

/** Extract `tree.*`-prefixed entries from a flat dictionary. */
function pickTreeKeys(dict: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const key of Object.keys(dict)) {
    if (key.startsWith('tree.')) {
      const value = dict[key]
      if (value !== undefined) out[key] = value
    }
  }
  return out
}

/** zh tree dictionary (source of truth for the key set). */
export const treeZh = pickTreeKeys(zh as Record<string, string>)

/** en tree dictionary. */
export const treeEn = pickTreeKeys(en as Record<string, string>)

/** ja tree dictionary. */
export const treeJa = pickTreeKeys(ja as Record<string, string>)

/** es tree dictionary. */
export const treeEs = pickTreeKeys(es as Record<string, string>)

/** fr tree dictionary. */
export const treeFr = pickTreeKeys(fr as Record<string, string>)

/** de tree dictionary. */
export const treeDe = pickTreeKeys(de as Record<string, string>)

/** ru tree dictionary. */
export const treeRu = pickTreeKeys(ru as Record<string, string>)

/** pt tree dictionary. */
export const treePt = pickTreeKeys(pt as Record<string, string>)
