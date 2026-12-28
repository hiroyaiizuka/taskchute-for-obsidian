set -euo pipefail
export USERPROFILE="$HOME"
node -e 'const h = require("os").homedir(); if (h !== process.env.HOME || h === process.argv[1]) process.exit(1)' "$1"
result=0
for edition in before after; do
  ln -s "$PWD/node_modules" "tmp/$edition/node_modules"
  (cd "tmp/$edition" && npm run build)
  sha256sum "tmp/$edition/main.js" >> evidence/builds.txt
done
# Use the repository installer and add the mock keychain before the first launch.
node_modules/.bin/esbuild tests/e2e/obsidian/locate.ts --bundle --platform=node --outfile=tmp/locate.cjs
node -e 'require("./tmp/locate.cjs").locateObsidian().then(x => require("fs").writeFileSync("tmp/obsidian.json", JSON.stringify(x)))'
export TC819_APP="$(node -p 'require("./tmp/obsidian.json").executable')"
export TC819_LIB="$(node -p 'require("./tmp/obsidian.json").ldLibraryPath')"
export TASKCHUTE_E2E_OBSIDIAN_PATH="$PWD/tmp/obsidian"
printf '%s\n' '#!/bin/bash' 'export LD_LIBRARY_PATH="$TC819_LIB"' 'exec "$TC819_APP" --use-mock-keychain "$@"' > "$TASKCHUTE_E2E_OBSIDIAN_PATH"
chmod +x "$TASKCHUTE_E2E_OBSIDIAN_PATH"

selected() {
  local label=$1 spec=$2 list status=0
  list="$(npm run test:e2e -- "$spec" --list --reporter=list)" || exit 1
  echo "$label $spec" | tee -a evidence/checks.txt
  echo "$list" | tee -a evidence/cases.txt
  grep -Fq "$(basename "$spec"):" <<< "$list" || exit 1
  grep -Fxq 'Total: 1 test in 1 file' <<< "$list" || exit 1
  xvfb-run -a -s "-screen 0 1920x1080x24" npm run test:e2e -- "$spec" --reporter=list --workers=1 --retries=0 2>&1 | tee "tmp/$label.txt" || status=$?
  echo "$label exit=$status" | tee -a evidence/checks.txt
  grep -E '^  [0-9]+ (passed|failed|skipped|did not run)|^    Test timeout|waiting for locator.*New chat|^    > [0-9]+ \||chat-density.spec.ts:[0-9]+:[0-9]+' "tmp/$label.txt" >> evidence/checks.txt || result=1
  if [ "$status" != 0 ] || ! grep -q '^  1 passed' "tmp/$label.txt"; then result=1; fi
}

spec=specs/bots/chat-density.spec.ts
for edition in before after; do
  cmp "tmp/$edition/tests/e2e/$spec" "tests/e2e/$spec"
  export TASKCHUTE_E2E_PLUGIN_DIR="$PWD/tmp/$edition"
  selected "$edition" "$spec"
done

if grep -q '^  1 passed' tmp/before.txt && grep -q '^  1 failed' tmp/after.txt &&
   grep -q 'chat-density.spec.ts:39:' tmp/after.txt && grep -q 'waiting for locator.*New chat.*exact: true' tmp/after.txt; then
  node <<'JS'
const fs = require("node:fs")
const dir = "tests/e2e/specs/bots/"
const source = fs.readFileSync(dir + "chat-density.spec.ts", "utf8")
const click = '  await tabs.getByRole("button", { name: "New chat", exact: true }).click()'
if (source.split("\n")[38] !== click) throw Error("Unexpected original click")
const replacement = [
  '  const add = tabs.getByRole("button", { name: "New chat or terminal", exact: true })',
  '  await expect(add).toBeVisible()',
  '  await expect(tabs.getByRole("button", { name: "New chat", exact: true })).toHaveCount(0)',
  '  const record = (data: object) => require("node:fs").appendFileSync("evidence/density.jsonl", JSON.stringify(data) + "\\n")',
  '  record({ plus: await add.getAttribute("aria-label"), font: await tabs.locator(".ai-chat__tab-name").evaluate(el => getComputedStyle(el).fontSize) })',
  '  await add.click()',
  '  const choice = page.locator(".menu .menu-item", { hasText: "Claude" })',
  '  record({ menu: await page.locator(".menu .menu-item").allInnerTexts() })',
  '  await page.locator(".menu").screenshot({ path: "evidence/menu.png" })',
  '  await choice.click()',
].join("\n")
const observed = source.replace(click, replacement).trimEnd().slice(0, -2) +
  '  record({ tabs: await tabs.getByRole("tab").count(), reply: await view.locator(".ai-chat__reply").innerText() })\n' +
  '  await view.screenshot({ path: "evidence/returned.png" })\n})\n'
fs.writeFileSync(dir + "tc-819-proof.control.spec.ts", observed, { flag: "wx" })
JS
  selected control specs/bots/tc-819-proof.control.spec.ts
else
  echo 'Control not reached: original results did not isolate the old button' >> evidence/checks.txt
fi
cp .github/tc-819-proof.popout.spec.ts tests/e2e/specs/bots/
selected popout specs/bots/tc-819-proof.popout.spec.ts
exit "$result"
