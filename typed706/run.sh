#!/usr/bin/env bash
set -euo pipefail
ROOT="$PWD"
export PROOF="$ROOT/proof"
mkdir -p "$PROOF"
export TASKCHUTE_E2E_SKIP_BUILD=1
git worktree add -q --detach ../subject "$SUBJECT"
cd ../subject
test "$(git rev-parse HEAD)" = "$SUBJECT"
npm ci --no-fund --no-audit --ignore-scripts >/dev/null
npm run build >/dev/null
sed -i 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -qF '["--use-mock-keychain", "--no-sandbox",' tests/e2e/obsidian/launch.ts
cp "$ROOT/typed706/probe.txt" tests/e2e/specs/ai-pane/zz-typed.spec.ts
xvfb-run -a npm run test:e2e -- specs/ai-pane/zz-typed.spec.ts --reporter=list 2>&1 | tee "$PROOF/typed.log"
