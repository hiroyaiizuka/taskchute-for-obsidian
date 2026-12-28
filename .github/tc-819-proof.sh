set -euo pipefail
export USERPROFILE="$HOME"
node -e 'const h = require("os").homedir(); if (h !== process.env.HOME || h === process.argv[1]) process.exit(1)' "$1"
result=0
for edition in before after; do
  ln -s "$PWD/node_modules" "tmp/$edition/node_modules"
  (cd "tmp/$edition" && npm run build)
  sha256sum "tmp/$edition/main.js" >> evidence/builds.txt
done
for check in typecheck lint review:obsidian; do
  if (cd tmp/after && npm run "$check"); then
    echo "$check passed" >> evidence/checks.txt
  else
    echo "$check failed" >> evidence/checks.txt
    result=1
  fi
done

# Use the repository installer and add the mock keychain before the first launch.
node_modules/.bin/esbuild tests/e2e/obsidian/locate.ts --bundle --platform=node --outfile=tmp/locate.cjs
node -e 'require("./tmp/locate.cjs").locateObsidian().then(x => require("fs").writeFileSync("tmp/obsidian.json", JSON.stringify(x)))'
export TC819_APP="$(node -p 'require("./tmp/obsidian.json").executable')"
export TC819_LIB="$(node -p 'require("./tmp/obsidian.json").ldLibraryPath')"
export TASKCHUTE_E2E_OBSIDIAN_PATH="$PWD/tmp/obsidian"
printf '%s\n' '#!/bin/bash' 'export LD_LIBRARY_PATH="$TC819_LIB"' 'exec "$TC819_APP" --use-mock-keychain "$@"' > "$TASKCHUTE_E2E_OBSIDIAN_PATH"
chmod +x "$TASKCHUTE_E2E_OBSIDIAN_PATH"
cp .github/tc-819-proof.spec.ts tests/e2e/specs/bots/
selected() {
  local count=$1 list
  shift
  list="$(npm run test:e2e -- "$@" --list --reporter=list)" || exit 1
  echo "$list" | tee -a evidence/cases.txt
  grep -Eq "^Total: $count tests? in 1 file" <<< "$list" || exit 1
  xvfb-run -a -s "-screen 0 1920x1080x24" npm run test:e2e -- "$@" --reporter=list --workers=1 --retries=0 | tee tmp/results.txt || result=1
  grep -E '^  [0-9]+ (passed|failed|skipped|did not run)' tmp/results.txt >> evidence/checks.txt || result=1
}
export EDITION=before TASKCHUTE_E2E_PLUGIN_DIR="$PWD/tmp/before"
selected 1 specs/bots/tc-819-proof.spec.ts -g 'compare the Bot plus'
export EDITION=after TASKCHUTE_E2E_PLUGIN_DIR="$PWD/tmp/after"
selected 4 specs/bots/tc-819-proof.spec.ts
selected 3 specs/bots/talk-with-a-bot.spec.ts -g 'the chats with a Bot are tabs|no agent starts before|half written to a Bot'
selected 1 specs/ai-pane/terminal-tabs.spec.ts -g 'a command of a Bot in the middle'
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
