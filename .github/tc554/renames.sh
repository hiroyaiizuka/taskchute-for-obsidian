#!/usr/bin/env bash
# A note renamed once and twice, right after the start and later, repeated.
set -euo pipefail
[[ "$PART" =~ ^[1-9]$ ]]
here="$PWD/.github/tc554"
specs="$PWD/tests/e2e/specs/tc554-renames"
cd "$1"
cp -R "$specs" tests/e2e/specs/tc554-renames
export TASKCHUTE_E2E_SKIP_BUILD=1 TZ=UTC TC_RENAMES_OUT="$HOME/renames.jsonl"
: > "$TC_RENAMES_OUT"
code=0
PLAYWRIGHT_JSON_OUTPUT_NAME="$HOME/renames.json" xvfb-run -a -s "-screen 0 1600x1000x24" \
  npm run test:e2e -- specs/tc554-renames/renames.spec.ts \
    --repeat-each=6 --workers=1 --retries=0 --max-failures=0 --reporter=json > "$HOME/renames.log" 2>&1 || code=$?
echo "playwright exit=$code"
node "$here/renames.cjs"
