#!/usr/bin/env bash
# PIECE says which tests run, on the commit the workflow checked out.
set -euo pipefail
scene="$GITHUB_WORKSPACE/scene/stack-checks"
export STACK_OUT="$GITHUB_WORKSPACE/out"
mkdir -p "$STACK_OUT"
cd "$GITHUB_WORKSPACE/subject"
test "$(git rev-parse HEAD)" = "$SUBJECT"

export REAL_HOME="$HOME"
HOME=$(mktemp -d)
export HOME USERPROFILE="$HOME" LANG=C.UTF-8
unset ZDOTDIR HISTFILE XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME
node -e 'const os=require("node:os"); if(os.homedir()!==process.env.HOME || os.homedir()===process.env.REAL_HOME) process.exit(1)'
npm ci --no-fund --no-audit --ignore-scripts
perl -pi -e 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -F '"--use-mock-keychain"' tests/e2e/obsidian/launch.ts

case "$PIECE" in
  board) args=(specs/today/align-task-rows.spec.ts --repeat-each=2) ;;
  board-fixed)
    git apply --verbose "$scene/board.patch"
    git diff --stat
    args=(specs/today/align-task-rows.spec.ts --repeat-each=2) ;;
  reload)
    cp "$scene/reload-while-ending.spec.ts" tests/e2e/specs/ai-pane/
    args=(specs/ai-pane/reload-while-ending.spec.ts --repeat-each=4) ;;
  *) echo "unknown piece" >&2; exit 1 ;;
esac
xvfb-run -a --server-args="-screen 0 1600x1000x24" npm run test:e2e -- "${args[@]}" --reporter=list 2>&1 | tee "$STACK_OUT/e2e.log"
