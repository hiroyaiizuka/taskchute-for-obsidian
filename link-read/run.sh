#!/usr/bin/env bash
# How often link-ai-and-human-task.spec.ts reads the record before it is whole,
# on the release branch (base) and on a change (fix), in turn on one machine.
set -euo pipefail
scene="$GITHUB_WORKSPACE/scene/link-read"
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
for piece in base fix; do
  python3 -I "$scene/patch.py" "$piece/$spec"
  (cd "$piece" && npm ci --no-fund --no-audit --ignore-scripts && npm run build)
done
diff "base/$spec" "fix/$spec"
export TASKCHUTE_E2E_SKIP_BUILD=1
for ((block = 1; block <= BLOCKS; block++)); do
  if ((block % 2)); then pieces=(base fix); else pieces=(fix base); fi
  for piece in "${pieces[@]}"; do
    (cd "$piece" && xvfb-run -a npm run test:e2e -- specs/ai-pane/link-ai-and-human-task.spec.ts \
      -g "starting and stopping the human task" --repeat-each="$ROUNDS" --reporter=list) > "$OUT/$piece.$block.log" 2>&1 \
      || { echo "$piece $block has a failed round"; tail -60 "$OUT/$piece.$block.log"; }
  done
done
python3 -I "$scene/tally.py" "$OUT" "$BLOCKS" "$ROUNDS" | tee "$GITHUB_STEP_SUMMARY"
