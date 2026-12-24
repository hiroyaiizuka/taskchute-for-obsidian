# Lives on ci/lev-749-terminal-tabs only.
SPEC=specs/ai-pane/terminal-tabs.spec.ts
export LEV749_EVENTS="$PROOF/events.jsonl"

# Builds the product of a commit in a folder of its own. The tests stay those of this branch.
build_product() { # commit
  local dir="$RUNNER_TEMP/product/$1"
  git worktree add --detach "$dir" "$1"
  ln -s "$PWD/node_modules" "$dir/node_modules"
  (cd "$dir" && npm run build) > "$PROOF/build-${1:0:8}.log" 2>&1
}

# A zone whose date is not the UTC date now. Waits when the day is about to turn.
other_date_zone() {
  while :; do
    local minutes=$((10#$(date -u +%H) * 60 + 10#$(date -u +%M)))
    # Kiritimati is UTC+14: another date from 10:00 UTC. Etc/GMT+12 is UTC-12: until 12:00 UTC.
    if [ "$minutes" -ge 1430 ] || [ "$minutes" -lt 2 ]; then
      sleep 30
      continue
    fi
    if [ "$minutes" -ge 660 ]; then echo Pacific/Kiritimati; else echo Etc/GMT+12; fi
    return
  done
}

run_cell() { # name, commit, zone, playwright arguments
  local name=$1 commit=$2 zone=$3
  shift 3
  echo "::group::$name $zone $(date -u)"
  TZ="$zone" LEV749_CELL="$name" LEV749_SHA="$commit" TASKCHUTE_E2E_PLUGIN_DIR="$RUNNER_TEMP/product/$commit" \
    xvfb-run -a npm run test:e2e -- "$@" --reporter=list,./ci-proof/stepReporter.ts 2>&1 | tee -a "$PROOF/$name.log" || true
  echo "::endgroup::"
}
