#!/usr/bin/env bash
# Lives on ci/keep-comments-while-saving only. Runs one part of the proof (JOB) on the
# product code before the change (BASE) or after it (the tip of the pull request).
set -euo pipefail
SPEC=specs/today/keep-comments-while-saving.spec.ts

run() { # name, playwright arguments
  local name="$1"
  shift
  PLAYWRIGHT_JSON_OUTPUT_NAME="$PROOF/$name.json" xvfb-run -a npm run test:e2e -- "$@" --reporter=list,json > "$PROOF/$name.log" 2>&1 || true
  echo "$name $(jq -c '.stats | {expected, unexpected, flaky, skipped}' "$PROOF/$name.json")" | tee -a "$PROOF/summary.txt"
}
product() { # commit, name
  git checkout -q "$1" -- src
  git diff --exit-code "$1" -- src
  npm run build > "$PROOF/build-$2.log" 2>&1
}

case "$JOB" in
  before-after)
    product "$BASE" before
    run e2e-before "$SPEC"
    product "$TIP" after
    run e2e-after "$SPEC"
    jq -e '.stats.unexpected == 3 and .stats.expected == 2' "$PROOF/e2e-before.json"
    jq -e '.stats.unexpected == 0 and .stats.expected == 5' "$PROOF/e2e-after.json"
    ;;
  repeat-20)
    product "$TIP" after
    run e2e-after-20 "$SPEC" --repeat-each=20
    jq -e '.stats.unexpected == 0 and .stats.flaky == 0 and .stats.expected == 100' "$PROOF/e2e-after-20.json"
    ;;
  others)
    # Two tests of other screens that failed in the first whole run, before and after in turn.
    for round in 1 2 3 4; do
      product "$BASE" "before-$round"
      run "before-$round" specs/ai-pane/link-ai-and-human-task.spec.ts:38 specs/ai-pane/terminal-tabs.spec.ts:126 --repeat-each=5
      product "$TIP" "after-$round"
      run "after-$round" specs/ai-pane/link-ai-and-human-task.spec.ts:38 specs/ai-pane/terminal-tabs.spec.ts:126 --repeat-each=5
    done
    ;;
  linked-1 | linked-2)
    # The linked-task test, noting when the finished run is in the log and how often a day
    # was read (not in hand) while a save of its month was under way.
    node ci-proof/linked-probe.mjs
    for round in 1 2 3 4; do
      for side in before after; do
        if [ "$side" = before ]; then product "$BASE" "$side-$round"; else product "$TIP" "$side-$round"; fi
        SIDE="$side" run "$side-$round" specs/ai-pane/linked-probe.spec.ts -g "starting and stopping the human task" --repeat-each=12
      done
    done
    sort "$PROOF/linked.txt" | uniq -c
    ;;
  in-order-1 | in-order-2)
    # The whole run up to the linked-task spec, before and after in turn.
    FILES=(approve-working-folder chat-with-ai control-by-uri delete-ai-of-linked-task delete-copy-of-linked-task
      keep-typing-while-ai-task-starts leave-nothing-after-background-start link-ai-and-human-task)
    for round in 1 2 3; do
      for side in before after; do
        if [ "$side" = before ]; then product "$BASE" "$side-$round"; else product "$TIP" "$side-$round"; fi
        run "$side-$round" "${FILES[@]/#/specs/ai-pane/}"
      done
    done
    ;;
  whole-1 | whole-2)
    product "$TIP" after
    run "$JOB" --shard="${JOB#whole-}/2"
    jq -e '.stats.unexpected == 0' "$PROOF/$JOB.json"
    ;;
esac
