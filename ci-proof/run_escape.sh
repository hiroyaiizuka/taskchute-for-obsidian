#!/usr/bin/env bash
# Lives on ci/ branches only. Windows, Obsidian 1.13.7: ways out of a chat that stays at "Starting Claude".
set -euo pipefail
NEW=4ed041c7e757ae404f2e50931d2f75b51f23929c
git diff --exit-code --stat "$NEW" HEAD -- src styles.css manifest.json build-number.json esbuild.config.mjs package.json package-lock.json
export LEV749_EVENTS="$PROOF/events.jsonl" TZ=Asia/Tokyo TASKCHUTE_E2E_SKIP_BUILD=1 LEV749_SHA="$NEW" LEV749_CELL="$PART"
mkdir -p "$PROOF/shots"
npm run build > "$PROOF/build.log" 2>&1
# Installed for the user of the runner, where the tests look for it.
cd "$RUNNER_TEMP/obsidian"
USERPROFILE="$(cygpath -w "$REAL_HOME")" MSYS_NO_PATHCONV=1 ./Obsidian-1.13.7.exe /S
cd - > /dev/null
npm run test:e2e -- specs/ci-escape.spec.ts --grep "E: quit" --repeat-each=2 --reporter=list,./ci-proof/stepReporter.ts 2>&1 | tee "$PROOF/escape.log" || true
test -s "$PROOF/escape.jsonl"
