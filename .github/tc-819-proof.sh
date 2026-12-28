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
# Keep the original specs intact. Measure the initial sidebar before taking
# the extra step to the list in two dedicated copies of the affected cases.
node <<'JS'
const fs = require("node:fs")
const dir = "tests/e2e/specs/bots/"
const source = fs.readFileSync(dir + "talk-with-a-bot.spec.ts", "utf8")
const first = source.indexOf('test("no agent starts before')
const anchor = '  await right.locator(".ai-chat__list-nav").getByRole("button", { name: "New chat" }).click()'
const cases = source.slice(first)
if (first < 0 || cases.split(anchor).length !== 3) throw Error("Unexpected sidebar cases")
const probe = `
  await expect(right.locator(".ai-chat__input")).toBeVisible()
  const newChat = right.locator(".ai-chat__list-nav").getByRole("button", { name: "New chat" })
  await expect(newChat).toBeHidden()
  const initial = { step: test.info().title, input: await right.locator(".ai-chat__input").isVisible(), listButton: await newChat.isVisible() }
  fs.appendFileSync("evidence/" + process.env.EDITION + "-observations.jsonl", JSON.stringify(initial) + "\\n")
  await right.getByRole("button", { name: "Back to the list" }).click()
  await expect(newChat).toBeVisible()
`
fs.writeFileSync(dir + "tc-819-proof.sidebar.spec.ts",
  source.slice(0, source.indexOf('test("Send and Stop')) + cases.replaceAll(anchor, probe + anchor), { flag: "wx" })
JS
selected() {
  local count=$1 list
  shift
  list="$(npm run test:e2e -- "$@" --list --reporter=list)" || exit 1
  echo "$EDITION $*" >> evidence/checks.txt
  echo "$list" | tee -a evidence/cases.txt
  grep -Eq "^Total: $count tests? in 1 file" <<< "$list" || exit 1
  xvfb-run -a -s "-screen 0 1920x1080x24" npm run test:e2e -- "$@" --reporter=list --workers=1 --retries=0 | tee tmp/results.txt || result=1
  grep -E '^  [0-9]+ (passed|failed|skipped|did not run)' tmp/results.txt >> evidence/checks.txt || result=1
}
export EDITION=before TASKCHUTE_E2E_PLUGIN_DIR="$PWD/tmp/before"
selected 1 specs/bots/tc-819-proof.spec.ts -g 'compare the Bot plus'
selected 2 specs/bots/tc-819-proof.sidebar.spec.ts
export EDITION=after TASKCHUTE_E2E_PLUGIN_DIR="$PWD/tmp/after"
selected 4 specs/bots/tc-819-proof.spec.ts
selected 2 specs/bots/tc-819-proof.sidebar.spec.ts
selected 1 specs/bots/talk-with-a-bot.spec.ts -g 'the chats with a Bot are tabs'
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
