#!/usr/bin/env bash
# One part (PART) of the check of the pull request head; the workflow runs the parts side by side.
set -euo pipefail
BASE=4ed041c7e757ae404f2e50931d2f75b51f23929c
SPEC=specs/settings/show-old-installer.spec.ts
export LEV762_SCREENSHOT_DIR="$PWD/proof/shots"
export PLAYWRIGHT_JSON_OUTPUT_NAME="$PWD/proof/results.json"

run() {
  local result=0
  xvfb-run -a npm run test:e2e -- "$@" --reporter=list,json 2>&1 | tee proof/log.txt || result=1
  node -p 'const s=JSON.parse(require("node:fs").readFileSync(process.argv[2],"utf8")).stats;`${process.argv[1]}\tpassed ${s.expected}\tfailed ${s.unexpected}\tflaky ${s.flaky}\tskipped ${s.skipped}`' \
    "$PART" "$PLAYWRIGHT_JSON_OUTPUT_NAME" | tee proof/summary.tsv
  return "$result"
}

if [ "$PART" = before ]; then
  # The product before the change, under the tests of now.
  git worktree add -q --detach ../before "$BASE"
  ln -s "$PWD/node_modules" ../before/node_modules
  (cd ../before && npm run build)
  TASKCHUTE_E2E_PLUGIN_DIR="$(realpath ../before)"
  export TASKCHUTE_E2E_PLUGIN_DIR
  if run "$SPEC"; then
    echo "The tests pass without the change" >&2
    exit 1
  fi
  grep -q $'passed 2\tfailed 2\t' proof/summary.tsv
  exit 0
fi

npm run build
case "$PART" in
  after-20) run "$SPEC" --repeat-each=20 ;;
  obsidian-*) TASKCHUTE_E2E_OBSIDIAN_VERSION="${PART#obsidian-}" run "$SPEC" ;;
  whole-suite-*) run --shard="${PART#whole-suite-}/2" ;;
  *) echo "Unknown part: $PART" >&2; exit 1 ;;
esac
