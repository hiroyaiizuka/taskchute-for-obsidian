set -euo pipefail
export USERPROFILE="$HOME"
node -e 'const h = require("os").homedir(); if (h !== process.env.HOME || h === process.argv[1]) process.exit(1)' "$1"
result=0
for edition in before after; do
  ln -s "$PWD/node_modules" "tmp/$edition/node_modules"
  (cd "tmp/$edition" && npm run build)
  sha256sum "tmp/$edition/main.js" >> evidence/builds.txt
done
export PROOF="$PWD/evidence"
area=tests/features/ai-task
paths=("$area/bot-draft-ownership.test.ts" "$area/bot-empty-choice.test.ts" "$area/chat/openChatTabs.test.ts")
for edition in before after; do
  unit=(npm --prefix "tmp/$edition" run --silent test:unit -- --runInBand --runTestsByPath "${paths[@]}")
  cases="$("${unit[@]}" --listTests)"
  echo "$cases" | tee -a evidence/cases.txt
  test "$(grep -c '^/' <<< "$cases")" -eq 3
  for path in "${paths[@]}"; do
    grep -Fxq "$PWD/tmp/$edition/$path" <<< "$cases"
  done
  echo "$edition unit" >> evidence/checks.txt
  "${unit[@]}" --verbose > "tmp/$edition-jest.txt" 2>&1 || result=1
  grep -E '^(Tests:|Test Suites:|PASS |FAIL | +[✓✕] )' "tmp/$edition-jest.txt" >> evidence/checks.txt || result=1
  grep -Eq '^Tests: +[1-9][0-9]* passed, [1-9][0-9]* total' "tmp/$edition-jest.txt" || result=1
done

# Use the repository installer and add the mock keychain before the first launch.
node_modules/.bin/esbuild tests/e2e/obsidian/locate.ts --bundle --platform=node --outfile=tmp/locate.cjs
node -e 'require("./tmp/locate.cjs").locateObsidian().then(x => require("fs").writeFileSync("tmp/obsidian.json", JSON.stringify(x)))'
export TC819_APP="$(node -p 'require("./tmp/obsidian.json").executable')"
export TC819_LIB="$(node -p 'require("./tmp/obsidian.json").ldLibraryPath')"
export TASKCHUTE_E2E_OBSIDIAN_PATH="$PWD/tmp/obsidian"
printf '%s\n' '#!/bin/bash' 'export LD_LIBRARY_PATH="$TC819_LIB"' 'exec "$TC819_APP" --use-mock-keychain "$@"' > "$TASKCHUTE_E2E_OBSIDIAN_PATH"
chmod +x "$TASKCHUTE_E2E_OBSIDIAN_PATH"
for EDITION in before after; do
  export EDITION TASKCHUTE_E2E_PLUGIN_DIR="$PWD/tmp/$EDITION"
  cp .github/tc-819-proof.spec.ts "tmp/$EDITION/tests/e2e/specs/bots/"
  case "$EDITION" in
    before) count=10 ;;
    after) count=14 ;;
  esac
  cmd=(npm --prefix "tmp/$EDITION" run test:e2e -- specs/bots/tc-819-proof.spec.ts --reporter=list)
  list="$("${cmd[@]}" --list)"
  echo "$EDITION" | tee -a evidence/cases.txt evidence/checks.txt
  echo "$list" | tee -a evidence/cases.txt
  grep -Fxq "Total: $count tests in 1 file" <<< "$list"
  test "$(grep -c 'bots/tc-819-proof.spec.ts:' <<< "$list")" = "$count"
  xvfb-run -a -s "-screen 0 3360x1080x24" "${cmd[@]}" --workers=1 --retries=0 > "tmp/$EDITION.txt" 2>&1 || result=1
  grep -E '^  (✓|✘|[0-9]+ (passed|failed|skipped|did not run))' "tmp/$EDITION.txt" >> evidence/checks.txt || result=1
  grep -E '(^    (Error: (expect|locator|page)|Test timeout|TimeoutError: locator)|^    (Expected: (true|false|[0-9])|Received: (true|false|[0-9]))|^ +> [0-9]+ )' "tmp/$EDITION.txt" | cut -c1-140 || true
  grep -q "^  $count passed" "tmp/$EDITION.txt" || result=1
done
if test -s tmp/first.mp4; then
  ffmpeg -loglevel error -i tmp/first.mp4 -filter_complex 'fps=12,split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=bayer' -loop 0 evidence/first.gif
  ffprobe -v error -show_entries stream=width,height,nb_frames,duration evidence/first.gif > evidence/gif.txt
  frames=$(ffprobe -v error -show_entries stream=nb_frames -of csv=p=0 evidence/first.gif)
  test "$frames" -gt 30
  ffmpeg -loglevel error -i evidence/first.gif -vf "select='eq(n,0)+eq(n,$((frames/2)))+eq(n,$((frames-1)))'" -vsync 0 evidence/frame-%d.png
else
  echo 'Missing first send recording' >&2
  result=1
fi
exit "$result"
