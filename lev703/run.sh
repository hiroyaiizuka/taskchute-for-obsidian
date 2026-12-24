#!/usr/bin/env bash
# One version of the plugin. PIECE comes from the matrix.
set -euo pipefail

scene="$GITHUB_WORKSPACE/scene/lev703"
out="$GITHUB_WORKSPACE/out"
mkdir -p "$out"
cd "$GITHUB_WORKSPACE/subject"
test "$(git rev-parse HEAD)" = "$BASE"

case "$PIECE" in
  fixed) git apply --verbose "$scene/fix320.patch" ;;
  # The tests of the fix on the code without it.
  reverted) git apply --verbose --exclude='src/*' "$scene/fix320.patch"; git diff --quiet -- src ;;
  *) echo "unknown piece" >&2; exit 1 ;;
esac
git diff --stat

export REAL_HOME="$HOME"
HOME=$(mktemp -d)
export HOME USERPROFILE="$HOME" LANG=C.UTF-8 FORCE_COLOR=0
unset ZDOTDIR HISTFILE XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME
node -e 'const os=require("node:os"); if(os.homedir()!==process.env.HOME || os.homedir()===process.env.REAL_HOME) process.exit(1)'

npm ci --no-fund --no-audit --ignore-scripts
perl -pi -e 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -F '"--use-mock-keychain"' tests/e2e/obsidian/launch.ts

# The screen at the end of each test, also of one that passes.
perl -pi -e 's/^(\s*)(if \(testInfo\.status !== testInfo\.expectedStatus\) \{)/$1await session.page.screenshot({ path: testInfo.outputPath("last-screen.png") }).catch(() => undefined)\n$1$2/' tests/e2e/fixtures.ts
grep -F 'last-screen.png' tests/e2e/fixtures.ts

title="what is half written to a Bot is still there after a new chat on the right"
run=(npm run test:e2e -- specs/bots/talk-with-a-bot.spec.ts --reporter=list)
# The other tests of the file say nothing about the code without the fix.
if [ "$PIECE" = reverted ]; then run+=(--grep "$title"); fi

status=0
xvfb-run -a --server-args="-screen 0 1920x1080x24" "${run[@]}" 2>&1 | tee "$out/run.log" || status=$?

# Playwright shortens the names of the folders in the middle.
for shot in e2e-results/output/*on-the-right/last-screen.png; do
  if [ -f "$shot" ]; then cp "$shot" "$out/$PIECE-back-at-the-first-bot.png"; fi
done
test -s "$out/$PIECE-back-at-the-first-bot.png" || echo "::warning::No picture of the first Bot"

if [ "$PIECE" = reverted ]; then
  # Any other failure, such as one of the setup, is not the bug.
  test "$status" -ne 0
  grep -F 'await expect(input).toHaveValue("Half written to the first one")' "$out/run.log" | grep -E '^\s*>'
  echo "The bug is there without the fix."
  exit 0
fi
exit "$status"
