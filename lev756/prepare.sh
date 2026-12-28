#!/bin/bash
# Adds the LEV-756 check to a checkout of the product: bash prepare.sh <checkout>
# The product's src/ is read, never written. The same script runs in CI and by hand.
set -euo pipefail
scene=$(cd "$(dirname "$0")" && pwd)
cd "$1"

mkdir -p lev756-probe/dist tests/e2e/specs/lev756
cp "$scene/probe.txt" lev756-probe/main.ts
cp "$scene/probe-api.txt" lev756-probe/api.ts
cp "$scene/issue-notes.txt" tests/e2e/specs/lev756/issue-notes.spec.ts
cp "$scene/feature-off.txt" tests/e2e/specs/lev756/feature-off.spec.ts
echo '{ "extends": "../tsconfig.json", "compilerOptions": { "noEmit": true }, "include": ["main.ts", "../src/**/*.d.ts"] }' > lev756-probe/tsconfig.json
echo '{ "id": "lev756-probe", "name": "LEV-756 check", "version": "0.0.1", "minAppVersion": "1.0.0", "description": "Check only.", "isDesktopOnly": true }' > lev756-probe/dist/manifest.json

node node_modules/typescript/bin/tsc -p lev756-probe/tsconfig.json
node node_modules/typescript/bin/tsc -p tests/e2e/tsconfig.json
# Target, format and minifying as in esbuild.config.mjs, so the code runs in the form it ships in.
node_modules/.bin/esbuild lev756-probe/main.ts --bundle --external:obsidian --format=cjs --target=es2018 --minify \
  --metafile=lev756-probe/meta.json --outfile=lev756-probe/dist/main.js
git diff --exit-code -- src
