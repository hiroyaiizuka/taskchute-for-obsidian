#!/usr/bin/env bash
# Lives on ci/lev-749-terminal-tabs only. The base commit and the date, in turn.
set -euo pipefail
source ci-proof/lib.sh
OLD=7ffd273d1d23dfecf156c4e585f7de1ef7c8a7e2
NEW=4ed041c7e757ae404f2e50931d2f75b51f23929c
build_product "$OLD"
build_product "$NEW"
cells=(old-same new-other old-other new-same)
if [ "$PART" = 2 ]; then cells=(new-same old-other new-other old-same); fi
for round in 1 2 3 4; do
  for cell in "${cells[@]}"; do
    zone=$(other_date_zone)
    case "$cell" in *-same) zone=UTC ;; esac
    case "$cell" in old-*) commit=$OLD ;; *) commit=$NEW ;; esac
    run_cell "$cell" "$commit" "$zone" "$SPEC:126" --repeat-each=3
  done
done
node ci-proof/count.mjs "$LEV749_EVENTS" | tee "$PROOF/summary.txt"
