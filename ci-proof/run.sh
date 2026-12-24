#!/usr/bin/env bash
# Lives on ci/lev-749-terminal-tabs only. Part 1: which notices of Node.js are lost in the test.
# Part 2: the same without TaskChute's AI, and what a user would see.
set -euo pipefail
source ci-proof/lib.sh
NEW=4ed041c7e757ae404f2e50931d2f75b51f23929c
PUBLIC=6d71712ae96f3f12d68d8d84c509f3f41fb018db
build_product "$NEW"
if [ "$PART" = 1 ]; then
  run_cell probe "$NEW" Asia/Tokyo "$SPEC:126" --repeat-each=12
  node ci-proof/count.mjs "$LEV749_EVENTS" | tee "$PROOF/summary.txt"
else
  build_product "$PUBLIC"
  run_cell cause "$NEW" Asia/Tokyo specs/ci-cause.spec.ts
  run_cell harm-new "$NEW" Asia/Tokyo specs/ci-harm.spec.ts --repeat-each=3
  run_cell harm-public "$PUBLIC" Asia/Tokyo specs/ci-harm.spec.ts --repeat-each=3
  cat "$PROOF"/cause.jsonl "$PROOF"/harm.jsonl | tee "$PROOF/summary.txt"
fi
