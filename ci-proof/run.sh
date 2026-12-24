#!/usr/bin/env bash
# Lives on ci/lev-749-terminal-tabs only. PART: linux, macos, windows (the same on each system)
# and more (Linux only: the public version, where the settings open, slower answers).
set -euo pipefail
NEW=4ed041c7e757ae404f2e50931d2f75b51f23929c
PUBLIC=6d71712ae96f3f12d68d8d84c509f3f41fb018db
git diff --exit-code --stat "$NEW" HEAD -- src styles.css manifest.json build-number.json esbuild.config.mjs package.json package-lock.json
export LEV749_EVENTS="$PROOF/events.jsonl" TZ=Asia/Tokyo TASKCHUTE_E2E_SKIP_BUILD=1 LEV749_SHA="$NEW"
mkdir -p "$PROOF/shots"
npm run build > "$PROOF/build.log" 2>&1
if [ "$RUNNER_OS" = Linux ]; then screen=(xvfb-run -a); else screen=(env); fi
drive() { # name, playwright arguments
  local name=$1
  shift
  echo "::group::$name $(date -u)"
  LEV749_CELL="$name" "${screen[@]}" npm run test:e2e -- "$@" --reporter=list,./ci-proof/stepReporter.ts 2>&1 | tee -a "$PROOF/$name.log" || true
  echo "::endgroup::"
}
if [ "$PART" != more ]; then
  drive cause specs/ci-cause.spec.ts
  drive consequence specs/ci-consequence.spec.ts --repeat-each=2
  if [ "$PART" = linux ]; then LEV749_PROBE=1 drive left specs/ci-left.spec.ts --repeat-each=20; fi
else
  drive place specs/ci-settings-place.spec.ts
  TASKCHUTE_E2E_OBSIDIAN_VERSION=1.14.4 drive place-1.14.4 specs/ci-settings-place.spec.ts
  TASKCHUTE_E2E_OBSIDIAN_VERSION=1.14.4 drive cause-1.14.4 specs/ci-cause.spec.ts
  drive rate specs/ci-rate.spec.ts --repeat-each=2
  dir="$RUNNER_TEMP/public"
  git worktree add --detach "$dir" "$PUBLIC"
  ln -s "$PWD/node_modules" "$dir/node_modules"
  cp ci-proof/public.spec.ts "$dir/tests/e2e/specs/ci-public.spec.ts"
  cp ci-proof/terminalHarm.spec.ts "$dir/tests/e2e/specs/ci-terminal-harm.spec.ts"
  cp tests/e2e/specs/closeSettings.ts "$dir/tests/e2e/specs/"
  sed -i 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' "$dir/tests/e2e/obsidian/launch.ts"
  grep -F '["--use-mock-keychain", "--no-sandbox",' "$dir/tests/e2e/obsidian/launch.ts"
  (cd "$dir" && npm run build > "$PROOF/build-public.log" 2>&1 &&
    LEV749_SHA="$PUBLIC" "${screen[@]}" npm run test:e2e -- specs/ci-public.spec.ts specs/ci-terminal-harm.spec.ts --reporter=list 2>&1 | tee "$PROOF/public.log") || true
fi
find "$PROOF" -maxdepth 1 -name '*.jsonl' ! -name events.jsonl | sort
