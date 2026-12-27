#!/usr/bin/env bash
# Throwaway: on one machine, the tests of the third part up to the row test, for the two versions in turn.
# Odd machines start with base, even ones with head. No retries. A failed round is written down and the next one runs.
set -euo pipefail
ROOT="$PWD"
CI="$ROOT/ci"
PROOF="$ROOT/proof"
mkdir -p "$PROOF"
export TASKCHUTE_E2E_SKIP_BUILD=1 TASKCHUTE_E2E_CACHE="$ROOT/obsidian-cache"

declare -A SHA=([base]="$BASE" [head]="$HEAD_SHA")
for v in base head; do
  cd "$ROOT/$v"
  test "$(git rev-parse HEAD)" = "${SHA[$v]}"
  nice -n 15 npm ci --no-fund --no-audit --ignore-scripts > /dev/null
  sed -i 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
  grep -qF '["--use-mock-keychain", "--no-sandbox",' tests/e2e/obsidian/launch.ts
  cp "$CI/align86/gripWatch.ts" tests/e2e/helpers/gripWatch.ts
  node "$CI/align86/patch.mjs"
  npm run build > /dev/null
  git diff > "$PROOF/$v.diff"
done
cmp "$PROOF/base.diff" "$PROOF/head.diff"

# Obsidian is fetched once, before the first round, so that no round differs by the download.
cd "$ROOT/base"
npx esbuild tests/e2e/obsidian/locate.ts --bundle --platform=node --format=cjs --outfile="$ROOT/base/e2e-results/locate.cjs" --log-level=error
node -e 'require(process.argv[1]).locateObsidian().then((o) => console.log("Obsidian is ready", !!o.executable))' "$ROOT/base/e2e-results/locate.cjs"

mapfile -t FILES < "$CI/align86/files.txt"
if [ $((MACHINE % 2)) = 1 ]; then ORDER=(base head base head); else ORDER=(head base head base); fi

n=0
bad=0
for v in "${ORDER[@]}"; do
  n=$((n + 1))
  # The same start for every round: a home folder of its own, and nothing left of the last one.
  pkill -9 -i obsidian || true
  pkill -9 -i xvfb || true
  sleep 3
  HOME="$(mktemp -d)"
  export HOME
  node -e 'const os=require("node:os"); if(os.homedir()!==process.env.HOME || os.homedir()===process.env.REAL_HOME || os.homedir()===os.userInfo().homedir) process.exit(1)'
  export WATCH_DIR="$PROOF/round-$n-$v"
  mkdir -p "$WATCH_DIR"
  export PLAYWRIGHT_JSON_OUTPUT_NAME="$WATCH_DIR/results.json"
  cd "$ROOT/$v"
  began=$(date +%s)
  echo "ROUND $n $v ${SHA[$v]} load $(cut -d' ' -f1-3 /proc/loadavg)"
  code=0
  xvfb-run -a npm run test:e2e -- "${FILES[@]}" --grep-invert "with a finger every row" --retries=0 --reporter=list,json > "$WATCH_DIR/e2e.log" 2>&1 || code=$?
  echo "ROUND $n $v exit $code after $(($(date +%s) - began))s" | tee "$WATCH_DIR/round.txt"
  grep -E 'align-task-rows|✘|HIDDEN|^ +[0-9]+ (passed|failed|skipped)' "$WATCH_DIR/e2e.log" | cut -c1-300 || true
  [ "$code" = 0 ] || bad=$((bad + 1))
done
# Every round has run by now. A machine with a failed round ends red.
echo "rounds that failed: $bad of $n"
[ "$bad" = 0 ]
