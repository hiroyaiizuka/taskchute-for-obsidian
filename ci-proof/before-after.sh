#!/usr/bin/env bash
# Lives on ci/keep-comments-while-saving only. The same tests on the product code
# before the change (BASE) and after it (the tip of the pull request).
set -euo pipefail
JEST=tests/services/day-state-store-reload-while-saving.test.ts
SPEC=specs/today/keep-comments-while-saving.spec.ts
EDIT=specs/today/edit-and-delete-comments.spec.ts
SHOTS=specs/today/shots.spec.ts
MISSING=specs/today/missing.spec.ts

run() { # name, playwright arguments
  local name="$1"
  shift
  PLAYWRIGHT_JSON_OUTPUT_NAME="$PROOF/$name.json" xvfb-run -a npm run test:e2e -- "$@" --reporter=list,json > "$PROOF/$name.log" 2>&1 || true
  echo "$name $(jq -c '.stats | {expected, unexpected, flaky, skipped}' "$PROOF/$name.json")" | tee -a "$PROOF/summary.txt"
}
jest() {
  npx jest --runInBand --coverage=false --verbose "$JEST" > "$PROOF/$1.log" 2>&1 || true
  echo "$1 $(grep '^Tests:' "$PROOF/$1.log")" | tee -a "$PROOF/summary.txt"
}
attachments() { jq -c '[.. | .attachments? // empty | .[].name] | unique' "$PROOF/$1.json"; }

# The first test, with a picture once the save has ended.
sed '0,/    await finishWrites(page)/s||    await finishWrites(page)\n    await page.waitForTimeout(500)\n    await page.screenshot({ path: process.env.SHOT })|' "tests/e2e/$SPEC" > "tests/e2e/$SHOTS"
grep -q SHOT "tests/e2e/$SHOTS"
# The edit spec, expecting a comment that was never written.
sed 's/toEqual(\["Outline done"\])/toEqual(["Never written"])/' "tests/e2e/$EDIT" > "tests/e2e/$MISSING"
if cmp -s "tests/e2e/$EDIT" "tests/e2e/$MISSING"; then exit 1; fi

git checkout -q "$BASE" -- src
npm run build > "$PROOF/build-before.log" 2>&1
jest jest-before
run e2e-before "$SPEC"
SHOT="$PROOF/before.png" run shot-before "$SHOTS" -g "a comment still being saved stays"

git checkout -q "$TIP" -- src
git diff --exit-code "$TIP" -- src
npm run build > "$PROOF/build-after.log" 2>&1
jest jest-after
SHOT="$PROOF/after.png" run shot-after "$SHOTS" -g "a comment still being saved stays"
run edit-after "$EDIT"
run edit-missing "$MISSING" -g "with one task running"
echo "attachments, passed: $(attachments edit-after)" | tee -a "$PROOF/summary.txt"
echo "attachments, failed: $(attachments edit-missing)" | tee -a "$PROOF/summary.txt"
rm "tests/e2e/$SHOTS" "tests/e2e/$MISSING"
run e2e-after-20 "$SPEC" --repeat-each=20

cat "$PROOF/summary.txt"
jq -e '.stats.unexpected == 3 and .stats.expected == 2' "$PROOF/e2e-before.json"
jq -e '.stats.unexpected == 0 and .stats.flaky == 0 and .stats.expected == 100' "$PROOF/e2e-after-20.json"
