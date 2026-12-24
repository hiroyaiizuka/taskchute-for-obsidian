#!/usr/bin/env bash
# One piece (a version of the plugin) and one group of scenes. PIECE and GROUP come from the matrix.
set -euo pipefail

scene="$GITHUB_WORKSPACE/scene/lev540"
out="$GITHUB_WORKSPACE/out"
mkdir -p "$out"
cd "$GITHUB_WORKSPACE/subject"

git checkout --quiet --detach "$BASE"
test "$(git rev-parse HEAD)" = "$BASE"
case "$PIECE" in
  # The release branch, with nothing but the tests' own way of closing Obsidian.
  base) git apply --verbose --include='tests/e2e/obsidian/*' "$scene/fix.patch"; git diff --quiet -- src ;;
  fix) git apply --verbose "$scene/fix.patch" ;;
  # The tests of the change on the code without it: red is right here.
  reverted) git apply --verbose --exclude='src/*' "$scene/fix.patch"; git diff --quiet -- src ;;
  *) echo "unknown piece" >&2; exit 1 ;;
esac
git status --short

export REAL_HOME="$HOME"
HOME=$(mktemp -d)
export HOME USERPROFILE="$HOME" LANG=C.UTF-8
unset ZDOTDIR HISTFILE XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME
node -e 'const os=require("node:os"); if(os.homedir()!==process.env.HOME || os.homedir()===process.env.REAL_HOME) process.exit(1)'

npm ci --no-fund --no-audit --ignore-scripts
if [ "$GROUP" = unit ]; then
  # Everything is run even when one fails, so that one run tells it all.
  failed=0
  # The review reads the built main.js.
  for step in typecheck lint build review:obsidian test:unit; do
    npm run "$step" 2>&1 | tee "$out/${step/:/-}.log" || failed=1
  done
  exit "$failed"
fi
perl -pi -e 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -F '"--use-mock-keychain"' tests/e2e/obsidian/launch.ts

mkdir -p tests/e2e/specs/ai-pane
cp "$scene"/specs/ai-pane/*.ts tests/e2e/specs/ai-pane/
export LEV540_OUT="$out" PLAYWRIGHT_JSON_OUTPUT_FILE="$out/report.json"

case "$GROUP" in
  pictures) files=(specs/ai-pane/lev540.spec.ts) ;;
  # The tests that ship with the change.
  product) files=(specs/ai-pane/keep-timer-when-obsidian-closes.spec.ts specs/ai-pane/terminal-tabs.spec.ts specs/ai-pane/chat-with-ai.spec.ts) ;;
  # What starts, stops and closes as before.
  existing-1) files=(specs/goals/record-ai-sessions-as-tasks.spec.ts specs/ai-pane/list-chats-by-project.spec.ts specs/ai-pane/start-at-scheduled-time.spec.ts) ;;
  existing-2) files=(specs/bots/talk-with-a-bot.spec.ts specs/ai-pane/link-ai-and-human-task.spec.ts specs/ai-pane/control-by-uri.spec.ts specs/app/settle-on-view-rebuild.spec.ts) ;;
  # AI tasks that start at their time in a view on no screen (LEV-689).
  existing-3) files=(specs/ai-pane/leave-nothing-after-background-start.spec.ts specs/ai-pane/keep-typing-while-ai-task-starts.spec.ts) ;;
  *) echo "unknown group" >&2; exit 1 ;;
esac
for file in "${files[@]}"; do test -f "tests/e2e/$file"; done

status=0
xvfb-run -a --server-args="-screen 0 1600x1000x24" npm run test:e2e -- "${files[@]}" --reporter=list,json 2>&1 | tee "$out/run.log" || status=$?
exit "$status"
