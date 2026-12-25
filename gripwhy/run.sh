#!/usr/bin/env bash
# The probe of #493's tree drives the product of the release and that of #493.
set -euo pipefail
ROOT="$PWD"
mkdir -p proof
export TASKCHUTE_E2E_SKIP_BUILD=1
declare -A SHA=([release]="$RELEASE" [with-493]="$ON_RELEASE")
for v in release with-493; do
  git worktree add -q --detach "../$v" "${SHA[$v]}"
  cd "../$v"
  test "$(git rev-parse HEAD)" = "${SHA[$v]}"
  npm ci --no-fund --no-audit --ignore-scripts >/dev/null
  npm run build >/dev/null
  cd "$ROOT"
done
cd ../with-493
sed -i 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -qF '["--use-mock-keychain", "--no-sandbox",' tests/e2e/obsidian/launch.ts
cp "$ROOT/gripwhy/probe.txt" tests/e2e/specs/today/zz-grip-why.spec.ts
for v in release with-493 with-493 release; do
  dir="$(realpath "../$v")"
  TASKCHUTE_E2E_PLUGIN_DIR="$dir" xvfb-run -a npm run test:e2e -- specs/today/zz-grip-why.spec.ts --reporter=list 2>&1 | tee -a "$ROOT/proof/$v.log"
done
