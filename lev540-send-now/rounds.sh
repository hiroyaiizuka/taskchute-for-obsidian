#!/usr/bin/env bash
# rounds.sh <kind> <rounds>: the test once for each version, round after round. A red one does not end it.
set -uo pipefail
kind=${1// /-}
for ((round = 1; round <= $2; round++)); do
  # Neither version is always the first.
  if ((round % 2)); then pieces=(base fix); else pieces=(fix base); fi
  for piece in "${pieces[@]}"; do
    name="$kind.$piece.$round"
    (
      cd "$GITHUB_WORKSPACE/$piece" || exit 1
      PLAYWRIGHT_JSON_OUTPUT_FILE="$OUT/$name.json" npm run test:e2e -- specs/ai-pane/chat-with-ai.spec.ts \
        -g "a waiting message reaches the AI while it works" --reporter=json > "$OUT/$name.log" 2>&1
    )
    echo "$name: exit $?"
  done
done
