#!/usr/bin/env bash
# Throwaway: one scene on one fresh machine. Green means the scene went as expected, which for no-grip is a failing test.
set -euo pipefail
ROOT="$PWD"
export CI_DIR="$ROOT/ci" PROOF="$ROOT/proof"
export SPEC=tests/e2e/specs/today/align-task-rows.spec.ts
export PICK="with a mouse every row"
mkdir -p "$PROOF"
node -e 'const os=require("node:os"); if(os.homedir()!==process.env.HOME || os.homedir()===process.env.REAL_HOME || os.homedir()===os.userInfo().homedir) process.exit(1)'

cd "$ROOT/subject"
WANT="$HEAD_SHA"
[ "$SCENE" = before ] && WANT="$BASE"
test "$(git rev-parse HEAD)" = "$WANT"
nice -n 15 npm ci --no-fund --no-audit --ignore-scripts > /dev/null
sed -i 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -qF '["--use-mock-keychain", "--no-sandbox",' tests/e2e/obsidian/launch.ts
case "$SCENE" in
  no-grip) node "$CI_DIR/grip252/hide-grip.mjs" "$SPEC" ;;
  put-back) cat "$CI_DIR/grip252/put-back.ts" >> "$SPEC"; PICK="throwaway" ;;
esac
git diff | tee "$PROOF/changed-for-this-scene.diff"
export TASKCHUTE_E2E_SKIP_BUILD=1
npm run build > /dev/null

export PLAYWRIGHT_JSON_OUTPUT_NAME="$PROOF/results.json"
code=0
xvfb-run -a bash "$CI_DIR/grip252/in-display.sh" 2>&1 | tee "$PROOF/e2e.log" || code=$?
echo "test exit $code"
echo "--- browser record"
cut -c1-260 "$PROOF/browser.txt" | awk '/ window /{if (w++ > 4) next} {print}'
node "$CI_DIR/grip252/judge.mjs" "$SCENE" "$code" "$PROOF" | tee "$PROOF/verdict.txt"
