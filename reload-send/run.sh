#!/usr/bin/env bash
# The release branch as it is, with one test more.
set -euo pipefail

scene="$GITHUB_WORKSPACE/scene/reload-send"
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

cp "$scene/reload-send.spec.ts" tests/e2e/specs/bots/reload-send.spec.ts
xvfb-run -a --server-args="-screen 0 1920x1080x24" npm run test:e2e -- specs/bots/reload-send.spec.ts --reporter=list --repeat-each=5 2>&1 | tee "$out/run.log"
grep -c '^SEEN ' "$out/run.log"
