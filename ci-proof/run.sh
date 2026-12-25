#!/usr/bin/env bash
# Round 2: the spec with the search, on the old installer and on a new one.
set -euo pipefail
status=0
for version in 1.13.7 1.16.2; do
  export TASKCHUTE_E2E_OBSIDIAN_VERSION=$version
  export LEV762_SCREENSHOT_DIR="$PWD/proof/$version"
  mkdir -p "$LEV762_SCREENSHOT_DIR"
  xvfb-run -a npm run test:e2e -- specs/settings/show-old-installer.spec.ts --reporter=list 2>&1 | tee "proof/$version/log.txt" || status=1
  find e2e-results/output -name '*.png' -exec cp --backup=numbered {} "proof/$version/" \; || true
done
exit "$status"
