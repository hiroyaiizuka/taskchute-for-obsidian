#!/usr/bin/env bash
set -euo pipefail
test "$(uname -s)" = Linux
test "$CI" = true
test "$(id -u)" -ne 0
tools="$PWD/.github/tc306"
out="$PWD/evidence"
mkdir "$out" "$HOME/subject"
sha=95d4866af010f9167103c345e87a83b8cee4bef2
git archive "$sha" | tar -x -C "$HOME/subject"
export TASKCHUTE_E2E_CACHE="$HOME/cache" TASKCHUTE_E2E_OBSIDIAN_VERSION=1.13.7
export TC_TRACE="$out/events.jsonl" TC_RESULTS="$out/results.json"
cd "$HOME/subject"
npm ci --ignore-scripts --no-audit --no-fund > "$HOME/install.log" 2>&1
node "$tools/stage.cjs"
args=(specs/projects/project-comments.spec.ts:157 --workers=1 --retries=0 --max-failures=0 --reporter=json)
PLAYWRIGHT_JSON_OUTPUT_FILE="$HOME/list.json" npm run test:e2e -- "${args[@]}" --list > "$HOME/list.log" 2>&1
node "$tools/results.cjs" "$HOME/list.json" list
dir="$TASKCHUTE_E2E_CACHE/obsidian-1.13.7"
mkdir -p "$dir"
curl -fsSL --retry 2 https://github.com/obsidianmd/obsidian-releases/releases/download/v1.13.7/Obsidian-1.13.7.AppImage -o "$HOME/app"
echo "e0d8e0a611624de8c9c7dcd8a9e648279fb0a0d552faa1312b7e4f3a5fa72663  $HOME/app" | sha256sum -c - >/dev/null
chmod 700 "$HOME/app"
(cd "$dir" && "$HOME/app" --appimage-extract >/dev/null)
code=0
PLAYWRIGHT_JSON_OUTPUT_FILE="$HOME/report.json" xvfb-run -a -s "-screen 0 1600x1000x24" \
  npm run test:e2e -- "${args[@]}" --repeat-each=8 > "$HOME/run.log" 2>&1 || code=$?
node "$tools/results.cjs" "$HOME/report.json" run
exit "$code"
