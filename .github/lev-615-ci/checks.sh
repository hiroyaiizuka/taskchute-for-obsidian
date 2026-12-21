#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux ]] || exit 1
ci=$PWD/.github/lev-615-ci
cd "$HOME/source"
npm ci --no-fund --no-audit --ignore-scripts
npm run test:unit -- --runInBand --verbose --runTestsByPath \
  tests/services/day-state-partial-read.test.ts tests/views/taskchute-view/day-state-lifecycle.test.ts
npm run typecheck
npm run test:unit -- --runInBand
TASKCHUTE_TEST_REQUIRE_BINARIES=1 npm run test:integration -- --runInBand
npm run lint
npm run build
npm run review:obsidian

# Compare the separate LEV-631 race with the same fixture in both temporary checkouts.
git worktree add --detach "$HOME/main" "$1"
ln -s "$PWD/node_modules" "$HOME/main/node_modules"
for source in "$HOME/main" "$HOME/source"; do
  cd "$source"
  git rev-parse HEAD
  probe=tests/services/lev-631-comparison.test.ts
  cat tests/services/day-state-partial-read.test.ts "$ci/read-before-write.ts" > "$probe"
  TASKCHUTE_TEST_LOGS=1 npm run test:unit -- --runInBand --runTestsByPath "$probe" -t 'LEV-631 comparison' \
    2>&1 | tee "$OUT/${source##*/}.log"
  grep 'LEV-631 persisted comments' "$OUT/${source##*/}.log" > "$OUT/${source##*/}.txt"
done
diff -u "$OUT/main.txt" "$OUT/source.txt"

# The first cache invalidation dropped a completed save. Main kept it.
git worktree add --detach "$HOME/invalidated" 53fd6af47f82b8c0fe7cb9d41a318f203cb53a7e
ln -s "$HOME/source/node_modules" "$HOME/invalidated/node_modules"
for version in main invalidated source; do
  cd "$HOME/$version"
  git rev-parse HEAD
  testfile=tests/services/day-state-partial-read.test.ts
  probe=tests/services/lev-615-committed.test.ts
  cp "$HOME/source/$testfile" "$probe"
  result=0
  npm run test:unit -- --runInBand --runTestsByPath "$probe" -t 'merges a completed local save .*queued edit false' \
    2>&1 | tee "$OUT/committed-$version.log" || result=$?
  if [[ $version == invalidated ]]; then
    test "$result" = 1
    grep -E 'Tests: +1 failed,' "$OUT/committed-$version.log"
    grep -E '^[[:space:]]*-[[:space:]]+"local",' "$OUT/committed-$version.log"
  else
    test "$result" = 0
    grep -E 'Tests: .*1 passed,' "$OUT/committed-$version.log"
  fi
done

# Even after a full reload of the unchanged file, the previous merge refused day 7.
git worktree add --detach "$HOME/unchanged" 2ace50c6ae81aa569017b31d1f4ea4314c38665a
ln -s "$HOME/source/node_modules" "$HOME/unchanged/node_modules"
cd "$HOME/unchanged"
git rev-parse HEAD
cp "$HOME/source/$testfile" "$probe"
result=0
npm run test:unit -- --runInBand --runTestsByPath "$probe" -t 'checks the confirmed day when C reloads .*unchanged file' \
  2>&1 | tee "$OUT/unchanged.log" || result=$?
test "$result" = 1
grep -E 'Tests: +1 failed,' "$OUT/unchanged.log"
grep -F 'Received: "refused"' "$OUT/unchanged.log"

# The second reader of the same file could not save day 7.
git worktree add --detach "$HOME/parallel" 1ed6e4bced38ffdd50190641bbd8f3789266dee6
ln -s "$HOME/source/node_modules" "$HOME/parallel/node_modules"
cd "$HOME/parallel"
git rev-parse HEAD
cp "$HOME/source/$testfile" "$probe"
result=0
npm run test:unit -- --runInBand --runTestsByPath "$probe" -t 'checks the confirmed day when C reloads .*background finishes first' \
  2>&1 | tee "$OUT/parallel.log" || result=$?
test "$result" = 1
grep -E 'Tests: +1 failed,' "$OUT/parallel.log"
grep -F 'Received: "refused"' "$OUT/parallel.log"
