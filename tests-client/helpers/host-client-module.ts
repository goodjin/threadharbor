/**
 * Loads an official DSH client package for a spec the way the host's module
 * loader does.
 *
 * Since 0.3.0 a client package's `/client` entry is a bundle written for the
 * host's browser module table: it evaluates `window.__ModuleLoader__.load({
 * id, factory: require => … })` and exports nothing, so a plain Node import
 * of the subpath yields no exports (and throws where `window` is absent). The
 * package root is the host-loader entry (an empty `apply`). This helper reads
 * the published bundle, captures that record through a stand-in loader, and
 * runs the factory with a `require` that answers the bundle's externals.
 *
 * Only a self-contained bundle can be loaded this way. A bundle that requires
 * sibling chunk files (`dsh-client-ui-primitives` needs the host's shared
 * `client.rolldown-runtime.js`, which the npm package does not ship) cannot:
 * specs render those packages through the stubs beside this file instead.
 *
 * Test-only — build and runtime resolve the real packages from the host.
 */
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'

/** A loaded module: the exports its factory returned. */
export type HostClientModule = Record<string, unknown>

type LoadRecord = { id: string; factory: (require: (specifier: string) => unknown) => HostClientModule }

const cache = new Map<string, HostClientModule>()

const packageJsonOf = (id: string): string => createRequire(import.meta.url).resolve(`${id}/package.json`)

/**
 * Load one official client package's `/client` bundle.
 * @param id - Package name, e.g. `@deepseek-ai/dsh-client-ui-slots`.
 * @returns The module's exports, as the host's module table would hand them out.
 */
export function loadHostClientModule(id: string): HostClientModule {
  const cached = cache.get(id)
  if (cached !== undefined) return cached
  const entry = resolve(dirname(packageJsonOf(id)), 'lib/client.js')
  const nodeRequire = createRequire(entry)
  const loaderRequire = (specifier: string): unknown => {
    // The bundle's own chunk files and the static baseline (react and friends)
    // resolve from the package's directory; another client-module package goes
    // through this loader, as the host's `require` does.
    if (!specifier.startsWith('@deepseek-ai/')) return nodeRequire(specifier)
    const bundle = resolve(dirname(packageJsonOf(specifier)), 'lib/client.js')
    return existsSync(bundle) ? loadHostClientModule(specifier) : nodeRequire(specifier)
  }
  let record: LoadRecord | undefined
  const loaderWindow = { __ModuleLoader__: { load: (captured: LoadRecord): void => { record = captured } } }
  // The text is the host's own published bundle; only the two names it is given reach it.
  new Function('window', 'require', readFileSync(entry, 'utf8'))(loaderWindow, loaderRequire)
  if (record === undefined) throw new Error(`host-client-module: ${id} lib/client.js did not register with the module loader`)
  const loaded = record.factory(loaderRequire)
  cache.set(id, loaded)
  return loaded
}

/**
 * The real slot registry core, for the specs that seed a shell and read
 * registrations back out of it.
 */
export function realSlotCore(): typeof import('@deepseek-ai/dsh-client-ui-slots/client').SlotCore {
  return loadHostClientModule('@deepseek-ai/dsh-client-ui-slots')['SlotCore'] as typeof import('@deepseek-ai/dsh-client-ui-slots/client').SlotCore
}
