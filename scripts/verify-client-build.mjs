import { readFileSync, globSync } from 'node:fs'

const client = readFileSync('lib/client.js', 'utf8')
if (!client.startsWith('window.__ModuleLoader__.load(') || !client.includes('@goodjin2/dsh-threadharbor')) {
  throw new Error('DSH browser artifact does not register with the public module loader')
}
if (client.includes('@threadharbor/protocol')) {
  throw new Error('DSH browser artifact leaked @threadharbor/protocol into the module table; it must be inlined')
}

/**
 * The browser artifact must be one file.
 *
 * The module loader's `require` resolves only its own table (platform seed
 * words, materialized plugins, registered factories) — never files. A dynamic
 * `import()` in the source makes the bundler emit a sibling chunk and call the
 * factory parameter with its relative path, which takes the whole page down at
 * boot with "missed the module table". Two signals, because the minifier
 * renames the injected `require` parameter so calls cannot be matched by name:
 * chunk files on disk (emitted as `.cjs` beside the entry), and a relative
 * `.cjs` specifier inside the bundle (the source writes no such literal). The
 * invariant is currently held by `inlineDynamicImports` in the client build.
 */
const chunks = globSync('lib/*.cjs')
const relativeChunk = client.match(/["'`]\.\/[^"'`]*\.cjs["'`]/g)
if (chunks.length > 0 || relativeChunk !== null) {
  const named = [...chunks, ...(relativeChunk ?? [])].join(', ')
  throw new Error(
    `DSH browser artifact is not self-contained — split chunk(s): ${named} `
    + '(the module loader cannot resolve files; enforce inlineDynamicImports in the client build)',
  )
}

/**
 * No node builtins in the browser artifact.
 *
 * The platform seed table handed to the module loader lists react and the
 * client UI packages — no node builtins of any spelling. A host-side module
 * pulled into the browser graph puts a require of one into the factory, and
 * materialization dies with the same "missed the module table" error.
 *
 * Two spellings must both be refused. `node:os` survives minification as a
 * plain string. A bare `fs` does not appear as a bare word to grep for — the
 * minifier renames the callee — but the argument literal survives inside the
 * call parens, so each builtin name is matched as a call whose sole argument
 * is that quoted name. (A package that routes Node-only code by its `browser`
 * field only half-works: the resolver can still pull the Node entry in — the
 * `qrcode` PNG renderer shipped a bare `require('fs')` this exact way.)
 */
import { builtinModules } from 'node:module'
const bareBuiltins = [...new Set(builtinModules.map(name => (name.startsWith('node:') ? name.slice(5) : name)))]
const nodeBuiltin = client.match(/["'`]node:[^"'`]+["'`]/g)
if (nodeBuiltin !== null) {
  throw new Error(
    `DSH browser artifact requires node builtins the module table cannot resolve: ${[...new Set(nodeBuiltin)].join(', ')}`,
  )
}
const callShapeBuiltin = bareBuiltins
  .map(name => ({ name, hit: client.match(new RegExp(`\\((["'\`])${name}\\1\\)`, 'g')) }))
  .filter(entry => entry.hit !== null)
if (callShapeBuiltin.length > 0) {
  throw new Error(
    `DSH browser artifact calls node builtins by bare name (minified require keeps the argument literal): ${callShapeBuiltin.map(entry => entry.name).join(', ')}`,
  )
}

/**
 * The artifact must actually contain what the source exports.
 *
 * `lib/` is build output and is not committed, so a package can sit there holding
 * an artifact from an earlier day that still registers with the module loader
 * and still loads — every smoke check passes and the feature is simply missing.
 * This is the check that catches it: every named export of the browser half has
 * to be findable in the built file.
 */
const exported = new Set()
for (const source of globSync('src/client/**/*.ts')) {
  const text = readFileSync(source, 'utf8')
  for (const match of text.matchAll(/export\s+(?:async\s+)?(?:function|const|class)\s+([A-Za-z0-9_$]+)/g)) {
    exported.add(match[1])
  }
  for (const match of text.matchAll(/export\s*\{([^}]+)\}/g)) {
    for (const name of match[1].split(',')) {
      const trimmed = name.trim().split(/\s+as\s+/).pop()?.trim()
      if (trimmed !== undefined && trimmed !== '') exported.add(trimmed)
    }
  }
}
const missing = [...new Set([...exported])].filter(name => !client.includes(name))
if (missing.length > 0) {
  throw new Error(
    `DSH browser artifact is stale — missing from the build: ${missing.join(', ')}. `
    + 'Run `pnpm build`; lib/ is build output and is not committed.',
  )
}

/**
 * The browser artifact must materialize under the module loader's contract.
 *
 * Static scans prove purity; this smoke proves behavior. The loader hands the
 * factory one `require` that resolves only its table (platform seed words,
 * materialized plugins, registered factories) — never files, never node
 * builtins. Run the artifact's factory with exactly that contract: any
 * relative or `node:` request, or a crash at module scope, fails here instead
 * of taking the page down at boot. Platform modules the factory may touch are
 * permissive stand-ins; the load-bearing assertions are the two refused
 * specifier classes and a factory that returns exports.
 */
{
  const vm = await import('node:vm')
  // A host-provided module resolves here. The bundle's CJS interop helper
  // reads a module's own and inherited enumerable properties (via
  // `Object.getPrototypeOf`) to build its `default` interop shape, so the
  // stub must both hand back constructor-like values and carry the exports on
  // its prototype chain — a bare function proxy yields `class X extends
  // <module>` with `undefined`, which throws at module-evaluation time.
  const exportProto = new Proxy(function exports() {}, {
    get: (_t, prop) => {
      if (prop === 'then' || prop === Symbol.toPrimitive || prop === 'toString' || prop === Symbol.toStringTag) return undefined
      return universal
    },
    apply: () => universal,
    construct: () => universal,
  })
  const universal = new Proxy(function universal() {}, {
    get: (_target, prop) => {
      if (prop === 'then') return undefined
      if (prop === Symbol.toPrimitive || prop === 'toString' || prop === Symbol.toStringTag) return () => 'universal'
      return universal
    },
    apply: () => universal,
    // The bundle contains `class X extends <tabled module>`; a superclass must
    // be constructor-like, so hand back the proxy itself (a plain `{}` is not
    // a constructor and throws at class-definition time).
    construct: () => universal,
    getPrototypeOf: () => exportProto,
  })
  const requested = new Set()
  const tabledRequire = (spec) => {
    requested.add(spec)
    // The real module loader refuses file paths and node builtins; a stub that
    // quietly hands back a universal for bare `fs` would bless the very bundle
    // that takes the page down (the qrcode PNG renderer shipped that way).
    const bareName = spec.startsWith('node:') ? spec.slice(5) : spec
    if (spec.startsWith('./') || builtinModules.includes(bareName)) {
      throw new Error(`client-modules: require("${spec}") missed the module table — not a platform seed word, not a materialized module, and no registered package factory`)
    }
    // Every other bare specifier (host-provided client packages and materialized
    // modules alike) resolves to the universal proxy; recording the request lets
    // the assertion below report unexpected modules.
    return universal
  }
  let registeredId = null
  let factoryExports = 'factory did not run'
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(entry) {
          registeredId = entry.id
          factoryExports = entry.factory(tabledRequire)
        },
      },
    },
    console,
  }
  vm.runInContext(client, vm.createContext(sandbox), { filename: 'client.js' })
  if (registeredId !== '@goodjin2/dsh-threadharbor') {
    throw new Error(`DSH browser artifact registered as ${String(registeredId)}; expected @goodjin2/dsh-threadharbor`)
  }
  if (typeof factoryExports !== 'object' || factoryExports === null || Object.keys(factoryExports).length === 0) {
    throw new Error('DSH browser artifact factory did not materialize exports under the module loader contract')
  }
}
