#!/usr/bin/env bash
# The one test that closed the comments popover, and a watcher of the same steps, repeated.
set -euo pipefail
[[ "$PART" =~ ^[1-9]$ ]]
here="$PWD/.github/tc554"
specs="$PWD/tests/e2e/specs/tc554-popover"
cd "$1"
cp -R "$specs" tests/e2e/specs/tc554-popover
export TASKCHUTE_E2E_SKIP_BUILD=1 TZ=Asia/Tokyo TC_POPOVER_OUT="$HOME/popover.jsonl"
: > "$TC_POPOVER_OUT"
code=0
PLAYWRIGHT_JSON_OUTPUT_NAME="$HOME/popover.json" xvfb-run -a -s "-screen 0 1600x1000x24" \
  npm run test:e2e -- specs/projects/record-comments-in-project-note.spec.ts:62 specs/tc554-popover/popover.spec.ts \
    --repeat-each=20 --workers=1 --retries=0 --max-failures=0 --reporter=json > "$HOME/popover.log" 2>&1 || code=$?
echo "playwright exit=$code"
node "$here/popover.cjs"
