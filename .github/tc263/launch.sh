#!/usr/bin/env bash
set -euo pipefail
tools=$(cd "$(dirname "$0")" && pwd)
args=(--workers=1 --retries=0 --max-failures=0 --reporter=json)
list() {
  local name=$1
  shift
  PLAYWRIGHT_JSON_OUTPUT_FILE="$HOME/$name.json" npm run test:e2e -- "${args[@]}" --list "$@" > "$HOME/$name.log" 2>&1
}
case "$GROUP" in
  comments) args+=(specs/projects/project-comments.spec.ts) ;;
  round) args+=(specs/projects/project-screen.spec.ts -g 'the round button opens the comments') ;;
  windows|control) args+=(specs/tc263/windows.spec.ts) ;;
  close|close-control) args+=(specs/tc263/close.spec.ts) ;;
  exit|exit-control) args+=(specs/tc263/exit.spec.ts) ;;
  rename|recreate|folder|posted|images) args+=("specs/tc263/$GROUP.spec.ts") ;;
  full-[1-4])
    if [ "$1" = pristine ]; then
      list original
      for i in 1 2 3 4; do list "part-$i" --shard="$i/4"; done
      exit 0
    fi
    args+=(--shard="${GROUP#full-}/4") ;;
  *) exit 1 ;;
esac
if [ "$1" = pristine ]; then
  if [ "$GROUP" = comments ] || [ "$GROUP" = round ]; then list original; fi
elif [ "$1" = list ]; then
  list selected
  node "$tools/judge.cjs" list "$HOME/selected.json"
else
  test "$1" = run
  test "$(uname -s)" = Linux
  code=0
  PLAYWRIGHT_JSON_OUTPUT_FILE="$HOME/report.json" npm run test:e2e -- "${args[@]}" > "$HOME/test.log" 2>&1 || code=$?
  node "$tools/judge.cjs" run "$HOME/report.json" "$code"
  exit "$code"
fi
