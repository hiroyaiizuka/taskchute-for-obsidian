#!/usr/bin/env bash
set -euo pipefail
root="$PWD"
evidence="$root/evidence"
mkdir -p "$evidence" "$HOME/tree"
sha="$PRODUCT"
if [[ "$JOB" == before || "$JOB" == control ]]; then sha="$BASE"; fi
test "$(git rev-parse "$sha^{commit}")" = "$sha"
echo "Commit $sha" | tee "$evidence/commit.txt"
git archive "$sha" | tar -xf - -C "$HOME/tree"
cd "$HOME/tree"
npm ci --ignore-scripts --no-audit --no-fund >/dev/null
npm run build
export TASKCHUTE_E2E_SKIP_BUILD=1 TASKCHUTE_E2E_CACHE="$HOME/cache"
case "$JOB" in
  before) cp "$root/.github/bot-plus-before.ts" tests/e2e/specs/bots/before.spec.ts
          specs=(specs/bots/before.spec.ts) ;;
  after) specs=(specs/bots/add-chat-tabs.spec.ts) ;;
  control) specs=(specs/ai-pane/terminal-tabs.spec.ts) ;;
  regression) specs=(specs/bots/chat-density.spec.ts specs/bots/talk-with-a-bot.spec.ts specs/bots/bot-header.spec.ts specs/ai-pane/terminal-tabs.spec.ts) ;;
esac
set +e
xvfb-run -a -s "-screen 0 3200x1080x24" npm run test:e2e -- "${specs[@]}" --workers=1 --retries=0 --reporter=list 2>&1 | tee "$evidence/run.txt"
code="${PIPESTATUS[0]}"
set -e
if test -d e2e-results/output; then
  find e2e-results/output -mindepth 2 -maxdepth 2 -name '*.png' -exec cp '{}' "$evidence/" \;
  find e2e-results/output -path '*/attachments/*.png' -exec cp '{}' "$evidence/" \;
  find e2e-results/output -name 'error-context.md' -exec cat '{}' \; > "$evidence/errors.txt"
fi
exit "$code"
