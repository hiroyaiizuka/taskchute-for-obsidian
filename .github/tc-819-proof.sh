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
  cases=(split-LR-none split-RL-none revisit-LR-L revisit-RL-R pair-LR-stop-R pair-RL-stop-L
         stale-image-B-editor stale-text-B-editor stale-image-B-switch stale-text-B-switch
         reverse-image reverse-text owner-remove owner-send owner-close owner-untouched)
  count=${#cases[@]}
  test "$count" -eq 16
  cmd=(npm --prefix "tmp/$EDITION" run test:e2e -- specs/bots/tc-819-proof.spec.ts --reporter=list)
  list="$("${cmd[@]}" --list)"
  echo "$EDITION" | tee -a evidence/cases.txt evidence/checks.txt
  echo "$list" | tee -a evidence/cases.txt
  grep -Fxq "Total: $count tests in 1 file" <<< "$list"
  test "$(grep -c 'bots/tc-819-proof.spec.ts:' <<< "$list")" = "$count"
  for name in "${cases[@]}"; do
    grep -Fq " › shared draft $name" <<< "$list"
  done
  status=0
  xvfb-run -a -s "-screen 0 3360x1080x24" "${cmd[@]}" --workers=1 --retries=0 > "tmp/$EDITION.txt" 2>&1 || status=$?
  echo "$EDITION exit=$status, before expects missing split IDs and lost images" >> evidence/checks.txt
  test "$status" = 0 || result=1
  grep -E '^  (✓|✘|[0-9]+ (passed|failed|skipped|did not run))' "tmp/$EDITION.txt" >> evidence/checks.txt || result=1
  grep -E '(^    (Error: (expect|locator|page)|Test timeout|TimeoutError: locator)|^    (Expected: (true|false|[0-9])|Received: (true|false|[0-9]))|^ +> [0-9]+ )' "tmp/$EDITION.txt" | cut -c1-140 >> evidence/checks.txt || true
  grep -q "^  $count passed" "tmp/$EDITION.txt" || result=1
done
if test -s tmp/shared.mp4; then
  ffmpeg -loglevel error -i tmp/shared.mp4 -filter_complex 'fps=12,split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=bayer' -loop 0 evidence/shared.gif
  ffprobe -v error -show_entries stream=width,height,nb_frames,duration evidence/shared.gif > evidence/gif.txt
  frames=$(ffprobe -v error -show_entries stream=nb_frames -of csv=p=0 evidence/shared.gif)
  test "$frames" -gt 30
  ffmpeg -loglevel error -i evidence/shared.gif -vf "select='eq(n,0)+eq(n,$((frames/2)))+eq(n,$((frames-1)))'" -vsync 0 evidence/frame-%d.png
else
  echo 'Missing split recording' >&2
  result=1
fi
exit "$result"
