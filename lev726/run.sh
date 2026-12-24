#!/usr/bin/env bash
# The scenes, then the test that ships with the change. PIECE and BASE come from the workflow.
set -euo pipefail

scene="$GITHUB_WORKSPACE/scene/lev726"
out="$GITHUB_WORKSPACE/out"
mkdir -p "$out"
cd "$GITHUB_WORKSPACE/subject"
test "$(git rev-parse HEAD)" = "$BASE"

case "$PIECE" in
  # The new test only: the plugin is the one before the change.
  base) git apply --verbose --include='tests/e2e/*' "$scene/fix.patch"; git diff --quiet -- src ;;
  fix) git apply --verbose "$scene/fix.patch" ;;
  *) echo "unknown piece" >&2; exit 1 ;;
esac
git status --short

export REAL_HOME="$HOME"
HOME=$(mktemp -d)
export HOME USERPROFILE="$HOME" LANG=C.UTF-8
unset ZDOTDIR HISTFILE XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME
node -e 'const os=require("node:os"); if(os.homedir()!==process.env.HOME || os.homedir()===process.env.REAL_HOME) process.exit(1)'

npm ci --no-fund --no-audit --ignore-scripts
perl -pi -e 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -F '"--use-mock-keychain"' tests/e2e/obsidian/launch.ts

cp "$scene"/specs/ai-pane/lev726.spec.ts tests/e2e/specs/ai-pane/
export LEV726_OUT="$out"

e2e() {
  local name="$1" status=0
  shift
  PLAYWRIGHT_JSON_OUTPUT_FILE="$out/$name.json" xvfb-run -a --server-args="-screen 0 1600x1000x24" \
    npm run test:e2e -- "$@" --reporter=list,json 2>&1 | tee "$out/$name.log" || status=$?
  return "$status"
}

failed=0
e2e scenes specs/ai-pane/lev726.spec.ts || failed=1
if [ "$PIECE" = fix ]; then
  e2e product specs/ai-pane/start-with-earlier-chat-open.spec.ts || failed=1
elif e2e product specs/ai-pane/start-with-earlier-chat-open.spec.ts; then
  echo "The test that ships passed without the change." >&2
  failed=1
elif ! grep -F 'was not started' "$out/product.log"; then
  echo "The test that ships failed for another reason." >&2
  failed=1
fi
exit "$failed"
