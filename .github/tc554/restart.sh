#!/usr/bin/env bash
# The plugin turned off and on while an AI task starts: the product's own test, repeated, with a note of how far each run got.
set -euo pipefail
[[ "$PART" =~ ^[1-9]$ ]]
here="$PWD/.github/tc554"
cd "$1"
export TASKCHUTE_E2E_SKIP_BUILD=1 TZ=UTC TC_RESTART_OUT="$HOME/restart.jsonl"
: > "$TC_RESTART_OUT"
node "$here/restart.cjs" prepare
code=0
PLAYWRIGHT_JSON_OUTPUT_NAME="$HOME/restart.json" xvfb-run -a -s "-screen 0 1600x1000x24" \
  npm run test:e2e -- specs/ai-pane/restart-traced.spec.ts -g "the plugin turned off and on" \
    --repeat-each=20 --workers=1 --retries=0 --max-failures=0 --reporter=json > "$HOME/restart.log" 2>&1 || code=$?
echo "playwright exit=$code"
node "$here/restart.cjs"
