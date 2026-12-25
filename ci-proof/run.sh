#!/usr/bin/env bash
# Round 3: the spec against the code before the change, 20 times after it, and on the installers in between.
set -euo pipefail
BASE=4ed041c7e757ae404f2e50931d2f75b51f23929c
SPEC=specs/settings/show-old-installer.spec.ts
status=0

run() { # name, then the arguments of Playwright
  local name=$1
  shift
  mkdir -p "proof/$name"
  local result=0
  PLAYWRIGHT_JSON_OUTPUT_NAME="$PWD/proof/$name/results.json" \
    xvfb-run -a npm run test:e2e -- "$SPEC" "$@" --reporter=list,json 2>&1 | tee "proof/$name/log.txt" || result=1
  node -p 'const s=JSON.parse(require("node:fs").readFileSync(process.argv[2],"utf8")).stats;`${process.argv[1]}\tpassed ${s.expected}\tfailed ${s.unexpected+s.flaky}\tskipped ${s.skipped}`' \
    "$name" "$PWD/proof/$name/results.json" | tee -a proof/summary.tsv
  return "$result"
}

git worktree add -q --detach ../before "$BASE"
ln -s "$PWD/node_modules" ../before/node_modules
(cd ../before && npm run build)

export TASKCHUTE_E2E_OBSIDIAN_VERSION=1.13.7
if TASKCHUTE_E2E_PLUGIN_DIR="$(realpath ../before)" run before; then
  echo "The tests pass without the change" >&2
  status=1
fi
run after-20 --repeat-each=20 || status=1
for version in 1.14.4 1.15.1; do
  TASKCHUTE_E2E_OBSIDIAN_VERSION=$version run "obsidian-$version" || status=1
done
for binary in "$HOME"/.cache/taskchute-e2e/obsidian-*/squashfs-root/obsidian; do
  echo "$(basename "$(dirname "$(dirname "$binary")")") $(grep -aoE 'Electron/[0-9]+\.[0-9]+\.[0-9]+' "$binary" | sort -u | tr '\n' ' ')" | tee -a proof/electron.txt
done
cat proof/summary.tsv
exit "$status"
