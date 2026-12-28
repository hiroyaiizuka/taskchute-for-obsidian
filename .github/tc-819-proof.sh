set -euo pipefail
export USERPROFILE="$HOME"
node -e 'const h = require("os").homedir(); if (h !== process.env.HOME || h === process.argv[1]) process.exit(1)' "$1"
result=0
# Only the isolated Actions copy gets the visible-frame experiment.
node <<'JS'
const fs = require("node:fs")
const ui = "tmp/after/src/features/ai-task/ui/"
function change(path, edits) {
  let source = fs.readFileSync(ui + path, "utf8")
  for (const [old, replacement] of edits) {
    if (source.split(old).length !== 2) throw Error("Unexpected source in " + path)
    source = source.replace(old, replacement)
  }
  fs.writeFileSync(ui + path, source)
}
change("chat/TerminalPane.ts", [
  ["  private readonly host: HTMLElement", "  private pendingMove = false\n  private readonly host: HTMLElement"],
  ["if (previous !== this.el.ownerDocument) this.adapter.moveToWindow?.(this.host)",
   "if (previous !== this.el.ownerDocument) this.pendingMove = true"],
  [`    this.adapter.fit?.()
    this.adapter.focus()`, `    if (this.pendingMove) {
      const owner = this.host.ownerDocument.defaultView
      const display = () => {
        if (!this.pendingMove || !this.host.isConnected || this.host.ownerDocument.defaultView !== owner ||
          this.el.hasClass('is-hidden')) return
        if (!this.host.clientWidth || !this.host.clientHeight || !this.host.checkVisibility()) {
          owner?.requestAnimationFrame(display)
          return
        }
        this.pendingMove = false
        this.adapter.moveToWindow?.(this.host)
      }
      owner?.requestAnimationFrame(display)
    } else this.adapter.fit?.()
    this.adapter.focus()`],
])
change("TerminalViewAdapter.ts", [
  [`    this.terminal.refresh(0, this.terminal.rows - 1)
    this.schedulePostLayoutFit()`, `    this.fit()
    this.terminal.refresh(0, this.terminal.rows - 1)
    container.ownerDocument.defaultView?.performance.mark('tc819-visible-frame', {
      detail: { width: container.clientWidth, height: container.clientHeight },
    })`],
])
JS
ui=src/features/ai-task/ui
files=("$ui/TerminalViewAdapter.ts" "$ui/chat/TerminalPane.ts")
status=0
diff -qr tmp/before tmp/after > evidence/paths.txt || status=$?
test "$status" = 1
test "$(wc -l < evidence/paths.txt)" = 2
for file in "${files[@]}"; do
  grep -Fxq "Files tmp/before/$file and tmp/after/$file differ" evidence/paths.txt
  cmp "$file" "tmp/before/$file"
  diff -u --label "a/$file" --label "b/$file" "tmp/before/$file" "tmp/after/$file" >> evidence/frame.patch || test "$?" = 1
done
for edition in before after; do
  ln -s "$PWD/node_modules" "tmp/$edition/node_modules"
  (cd "tmp/$edition" && npm run build)
  sha256sum "tmp/$edition/main.js" >> evidence/builds.txt
done
if cmp -s tmp/before/main.js tmp/after/main.js; then exit 1; fi
# Use the repository installer and add the mock keychain before the first launch.
node_modules/.bin/esbuild tests/e2e/obsidian/locate.ts --bundle --platform=node --outfile=tmp/locate.cjs
node -e 'require("./tmp/locate.cjs").locateObsidian().then(x => require("fs").writeFileSync("tmp/obsidian.json", JSON.stringify(x)))'
export TC819_APP="$(node -p 'require("./tmp/obsidian.json").executable')"
export TC819_LIB="$(node -p 'require("./tmp/obsidian.json").ldLibraryPath')"
export TASKCHUTE_E2E_OBSIDIAN_PATH="$PWD/tmp/obsidian"
printf '%s\n' '#!/bin/bash' 'export LD_LIBRARY_PATH="$TC819_LIB"' 'exec "$TC819_APP" --use-mock-keychain "$@"' > "$TASKCHUTE_E2E_OBSIDIAN_PATH"
chmod +x "$TASKCHUTE_E2E_OBSIDIAN_PATH"
cp .github/tc-819-proof.popout.spec.ts tests/e2e/specs/bots/
spec=specs/bots/tc-819-proof.popout.spec.ts
for edition in before after; do
  export EDITION="$edition" TASKCHUTE_E2E_PLUGIN_DIR="$PWD/tmp/$edition"
  cmd=(npm run test:e2e -- "$spec" --reporter=list)
  list="$("${cmd[@]}" --list)"
  echo "$edition" | tee -a evidence/cases.txt
  echo "$list" | tee -a evidence/cases.txt
  grep -Fxq "Total: 2 tests in 1 file" <<< "$list"
  for mode in same popout; do
    grep -F "bots/tc-819-proof.popout.spec.ts:" <<< "$list" | grep -Fq "› $mode window continuous output"
  done
  status=0
  xvfb-run -a -s "-screen 0 1920x1080x24" "${cmd[@]}" --workers=1 --retries=0 | tee "tmp/$edition.txt" || status=$?
  echo "$edition exit=$status" >> evidence/checks.txt
  grep -E '^  [0-9]+ (passed|failed|skipped|did not run)' "tmp/$edition.txt" >> evidence/checks.txt || result=1
  if [[ "$status" != 0 ]] || ! grep -q '^  2 passed' "tmp/$edition.txt"; then result=1; fi
done
exit "$result"
