#!/usr/bin/env bash
# How long after its timers are gone the record of a stopped pair is whole, ROUNDS times.
set -euo pipefail
cd "$GITHUB_WORKSPACE/subject"
test "$(git rev-parse HEAD)" = "$SUBJECT"
export REAL_HOME="$HOME"
HOME=$(mktemp -d)
export HOME USERPROFILE="$HOME" SHELL=/bin/bash LANG=C.UTF-8
unset ZDOTDIR HISTFILE XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME
node -e 'const os=require("node:os"); if(os.homedir()!==process.env.HOME || os.homedir()===process.env.REAL_HOME) process.exit(1)'
python3 -I "$GITHUB_WORKSPACE/scene/lev540-record/patch.py" tests/e2e/specs/ai-pane/link-ai-and-human-task.spec.ts
git diff --stat
npm ci --no-fund --no-audit --ignore-scripts
xvfb-run -a npm run test:e2e -- specs/ai-pane/link-ai-and-human-task.spec.ts -g "starting and stopping the human task" \
  --repeat-each="$ROUNDS" --reporter=list | tee ../e2e.log
python3 -I "$GITHUB_WORKSPACE/scene/lev540-record/tally.py" ../e2e.log "$ROUNDS" | tee "$GITHUB_STEP_SUMMARY"
