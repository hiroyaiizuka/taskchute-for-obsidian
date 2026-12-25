#!/usr/bin/env bash
# The three versions take turns, 3 rounds of 4 each, starting with another one on each machine.
set -euo pipefail
ROOT="$PWD"
mkdir -p proof
export TASKCHUTE_E2E_SKIP_BUILD=1
declare -A SHA=([tip]="$TIP" [on-release]="$ON_RELEASE" [all]="$ALL")
for v in tip on-release all; do
  git worktree add -q --detach "../$v" "${SHA[$v]}"
  cd "../$v"
  test "$(git rev-parse HEAD)" = "${SHA[$v]}"
  npm ci --no-fund --no-audit --ignore-scripts >/dev/null
  python3 "$ROOT/grip493/patch.py"
  npm run build >/dev/null
  cd "$ROOT"
done
names=(tip on-release all)
for round in 0 1 2; do
  for k in 0 1 2; do
    v="${names[$(( (k + round + MACHINE) % 3 ))]}"
    cd "../$v"
    log="$ROOT/proof/$v-$round.log"
    PLAYWRIGHT_JSON_OUTPUT_NAME="$ROOT/proof/$v-$round.json" xvfb-run -a npm run test:e2e -- \
      specs/today/align-task-rows.spec.ts -g "with a mouse" --repeat-each=4 --reporter=list,json >"$log" 2>&1 || true
    cd "$ROOT"
    node -p 'const s=JSON.parse(require("node:fs").readFileSync(process.argv[1])).stats;`${process.argv[2]} passed ${s.expected} failed ${s.unexpected}`' \
      "proof/$v-$round.json" "$v-$round" | tee -a proof/summary.txt
    grep -h "GRIP" "$log" | tee -a proof/summary.txt || true
  done
done
