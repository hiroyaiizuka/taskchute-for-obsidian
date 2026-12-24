#!/usr/bin/env bash
# One piece (a version of the plugin) and one group of scenes. PIECE and GROUP come from the matrix.
set -euo pipefail

scene="$GITHUB_WORKSPACE/scene/lev715"
out="$GITHUB_WORKSPACE/out"
mkdir -p "$out"
cd "$GITHUB_WORKSPACE/subject"

git checkout --quiet --detach "$BASE"
test "$(git rev-parse HEAD)" = "$BASE"

export REAL_HOME="$HOME"
HOME=$(mktemp -d)
export HOME USERPROFILE="$HOME" LANG=C.UTF-8
unset ZDOTDIR HISTFILE XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME
node -e 'const os=require("node:os"); if(os.homedir()!==process.env.HOME || os.homedir()===process.env.REAL_HOME) process.exit(1)'

npm ci --no-fund --no-audit --ignore-scripts
case "$PIECE" in
  base) ;;
  # The published version, in the same scenes.
  released)
    git worktree add --quiet --detach ../released "$RELEASED"
    (cd ../released && npm ci --no-fund --no-audit --ignore-scripts && npm run build)
    export TASKCHUTE_E2E_PLUGIN_DIR="$GITHUB_WORKSPACE/released"
    test -f "$TASKCHUTE_E2E_PLUGIN_DIR/main.js"
    ;;
  *) echo "unknown piece" >&2; exit 1 ;;
esac
perl -pi -e 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -F '"--use-mock-keychain"' tests/e2e/obsidian/launch.ts

cp "$scene"/specs/settings/*.ts tests/e2e/specs/settings/
npx tsc -p tests/e2e/tsconfig.json
export LEV715_OUT="$out" PLAYWRIGHT_JSON_OUTPUT_FILE="$out/report.json"

case "$GROUP" in
  read) files=(specs/settings/lev715-read.spec.ts) ;;
  start-root) export LAYOUT=root; files=(specs/settings/lev715-start.spec.ts) ;;
  start-folder) export LAYOUT=folder; files=(specs/settings/lev715-start.spec.ts) ;;
  write) files=(specs/settings/lev715-write.spec.ts) ;;
  *) echo "unknown group" >&2; exit 1 ;;
esac
for file in "${files[@]}"; do test -f "tests/e2e/$file"; done

status=0
xvfb-run -a --server-args="-screen 0 1600x1000x24" npm run test:e2e -- "${files[@]}" --reporter=list,json 2>&1 | tee "$out/run.log" || status=$?
node "$scene/summary.mjs" "$out" | tee -a "$GITHUB_STEP_SUMMARY"
exit "$status"
