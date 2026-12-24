#!/usr/bin/env bash
# One version of the plugin, as it was released or pushed. PIECE, SHA and KIND come from the matrix.
set -euo pipefail

scene="$GITHUB_WORKSPACE/scene/lev706-play"
out="$GITHUB_WORKSPACE/out"
mkdir -p "$out"
cd "$GITHUB_WORKSPACE/subject"
test "$(git rev-parse HEAD)" = "$SHA"

export REAL_HOME="$HOME"
HOME=$(mktemp -d)
export HOME USERPROFILE="$HOME" LANG=C.UTF-8
unset ZDOTDIR HISTFILE XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME
node -e 'const os=require("node:os"); if(os.homedir()!==process.env.HOME || os.homedir()===process.env.REAL_HOME) process.exit(1)'

npm ci --no-fund --no-audit --ignore-scripts
perl -pi -e 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -F '"--use-mock-keychain"' tests/e2e/obsidian/launch.ts

case "$KIND" in
  chat | terminal) spec="lev706-play-$KIND.spec.ts" ;;
  *) echo "unknown kind" >&2; exit 1 ;;
esac
mkdir -p tests/e2e/specs/ai-pane
cp "$scene/specs/ai-pane/lev706Play.ts" "$scene/specs/ai-pane/$spec" tests/e2e/specs/ai-pane/
# Nothing of the plugin itself is changed.
git diff --quiet -- src

export LEV706_OUT="$out" PLAYWRIGHT_JSON_OUTPUT_FILE="$out/report.json"
status=0
xvfb-run -a --server-args="-screen 0 1600x1000x24" npm run test:e2e -- "specs/ai-pane/$spec" --reporter=list,json 2>&1 | tee "$out/run.log" || status=$?
exit "$status"
