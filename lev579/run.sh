#!/usr/bin/env bash
# One version of the plugin (PIECE) and one shell (TERMINAL_SHELL) in a real Obsidian. Both come from the matrix.
set -euo pipefail

scene="$GITHUB_WORKSPACE/scene/lev579"
out="$GITHUB_WORKSPACE/out"
mkdir -p "$out"
cd "$GITHUB_WORKSPACE/subject"
test "$(git rev-parse HEAD)" = "$BASE"

case "$PIECE" in
  fixed) git apply --verbose "$scene/fix320.patch" ;;
  base) git diff --quiet ;;
  *) echo "unknown piece" >&2; exit 1 ;;
esac
git diff --stat
case "$TERMINAL_SHELL" in
  bash | zsh | fish) shell="$(command -v "$TERMINAL_SHELL")" ;;
  *) echo "unknown shell" >&2; exit 1 ;;
esac
# The bash of macOS, not one of Homebrew.
if [ "$(uname)" = Darwin ]; then shell="/bin/$TERMINAL_SHELL"; fi
"$shell" --version | head -1 | tee "$out/shell.log"

export REAL_HOME="$HOME"
HOME=$(mktemp -d)
export HOME USERPROFILE="$HOME" LANG=C.UTF-8 FORCE_COLOR=0
unset ZDOTDIR HISTFILE XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME
node -e 'const os=require("node:os"); if(os.homedir()!==process.env.HOME || os.homedir()===process.env.REAL_HOME) process.exit(1)'

npm ci --no-fund --no-audit --ignore-scripts
perl -pi -e 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -F '"--use-mock-keychain"' tests/e2e/obsidian/launch.ts
cp "$scene/lev579.spec.ts" tests/e2e/specs/ai-pane/lev579.spec.ts

export LEV579_OUT="$out" SHELL="$shell"
files=(specs/ai-pane/lev579.spec.ts)
# The tests of terminals that are there already. They wait for a "$" and type $((3+1)), which fish has not.
if [ "$PIECE" = fixed ] && [ "$TERMINAL_SHELL" != fish ]; then files+=(specs/ai-pane/terminal-tabs.spec.ts); fi
if [ "$PIECE" = fixed ] && [ "$TERMINAL_SHELL" = bash ]; then files+=(specs/upgrade/hand-over-terminals-on-update.spec.ts); fi
run=(npm run test:e2e -- "${files[@]}" --reporter=list)
status=0
if [ "$(uname)" = Linux ]; then
  xvfb-run -a --server-args="-screen 0 1920x1080x24" "${run[@]}" 2>&1 | tee "$out/run.log" || status=$?
else
  "${run[@]}" 2>&1 | tee "$out/run.log" || status=$?
fi
cat "$out/seen.jsonl"
exit "$status"
