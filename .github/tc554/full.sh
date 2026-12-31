#!/usr/bin/env bash
# Run from the isolated runner, against this revision's own E2E harness.
set -euo pipefail
[[ "$PART" =~ ^[1-4]$ ]]
here="$PWD/.github/tc554"
cd "$1"
export TASKCHUTE_E2E_SKIP_BUILD=1 TZ=Asia/Tokyo
for index in all 1 2 3 4; do
  shard=()
  if [[ "$index" != all ]]; then shard=("--shard=$index/4"); fi
  PLAYWRIGHT_JSON_OUTPUT_NAME="$HOME/$index.json" npm run test:e2e -- \
    --list --reporter=json "${shard[@]}" > "$HOME/$index.list"
done
node "$here/full.cjs" --list
code=0
PLAYWRIGHT_JSON_OUTPUT_NAME="$HOME/actual.json" xvfb-run -a -s "-screen 0 1600x1000x24" \
  npm run test:e2e -- --shard="$PART/4" --workers=1 --retries=0 --max-failures=0 \
    --reporter=list,json > "$HOME/native.log" 2>&1 || code=$?
node "$here/full.cjs" "$code"
