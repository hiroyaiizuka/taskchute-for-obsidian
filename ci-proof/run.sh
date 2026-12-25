#!/usr/bin/env bash
# Round 1: the new spec, and what the settings search looks like, on both Obsidians.
set -euo pipefail
status=0
for version in 1.13.7 1.16.2; do
  export TASKCHUTE_E2E_OBSIDIAN_VERSION=$version
  export LEV762_SCREENSHOT_DIR="$PWD/proof/$version" PROBE_DIR="$PWD/proof/$version"
  mkdir -p "$PROBE_DIR"
  xvfb-run -a npm run test:e2e -- specs/settings/show-old-installer.spec.ts specs/settings/probe.spec.ts --reporter=list 2>&1 | tee "proof/$version/log.txt" || status=1
  find e2e-results/output -name '*.png' -exec cp --backup=numbered {} "proof/$version/" \; || true
done
exit "$status"
