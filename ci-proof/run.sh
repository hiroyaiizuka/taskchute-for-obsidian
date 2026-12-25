#!/usr/bin/env bash
# Final round, on the head of the pull request: before, 20 times after, the fixed installers, then the whole suite.
set -euo pipefail
BASE=4ed041c7e757ae404f2e50931d2f75b51f23929c
SPEC=specs/settings/show-old-installer.spec.ts
status=0
grep -F 'FIRST_FIXED_ELECTRON = "43.7.7"' src/settings/sections/pro/installerNotice.ts

run() { # name, then the arguments of Playwright
  local name=$1
  shift
  mkdir -p "proof/$name"
  local result=0
  PLAYWRIGHT_JSON_OUTPUT_NAME="$PWD/proof/$name/results.json" \
    xvfb-run -a npm run test:e2e -- "$@" --reporter=list,json 2>&1 | tee "proof/$name/log.txt" || result=1
  node -p 'const s=JSON.parse(require("node:fs").readFileSync(process.argv[2],"utf8")).stats;`${process.argv[1]}\tpassed ${s.expected}\tfailed ${s.unexpected}\tflaky ${s.flaky}\tskipped ${s.skipped}`' \
    "$name" "$PWD/proof/$name/results.json" | tee -a proof/summary.tsv
  return "$result"
}

git worktree add -q --detach ../before "$BASE"
ln -s "$PWD/node_modules" ../before/node_modules
(cd ../before && npm run build)

export TASKCHUTE_E2E_OBSIDIAN_VERSION=1.13.7
if TASKCHUTE_E2E_PLUGIN_DIR="$(realpath ../before)" run before "$SPEC"; then
  echo "The tests pass without the change" >&2
  status=1
fi
run after-20 "$SPEC" --repeat-each=20 || status=1
for version in 1.14.4 1.15.1 1.16.2; do
  TASKCHUTE_E2E_OBSIDIAN_VERSION=$version run "obsidian-$version" "$SPEC" || status=1
done
unset TASKCHUTE_E2E_OBSIDIAN_VERSION
run whole-suite || status=1
cat proof/summary.tsv
exit "$status"
