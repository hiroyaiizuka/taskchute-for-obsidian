#!/usr/bin/env bash
# Lives on ci/lev-749-terminal-tabs only. Part 1: the public 3.1.14, and a newer Obsidian.
# Part 2: the test closes the settings once the terminals have stopped, against as it is.
set -euo pipefail
source ci-proof/lib.sh
NEW=4ed041c7e757ae404f2e50931d2f75b51f23929c
PUBLIC=6d71712ae96f3f12d68d8d84c509f3f41fb018db
build_product "$NEW"
if [ "$PART" = 1 ]; then
  build_product "$PUBLIC"
  cp ci-proof/terminalHarm.spec.ts "$RUNNER_TEMP/product/$PUBLIC/tests/e2e/specs/ci-terminal-harm.spec.ts"
  # With the tests of that version, whose helpers fit it.
  (cd "$RUNNER_TEMP/product/$PUBLIC" && TZ=Asia/Tokyo LEV749_SHA="$PUBLIC" TASKCHUTE_E2E_SKIP_BUILD=1 \
    xvfb-run -a npm run test:e2e -- specs/ci-terminal-harm.spec.ts --repeat-each=3 --reporter=list) 2>&1 | tee "$PROOF/harm-public.log" || true
  export TASKCHUTE_E2E_OBSIDIAN_VERSION=1.14.4
  run_cell cause-1.14.4 "$NEW" Asia/Tokyo specs/ci-cause.spec.ts
  cat "$PROOF"/harm.jsonl "$PROOF"/cause.jsonl | tee "$PROOF/summary.txt"
else
  cp "tests/e2e/$SPEC" "$RUNNER_TEMP/as-it-is.ts"
  for round in 1 2 3 4; do
    cp "$RUNNER_TEMP/as-it-is.ts" "tests/e2e/$SPEC"
    run_cell as-it-is "$NEW" Asia/Tokyo "$SPEC:126" --repeat-each=6
    cp ci-proof/terminal-tabs.after.ts "tests/e2e/$SPEC"
    run_cell after-stopped "$NEW" Asia/Tokyo "$SPEC:126" --repeat-each=6
  done
  node ci-proof/count.mjs "$LEV749_EVENTS" | tee "$PROOF/summary.txt"
fi
