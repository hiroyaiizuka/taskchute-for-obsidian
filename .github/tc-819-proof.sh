set -euo pipefail
export USERPROFILE="$HOME"
node -e 'const h = require("os").homedir(); if (h !== process.env.HOME || h === process.argv[1]) process.exit(1)' "$1"
ln -s "$PWD/node_modules" tmp/before/node_modules
(cd tmp/before && npm run build)
sha256sum tmp/before/main.js > evidence/builds.txt
grep -q '^60bae3546cf5905b6d76aa834ff61f71f022a971e98eaa92f139fd6a7f041109 ' evidence/builds.txt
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
export EDITION=before TASKCHUTE_E2E_PLUGIN_DIR="$PWD/tmp/before"
cmd=(npm run test:e2e -- "$spec" --reporter=list)
list="$("${cmd[@]}" --list)"
echo "$list" | tee evidence/cases.txt
grep -Fxq "Total: 3 tests in 1 file" <<< "$list"
for route in center right hidden; do
  grep -Eq "bots/tc-819-proof[.]popout[.]spec[.]ts:[0-9]+:[0-9]+ › main terminal via tab menu ${route}$" <<< "$list"
done
status=0
xvfb-run -a -s "-screen 0 1920x1080x24" "${cmd[@]}" --workers=1 --retries=0 > tmp/before.txt 2>&1 || status=$?
echo "before exit=$status" > evidence/checks.txt
grep -Eo '^  [0-9]+ (passed|failed|skipped|did not run)' tmp/before.txt | tee -a evidence/checks.txt
grep -Eo 'main terminal via tab menu (center|right|hidden)|tc-819-proof[.]popout[.]spec[.]ts:[0-9]+:[0-9]+' tmp/before.txt >> evidence/checks.txt || true
test "$status" = 0 && grep -q '^  3 passed' tmp/before.txt
