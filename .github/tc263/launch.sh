#!/usr/bin/env bash
set -euo pipefail
tools=$(cd "$(dirname "$0")" && pwd)
case "$GROUP" in
  comments) spec=projects/project-comments ;;
  round) spec=projects/project-screen ;;
  windows|control) spec=tc263/windows ;;
  rename|recreate|folder|posted|exit|images) spec=tc263/$GROUP ;;
  *) exit 1 ;;
esac
args=("specs/$spec.spec.ts" --workers=1 --retries=0 --max-failures=0 --reporter=json)
if [ "$GROUP" = round ]; then args+=(-g 'the round button opens the comments'); fi
if [ "$1" = list ]; then
  node_modules/.bin/playwright test -c tests/e2e "${args[@]}" --list > "$HOME/$GROUP-list.json"
  node "$tools/judge.cjs" list "$HOME/$GROUP-list.json"
else
  test "$1" = run
  test "$(uname -s)" = Linux
  code=0
  node_modules/.bin/playwright test -c tests/e2e "${args[@]}" > "$HOME/report.json" 2>"$HOME/test.log" || code=$?
  node "$tools/judge.cjs" run "$HOME/report.json" "$code"
  exit "$code"
fi
