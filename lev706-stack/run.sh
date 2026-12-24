#!/usr/bin/env bash
# The scenes of LEV-706, then the tests that ship, as they are on the stack.
set -euo pipefail

scene="$GITHUB_WORKSPACE/scene/lev706"
out="$GITHUB_WORKSPACE/out"
mkdir -p "$out"
cd "$GITHUB_WORKSPACE/subject"
test "$(git rev-parse HEAD)" = "$BASE"

git status --short

export REAL_HOME="$HOME"
HOME=$(mktemp -d)
export HOME USERPROFILE="$HOME" LANG=C.UTF-8
unset ZDOTDIR HISTFILE XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME
node -e 'const os=require("node:os"); if(os.homedir()!==process.env.HOME || os.homedir()===process.env.REAL_HOME) process.exit(1)'

npm ci --no-fund --no-audit --ignore-scripts
perl -pi -e 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -F '"--use-mock-keychain"' tests/e2e/obsidian/launch.ts

cp "$scene"/specs/ai-pane/lev706.spec.ts tests/e2e/specs/ai-pane/
export LEV706_OUT="$out"

e2e() {
  local name="$1" status=0
  shift
  PLAYWRIGHT_JSON_OUTPUT_FILE="$out/$name.json" xvfb-run -a --server-args="-screen 0 1600x1000x24" \
    npm run test:e2e -- "$@" --reporter=list,json 2>&1 | tee "$out/$name.log" || status=$?
  return "$status"
}

failed=0
e2e scenes specs/ai-pane/lev706.spec.ts || failed=1
e2e shipped specs/ai-pane/start-with-earlier-chat-open.spec.ts specs/ai-pane/start-ai-task-while-list-reloads.spec.ts || failed=1
exit "$failed"
