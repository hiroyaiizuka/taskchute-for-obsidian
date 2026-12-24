#!/usr/bin/env bash
# Both versions of the plugin by turns.
set -euo pipefail

scene="$GITHUB_WORKSPACE/scene/lev703"
out="$GITHUB_WORKSPACE/out"
mkdir -p "$out"
cd "$GITHUB_WORKSPACE/subject"
test "$(git rev-parse HEAD)" = "$BASE"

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

title="after Obsidian reloads, only a chat that still owed an answer says it was cut off"
round() {
  xvfb-run -a --server-args="-screen 0 1920x1080x24" npm run test:e2e -- specs/bots/talk-with-a-bot.spec.ts --reporter=list --grep "$title" --repeat-each=10 2>&1 | tee "$out/$1.log" || true
  grep -Eq '^ +[0-9]+ (passed|failed)' "$out/$1.log"
  mkdir -p "$out/$1"
  cp -R e2e-results/output/. "$out/$1/" || true
}
for n in 1 2 3; do
  git diff --quiet -- src
  round "without-$n"
  git apply --include='src/*' "$scene/fix320.patch"
  round "with-$n"
  git apply -R --include='src/*' "$scene/fix320.patch"
done
grep -E '^ +[0-9]+ (passed|failed)' "$out"/*.log
