#!/usr/bin/env bash
# One piece (a version of the plugin) and one group of scenes. PIECE and GROUP come from the matrix.
set -euo pipefail

scene="$GITHUB_WORKSPACE/scene/lev689"
out="$GITHUB_WORKSPACE/out"
mkdir -p "$out"
cd "$GITHUB_WORKSPACE/subject"

case "$PIECE" in
  v3111) sha="$V3111"; patch="" ;;
  v3112) sha="$V3112"; patch="" ;;
  beta14) sha="$BETA14"; patch="" ;;
  base) sha="$BASE"; patch="" ;;
  hidden | beside) sha="$BASE"; patch="$scene/$PIECE.patch" ;;
  # The tests of the fix on the code without it.
  reverted) sha="$BASE"; patch="$scene/hidden.patch" ;;
  main | main-reverted) sha="$V3112"; patch="$scene/main.patch" ;;
  # As main, but the old plugin has no AI any more once it is off: is that enough?
  main-guard) sha="$V3112"; patch="$scene/main-guard.patch" ;;
  fix320 | fix320-reverted) sha="$V320"; patch="$scene/fix320.patch" ;;
  *) echo "unknown piece" >&2; exit 1 ;;
esac
git checkout --quiet --detach "$sha"
test "$(git rev-parse HEAD)" = "$sha"
only=()
if [[ "$PIECE" = *reverted ]]; then only=(--exclude='src/*'); fi
if [ -n "$patch" ]; then git apply --verbose ${only[@]+"${only[@]}"} "$patch"; fi
if [[ "$PIECE" = *reverted ]]; then git diff --quiet -- src; fi
git diff --stat

export REAL_HOME="$HOME"
HOME=$(mktemp -d)
export HOME USERPROFILE="$HOME" LANG=C.UTF-8
unset ZDOTDIR HISTFILE XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME
node -e 'const os=require("node:os"); if(os.homedir()!==process.env.HOME || os.homedir()===process.env.REAL_HOME) process.exit(1)'

npm ci --no-fund --no-audit --ignore-scripts
if [ "$GROUP" = unit ]; then
  # Everything is run even when one fails, so that one run tells it all.
  failed=0
  for step in typecheck lint test:unit; do
    npm run "$step" 2>&1 | tee "$out/${step/:/-}.log" || failed=1
  done
  exit "$failed"
fi
perl -pi -e 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -F '"--use-mock-keychain"' tests/e2e/obsidian/launch.ts

mkdir -p tests/e2e/specs/ai-pane
cp "$scene"/specs/ai-pane/*.ts tests/e2e/specs/ai-pane/
export LEV689_OUT="$out" PLAYWRIGHT_JSON_OUTPUT_FILE="$out/report.json"

files=(specs/ai-pane/lev689.spec.ts)
grep=()
case "$GROUP" in
  typing) grep=(--grep 'scene (owner|ime)( |$)') ;;
  tabs) grep=(--grep 'scene (wide|tabs)( |$)') ;;
  busy) grep=(--grep 'scene busy( |$)') ;;
  list) grep=(--grep 'scene (taskchute-tab|taskchute-split|chat-typing)( |$)') ;;
  callers) grep=(--grep 'scene (callers|phone)( |$)') ;;
  pictures) grep=(--grep 'pictures( |$)') ;;
  repeat) grep=(--grep 'scene repeat-') ;;
  wide) grep=(--grep 'scene wide( |$)') ;;
  away) grep=(--grep 'scene away( |$)') ;;
  reload) grep=(--grep 'scene reload-') ;;
  # The tests that ship with the fix.
  product) files=(specs/ai-pane/keep-typing-while-ai-task-starts.spec.ts specs/ai-pane/leave-nothing-after-background-start.spec.ts specs/ai-pane/start-at-scheduled-time.spec.ts) ;;
  # What the starts and stops write down, as before.
  existing-1)
    files=(specs/ai-pane/control-by-uri.spec.ts specs/app/settle-on-view-rebuild.spec.ts)
    for file in specs/today/run-task-from-another-screen.spec.ts specs/ai-pane/keep-terminal-across-plugin-reloads.spec.ts specs/ai-pane/resume-past-session.spec.ts specs/ai-pane/open-terminal.spec.ts specs/ai-codex-terminal.spec.ts; do
      if [ -f "tests/e2e/$file" ]; then files+=("$file"); fi
    done ;;
  existing-2) files=(specs/goals/record-ai-sessions-as-tasks.spec.ts) ;;
  *) echo "unknown group" >&2; exit 1 ;;
esac

run=(npm run test:e2e -- "${files[@]}" ${grep[@]+"${grep[@]}"} --reporter=list,json)
status=0
if [ "$(uname)" = Linux ]; then
  xvfb-run -a --server-args="-screen 0 1600x1000x24" "${run[@]}" 2>&1 | tee "$out/run.log" || status=$?
else
  "${run[@]}" 2>&1 | tee "$out/run.log" || status=$?
fi

if [ "$GROUP" = pictures ] && [ -s "$out/frames/list.txt" ]; then
  ffmpeg -loglevel error -y -f concat -safe 0 -i "$out/frames/list.txt" \
    -vf "fps=25,split[a][b];[a]palettegen[p];[b][p]paletteuse" "$out/$PIECE.gif"
fi
exit "$status"
