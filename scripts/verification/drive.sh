#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && $(uname -s) == Linux ]]
unset TASKCHUTE_E2E_REAL_CLAUDE TASKCHUTE_E2E_PLUGIN_DIR TASKCHUTE_E2E_OBSIDIAN_VERSION
npm run build
mkdir -p e2e-results
git rev-parse HEAD HEAD:src > e2e-results/build.txt
sha256sum main.js manifest.json styles.css >> e2e-results/build.txt
cat e2e-results/build.txt

cleanup() {
  for dir in e2e-results/output/*; do
    rm -rf -- "$dir/run" "$dir/home" "$dir/bin"
  done
}
trap cleanup EXIT
TASKCHUTE_E2E_SKIP_BUILD=1 xvfb-run -a npm run test:e2e -- \
  specs/today/time-new-task.spec.ts specs/goals/receive-proposal.spec.ts
cleanup
trap - EXIT
test -s e2e-results/report/index.html
test "$(find e2e-results/output -name 03-done.json | wc -l)" -eq 1
test "$(find e2e-results/output -name 05-replayed.json | wc -l)" -eq 6
if test -f src/features/goal/proposal/UnappliedProposalImporter.ts; then
  test "$(find e2e-results/output -name 04-recovered.json | wc -l)" -eq 1
  test "$(find e2e-results/output -name 03-complete.json | wc -l)" -eq 1
fi
if test -f src/features/goal/proposal/proposalState.ts; then
  test "$(find e2e-results/output -name 03-pending.json | wc -l)" -eq 1
fi
find e2e-results/output -path '*/proof/*.png' -size +0 -print
