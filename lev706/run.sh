#!/usr/bin/env bash
# The scenes, then the tests that ship with the change. PIECE and BASE come from the workflow.
set -euo pipefail

scene="$GITHUB_WORKSPACE/scene/lev706"
out="$GITHUB_WORKSPACE/out"
mkdir -p "$out"
cd "$GITHUB_WORKSPACE/subject"
test "$(git rev-parse HEAD)" = "$BASE"

case "$PIECE" in
  # The tests only: the plugin is the one before the change.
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
shipped=specs/ai-pane/start-with-earlier-chat-open.spec.ts
if [ "$PIECE" = fix ]; then
  e2e shipped "$shipped" || failed=1
else
  e2e shipped "$shipped" || true
  # Both have to fail, each for what the change is about.
  node -e '
    const { stats } = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"))
    if (stats.expected !== 0 || stats.unexpected !== 2) { console.error("without the change:", stats); process.exit(1) }
  ' "$out/shipped.json" || failed=1
  for why in 'messages to the AI on the second day' 'Its AI from an earlier day is still working'; do
    grep -F "$why" "$out/shipped.log" >/dev/null || { echo "No test that ships failed for: $why" >&2; failed=1; }
  done
fi
exit "$failed"
