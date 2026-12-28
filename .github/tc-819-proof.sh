set -euo pipefail
export USERPROFILE="$HOME"
node -e 'const h = require("os").homedir(); if (h !== process.env.HOME || h === process.argv[1]) process.exit(1)' "$1"
result=0
for edition in before after; do
  ln -s "$PWD/node_modules" "tmp/$edition/node_modules"
  (cd "tmp/$edition" && npm run build)
  sha256sum "tmp/$edition/main.js" >> evidence/builds.txt
done
# Both bundles must match run 52384254725 before starting either test.
printf '%s\n' \
  '6186fed88946854aa5ec8c5c5f00f8f09644bc27377a67771b55f97c528c4157  tmp/before/main.js' \
  '6c557166ca40ad714652d8d2753c320e02a805e94db17e44bd82d403b078202f  tmp/after/main.js' | diff -u - evidence/builds.txt
export PROOF="$PWD/evidence"
# Use the repository installer and add the mock keychain before the first launch.
node_modules/.bin/esbuild tests/e2e/obsidian/locate.ts --bundle --platform=node --outfile=tmp/locate.cjs
node -e 'require("./tmp/locate.cjs").locateObsidian().then(x => require("fs").writeFileSync("tmp/obsidian.json", JSON.stringify(x)))'
export TC819_APP="$(node -p 'require("./tmp/obsidian.json").executable')"
export TC819_LIB="$(node -p 'require("./tmp/obsidian.json").ldLibraryPath')"
export TASKCHUTE_E2E_OBSIDIAN_PATH="$PWD/tmp/obsidian"
printf '%s\n' '#!/bin/bash' 'export LD_LIBRARY_PATH="$TC819_LIB"' 'exec "$TC819_APP" --use-mock-keychain "$@"' > "$TASKCHUTE_E2E_OBSIDIAN_PATH"
chmod +x "$TASKCHUTE_E2E_OBSIDIAN_PATH"
# Check both lists before launching either copy of Obsidian.
args=(run test:e2e -- specs/bots/tc-819-proof.spec.ts --reporter=list --grep 'split removed Bsingle$')
for EDITION in before after; do
  export EDITION TASKCHUTE_E2E_PLUGIN_DIR="$PWD/tmp/$EDITION"
  cp .github/tc-819-proof.spec.ts "tmp/$EDITION/tests/e2e/specs/bots/"
  list="$(npm --prefix "tmp/$EDITION" "${args[@]}" --list)"
  echo "$EDITION" | tee -a evidence/cases.txt
  echo "$list" | tee -a evidence/cases.txt
  grep -Fxq 'Total: 1 test in 1 file' <<< "$list"
  test "$(grep -c 'bots/tc-819-proof.spec.ts:' <<< "$list")" = 1
  grep -Eq 'bots/tc-819-proof[.]spec[.]ts:[0-9]+:[0-9]+ › split removed Bsingle$' <<< "$list"
done
for EDITION in before after; do
  export EDITION TASKCHUTE_E2E_PLUGIN_DIR="$PWD/tmp/$EDITION"
  cmd=(npm --prefix "tmp/$EDITION" "${args[@]}")
  status=0
  xvfb-run -a -s "-screen 0 3360x1080x24" "${cmd[@]}" --workers=1 --retries=0 > "tmp/$EDITION.txt" 2>&1 || status=$?
  echo "$EDITION exit=$status, before records baseline defects" >> evidence/checks.txt
  test "$status" = 0 || result=1
  grep -E '^  (✓|✘|[0-9]+ (passed|failed|skipped|did not run))' "tmp/$EDITION.txt" >> evidence/checks.txt || result=1
  grep -E '(^    (Error: (expect|locator|page)|Test timeout|TimeoutError: locator)|^    (Expected: (true|false|[0-9])|Received: (true|false|[0-9]))|^ +> [0-9]+ )' "tmp/$EDITION.txt" | cut -c1-140 >> evidence/checks.txt || true
  grep -q '^  1 passed' "tmp/$EDITION.txt" || result=1
done
if test -s tmp/shared.mp4; then
  ffmpeg -loglevel error -i tmp/shared.mp4 -filter_complex 'fps=10,split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=bayer' -loop 0 evidence/past.gif
  frames=$(ffprobe -v error -show_entries stream=nb_frames -of csv=p=0 evidence/past.gif)
  test "$frames" -gt 20
  ffmpeg -loglevel error -i evidence/past.gif -vf "select='eq(n,0)+eq(n,$((frames/2)))+eq(n,$((frames-1)))'" -vsync 0 evidence/frame-%d.png
else
  result=1
fi
exit "$result"
