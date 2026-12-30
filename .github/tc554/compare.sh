#!/usr/bin/env bash
set -euo pipefail
out="$PWD/evidence"
case "$VERSION" in
  base) sha=c86c8ce90b5c65abb8fea86fc4a96f6f8123cac9 ;;
  fixed) sha=d4ab47d8558ef9e744845b34a19afcebe72f31b7 ;;
  *) exit 1 ;;
esac
echo "$VERSION $sha Obsidian 1.13.7" | tee "$out/version.txt"
mkdir "$HOME/subject"
git archive "$sha" | tar -x -C "$HOME/subject"
cd "$HOME/subject"
npm ci --ignore-scripts --no-audit --no-fund > "$HOME/install.log" 2>&1
export TASKCHUTE_E2E_CACHE="$HOME/cache"
dir="$TASKCHUTE_E2E_CACHE/obsidian-1.13.7"
mkdir -p "$dir"
curl -fsSL --retry 2 https://github.com/obsidianmd/obsidian-releases/releases/download/v1.13.7/Obsidian-1.13.7.AppImage -o "$HOME/app"
echo "e0d8e0a611624de8c9c7dcd8a9e648279fb0a0d552faa1312b7e4f3a5fa72663  $HOME/app" | sha256sum -c - >/dev/null
chmod 700 "$HOME/app"
(cd "$dir" && "$HOME/app" --appimage-extract >/dev/null)
code=0
PLAYWRIGHT_JSON_OUTPUT_FILE="$out/report.json" xvfb-run -a -s "-screen 0 1600x1000x24" \
  npm run test:e2e -- --retries=0 --repeat-each=3 --reporter=list,json \
  --grep "stopping yesterday|the plugin turned off and on while the view is opening" \
  specs/ai-pane/stop-one-row-of-note.spec.ts specs/ai-pane/leave-nothing-after-background-start.spec.ts \
  > "$out/list.txt" 2>&1 || code=$?

# Require all three repetitions of both symptoms on base and six clean passes on fixed.
node - "$out/report.json" "$code" <<'JS'
const assert = require('node:assert/strict')
const report = require(process.argv[2])
const base = process.env.VERSION === 'base'
const counts = { timer: 0, opening: 0 }
function check(suite) {
  for (const spec of suite.specs ?? []) {
    const timer = spec.title.startsWith("stopping yesterday")
    assert(timer || spec.title.includes('view is opening'))
    for (const test of spec.tests) {
      assert.equal(test.results.length, 1)
      const result = test.results[0]
      assert.equal(result.status, base ? 'failed' : 'passed')
      if (base) {
        const message = require('node:util').stripVTControlCharacters(result.error.message)
        if (timer) {
          assert(message.includes('Expected: "running"') && message.includes('Received: "missing"'))
          assert(result.error.stack.includes('stop-one-row-of-note.spec.ts:72:'))
        } else {
          assert(message.includes('[TaskReloadCoordinator] boundary move failed AmbiguousFolderError: Folder choice required for log'))
        }
      }
      counts[timer ? 'timer' : 'opening']++
    }
  }
  for (const child of suite.suites ?? []) check(child)
}
check(report)
assert.deepEqual(counts, { timer: 3, opening: 3 })
assert.equal(report.errors.length, 0)
assert.equal(Number(process.argv[3]), base ? 1 : 0)
console.log(base ? 'Reproduced both failures' : 'Passed both cases', counts)
JS
