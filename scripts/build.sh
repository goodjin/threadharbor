#!/usr/bin/env bash
set -euo pipefail

node_modules/.bin/tsc -b tsconfig.json
# Browser half of the same package: src/client → lib/types/client. Kept out of
# the host tsconfig graph (separate role, jsx + DOM), so it compiles here on its
# own before the client bundle is packaged below.
node_modules/.bin/tsc -p tsconfig.client.json
# tsc has no allowJs, so plain-.js vendor files (fuzzysort, copied verbatim from
# upstream — see src/sidebar-fork/session-tree/vendor/README.md) are not emitted
# into lib/types; tsdown packages FROM lib/types, and the vendored text-search
# imports ./fuzzysort.js by relative path. Copy the vendor .js sources over
# byte-for-byte so a clean build (fresh clone, CI) resolves them.
mkdir -p lib/types/sidebar-fork/session-tree/vendor
cp src/sidebar-fork/session-tree/vendor/*.js lib/types/sidebar-fork/session-tree/vendor/
# The center ships inside this plugin package (命令 threadharbor-central).
# tsconfig.build.json flattens the output to packages/dsh-central/dist/main.js.
node_modules/.bin/tsc -p packages/dsh-central/tsconfig.build.json
# tsdown packages from lib/types/index.js (compiled output), so a stale lib/
# ships old code with a silent success. Fail here if any entry is older than the
# src it was compiled from. No-op when lib/ is freshly built by tsc above.
node scripts/check-freshness.mjs
node --import tsx/esm scripts/build.ts
# The browser artifact must self-register with the module loader, ship as one
# file, and carry every export the source declares.
node scripts/verify-client-build.mjs
