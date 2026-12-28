set -euo pipefail
export USERPROFILE="$HOME"
node -e 'const h = require("os").homedir(); if (h !== process.env.HOME || h === process.argv[1]) process.exit(1)' "$1"
result=0
for edition in before after; do
  ln -s "$PWD/node_modules" "tmp/$edition/node_modules"
  (cd "tmp/$edition" && npm run build)
  sha256sum "tmp/$edition/main.js" >> evidence/builds.txt
done
if [[ ${2:-} != popout ]]; then
for check in typecheck lint review:obsidian; do
  if (cd tmp/after && npm run "$check"); then
    echo "$check passed" >> evidence/checks.txt
  else
    echo "$check failed" >> evidence/checks.txt
    result=1
  fi
done

run_jest() {
  local suite=$1 cases
  shift
  local cmd=(npm run --silent "test:$suite" -- --runInBand --runTestsByPath "$@")
  cases="$("${cmd[@]}" --listTests)" || exit 1
  echo "$cases" | tee -a evidence/cases.txt
  test "$#" -gt 0 && test "$(grep -c '^/' <<< "$cases")" -eq "$#" || exit 1
  for path in "$@"; do
    grep -Fxq "$PWD/$path" <<< "$cases" || exit 1
  done
  echo "$suite ${CHAT_TABS_TRY:-}" >> evidence/checks.txt
  "${cmd[@]}" --verbose 2>&1 | tee tmp/jest.txt || result=1
  grep -E '^(Tests:|Test Suites:)' tmp/jest.txt >> evidence/checks.txt || result=1
}
area=tests/features/ai-task
CHAT_TABS_TRY=middle,term,reload CHAT_TABS_KNOWN=none CHAT_TABS_LOG=1 run_jest unit "$area/chat-tabs-order.test.ts"
run_jest unit "$area"/{bot-empty-choice,terminal-view-adapter-xterm,bot-terminal,chat-tab-identity,ai-run-session-state-store,ai-task-manager-shell}.test.ts \
  "$area"/chat/{bot-chat-tabs,chat-view-drafts,chat-view-tabs,terminal-pane-xterm}.test.ts
run_jest integration "$area"/{terminal-session-broker,terminal-session-broker-early-resize}.integration.test.ts
fi

# Use the repository installer and add the mock keychain before the first launch.
node_modules/.bin/esbuild tests/e2e/obsidian/locate.ts --bundle --platform=node --outfile=tmp/locate.cjs
node -e 'require("./tmp/locate.cjs").locateObsidian().then(x => require("fs").writeFileSync("tmp/obsidian.json", JSON.stringify(x)))'
export TC819_APP="$(node -p 'require("./tmp/obsidian.json").executable')"
export TC819_LIB="$(node -p 'require("./tmp/obsidian.json").ldLibraryPath')"
export TASKCHUTE_E2E_OBSIDIAN_PATH="$PWD/tmp/obsidian"
printf '%s\n' '#!/bin/bash' 'export LD_LIBRARY_PATH="$TC819_LIB"' 'exec "$TC819_APP" --use-mock-keychain "$@"' > "$TASKCHUTE_E2E_OBSIDIAN_PATH"
chmod +x "$TASKCHUTE_E2E_OBSIDIAN_PATH"
cp .github/tc-819-proof{,.popout}.spec.ts tests/e2e/specs/bots/
selected() {
  local count=$1 list
  shift
  local cmd=(npm run test:e2e -- "$@")
  if [[ "$1" == specs/bots/chat-density.spec.ts ]]; then
    cmd=(npm --prefix "tmp/$EDITION" run test:e2e -- "$@")
  fi
  list="$("${cmd[@]}" --list --reporter=list)" || exit 1
  echo "$EDITION $*" >> evidence/checks.txt
  echo "$list" | tee -a evidence/cases.txt
  grep -Eq "^Total: $count tests? in 1 file$" <<< "$list" || exit 1
  grep -Fq "$(basename "$1"):" <<< "$list" || exit 1
  xvfb-run -a -s "-screen 0 1920x1080x24" "${cmd[@]}" --reporter=list --workers=1 --retries=0 | tee tmp/results.txt || result=1
  grep -E '^  [0-9]+ (passed|failed|skipped|did not run)' tmp/results.txt >> evidence/checks.txt || result=1
  grep -q "^  $count passed" tmp/results.txt || result=1
}
if [[ ${2:-} == popout ]]; then
  export EDITION=after TASKCHUTE_E2E_PLUGIN_DIR="$PWD/tmp/after"
  selected 2 specs/bots/tc-819-proof.popout.spec.ts
  exit "$result"
fi
export EDITION=before TASKCHUTE_E2E_PLUGIN_DIR="$PWD/tmp/before"
selected 1 specs/bots/chat-density.spec.ts
selected 1 specs/bots/tc-819-proof.spec.ts -g 'compare the Bot plus'
selected 2 specs/bots/talk-with-a-bot.spec.ts -g 'no agent starts before|half written to a Bot'
export EDITION=after TASKCHUTE_E2E_PLUGIN_DIR="$PWD/tmp/after"
selected 1 specs/bots/chat-density.spec.ts
selected 8 specs/bots/tc-819-proof.spec.ts
selected 2 specs/bots/tc-819-proof.popout.spec.ts
selected 3 specs/bots/talk-with-a-bot.spec.ts -g 'the chats with a Bot are tabs|no agent starts before|half written to a Bot'
selected 2 specs/ai-pane/terminal-tabs.spec.ts -g 'a command of a Bot in the middle|a terminal goes on after Obsidian reloads'
if test -s tmp/plus.mp4; then
  ffmpeg -loglevel error -i tmp/plus.mp4 -filter_complex 'fps=12,split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=bayer' -loop 0 evidence/plus.gif
  ffprobe -v error -show_entries stream=width,height,nb_frames,duration evidence/plus.gif > evidence/gif.txt
  frames=$(ffprobe -v error -show_entries stream=nb_frames -of csv=p=0 evidence/plus.gif)
  test "$frames" -gt 30
  ffmpeg -loglevel error -i evidence/plus.gif -vf "select='eq(n,0)+eq(n,$((frames/2)))+eq(n,$((frames-1)))'" -vsync 0 evidence/frame-%d.png
else
  echo 'Missing plus recording' >&2
  result=1
fi
exit "$result"
