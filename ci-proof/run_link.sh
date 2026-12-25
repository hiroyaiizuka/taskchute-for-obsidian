#!/usr/bin/env bash
# Lives on ci/lev-749-terminal-tabs only. link-ai-and-human-task.spec.ts as in pull request 503:
# part link-20 on the release, 20 times; any other part on a product that never writes the log of a finished task.
set -euo pipefail
source ci-proof/lib.sh
NEW=4ed041c7e757ae404f2e50931d2f75b51f23929c
TIP503=cc0d1b3196c9f3128c28bf245bbddfdafbaa6474
LINK=specs/ai-pane/link-ai-and-human-task.spec.ts
git cat-file -e "$TIP503" 2>/dev/null || git fetch -q origin "$TIP503"
git show "$TIP503:tests/e2e/$LINK" > "tests/e2e/$LINK"
git diff --stat | tee "$PROOF/spec-diff.txt"
build_product "$NEW"
if [ "$PART" = link-20 ]; then
  run_cell link-503-spec "$NEW" Asia/Tokyo "$LINK" --repeat-each=20
else
  dir="$RUNNER_TEMP/product/$NEW"
  file=src/features/log/services/ExecutionLogService.ts
  node -e '
    const fs = require("node:fs"); const file = process.argv[1]; const text = fs.readFileSync(file, "utf8")
    const line = "    if (!inst.startTime || !inst.stopTime) return;\n    const deviceId"
    if (text.split(line).length !== 2) throw new Error("not found once")
    fs.writeFileSync(file, text.replace(line, "    if (inst.startTime) return;\n    const deviceId"))' "$dir/$file"
  git -C "$dir" diff | tee "$PROOF/broken.diff"
  (cd "$dir" && npm run build) > "$PROOF/build-broken.log" 2>&1
  run_cell link-503-spec-no-log-written "$NEW" Asia/Tokyo "$LINK"
fi
mkdir -p "$PROOF/failed"
cp -R e2e-results/output/. "$PROOF/failed/" || true
# Only the logs of a failed test are wanted, not its vault and home.
find "$PROOF/failed" -type f ! -name '*-tasks.json' ! -path '*/Log/*' ! -name '*.md' ! -name '*.png' -delete
node ci-proof/count.mjs "$LEV749_EVENTS" | tee "$PROOF/summary.txt"
