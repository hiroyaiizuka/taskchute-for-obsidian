#!/usr/bin/env bash
# "Send now" on the release branch (base) and on the change (fix), in turn.
# First as it is, ROUNDS times each; then 3 times each with an AI whose answer
# and next words always come in one piece, as they now and then do by chance.
set -euo pipefail

scene="$GITHUB_WORKSPACE/scene/lev540-send-now"
export OUT="$GITHUB_WORKSPACE/out"
mkdir -p "$OUT"
cd "$GITHUB_WORKSPACE"
case "$ROUNDS" in ''|*[!0-9]*) echo "ROUNDS is not a number" >&2; exit 1 ;; esac

for piece in base fix; do test "$(git -C "$piece" rev-parse HEAD)" = "$BASE"; done
git -C fix apply --verbose "$scene/fix.patch"
git -C base diff --quiet
# The test, the fake AI and what the message goes through are the same in both.
for same in tests/e2e/helpers/fakeAgent.ts src/features/ai-task/chat src/features/ai-task/acp; do
  diff -r "base/$same" "fix/$same"
done

export REAL_HOME="$HOME"
HOME=$(mktemp -d)
export HOME USERPROFILE="$HOME" LANG=C.UTF-8
unset ZDOTDIR HISTFILE XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME
node -e 'const os=require("node:os"); if(os.homedir()!==process.env.HOME || os.homedir()===process.env.REAL_HOME) process.exit(1)'

for piece in base fix; do
  (cd "$piece" && npm ci --no-fund --no-audit --ignore-scripts && npm run build)
done
export TASKCHUTE_E2E_SKIP_BUILD=1

xvfb-run -a --server-args="-screen 0 1600x1000x24" bash "$scene/rounds.sh" "as it is" "$ROUNDS"
for piece in base fix; do node "$scene/in-one-piece.mjs" "$piece/tests/e2e/helpers/fakeAgent.ts"; done
xvfb-run -a --server-args="-screen 0 1600x1000x24" bash "$scene/rounds.sh" "in one piece" 3
node "$scene/tally.mjs" "$OUT" "$ROUNDS" 3 | tee "$OUT/summary.md" "$GITHUB_STEP_SUMMARY"
