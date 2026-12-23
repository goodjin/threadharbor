import { defineConfig } from 'vitest/config'

// The official packages the specs load for real (`@deepseek-ai/dsh-client-ui-*`
// 0.3.0-rc.2) are devDependencies of this repo, pinned to the version the
// desktop app ships, so the node resolver finds them in node_modules. Browser
// code lives under each package's `/client` entry; the package root is the
// host-loader entry and exports no component (0.3.0 package layout).

export default defineConfig({
  esbuild: {
    // The client half is jsx: react-jsx (automatic runtime) per tsconfig.base.
    // Vitest's esbuild can't read that from the root tsconfig.json (which is a
    // references-only project with "files": []), so the JSX mode is pinned here
    // — without it the classic transform emits bare `React.createElement` and the
    // renderer dies with "React is not defined".
    jsx: 'automatic',
  },
  plugins: [
    // The session-tree browser copy (verbatim from the official ui-workspace)
    // imports local `.module.css` stylesheets (e.g.
    // `../rows/WorkspaceBrowser.module.css`). Node's ESM loader refuses the
    // unknown `.css` extension when a spec imports a source module that in turn
    // imports one, so the import fails at collection. Serve an empty module for
    // the stylesheets pulled in by the copied *dialog* files (session-actions
    // and RenameSession), whose specs assert on text/call-backs, never styling.
    // Scoped by importer so the row/child-row specs — which DO assert on real
    // CSS-module class names (css.roleTag, css.selected, …) — keep the real
    // stylesheet. Test-only — build/runtime resolve the real stylesheets.
    {
      name: 'session-tree-empty-css',
      enforce: 'pre',
      resolveId(source, importer) {
        if (!source.includes('.module.css')) return null
        if (!importer) return null
        if (importer.includes('session-actions/') || importer.endsWith('RenameSession.tsx')) {
          return '\0session-tree-empty.css'
        }
        return null
      },
      load(id) {
        if (id === '\0session-tree-empty.css') return 'export default {}'
        return null
      },
    },
  ],
  test: {
    include: ['tests-client/**/*.spec.ts', 'tests-client/**/*.spec.tsx'],
    // The browser half now imports `@deepseek-ai/dsh-client-ui-primitives` (the
    // sidebar fork renders the official shell, Tooltip and icons included), and
    // that package's built files import their own `.module.css`. Node's ESM
    // loader refuses an unknown `.css` extension, so the package must be
    // transformed by Vite (which turns the stylesheet imports into empty
    // modules) instead of being externalized — otherwise any spec that imports
    // the entry fails at collection with "Unknown file extension .css".
    server: { deps: { inline: ['@deepseek-ai/dsh-client-ui-primitives'] } },
    // Node everywhere except the files that touch a real browser-like
    // `window` (sessionStorage/localStorage, heartbeat timers). The panel's
    // own rendering asserts through renderToString, which needs no DOM.
    environment: 'node',
    environmentMatchGlobs: [
      ['tests-client/panel-mount.spec.ts', 'jsdom'],
      ['tests-client/panel-interact.spec.ts', 'jsdom'],
      ['tests-client/rollup-section.spec.ts', 'jsdom'],
      ['tests-client/session-tree-row.spec.tsx', 'jsdom'],
    ],
  },
})
