#!/usr/bin/env bash
# Throwaway: runs inside xvfb-run, so the watcher sees the display Obsidian is on.
set -uo pipefail
bash "$CI_DIR/grip252/watch.sh" "$PROOF/browser.txt" &
watcher=$!
sleep 1
npm run test:e2e -- "$SPEC" -g "$PICK" --retries=0 --reporter=list,json
code=$?
# A browser that was asked for late still shows up here.
sleep 5
kill "$watcher"
exit "$code"
