#!/usr/bin/env bash
# link-ai-and-human-task.spec.ts as #503 has it (base), on the plugin of #517 (fix).
set -euo pipefail
export OUT="$GITHUB_WORKSPACE/out"
mkdir -p "$OUT"
cd "$GITHUB_WORKSPACE"
test "$(git -C base rev-parse HEAD)" = "$BASE"
test "$(git -C fix rev-parse HEAD)" = "$FIX"
export REAL_HOME="$HOME"
HOME=$(mktemp -d)
export HOME USERPROFILE="$HOME" SHELL=/bin/bash LANG=C.UTF-8
unset ZDOTDIR HISTFILE XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME
node -e 'const os=require("node:os"); if(os.homedir()!==process.env.HOME || os.homedir()===process.env.REAL_HOME) process.exit(1)'
spec=tests/e2e/specs/ai-pane/link-ai-and-human-task.spec.ts
cp "base/$spec" "fix/$spec"
cd fix
git diff --stat | tee "$OUT/patched.txt"
test "$(git diff --name-only)" = "$spec"
npm ci --no-fund --no-audit --ignore-scripts
xvfb-run -a npm run test:e2e -- specs/ai-pane/link-ai-and-human-task.spec.ts --repeat-each="$ROUNDS" --reporter=list 2>&1 | tee "$OUT/fix.log"
