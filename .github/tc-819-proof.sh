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
  cp .github/tc-819-proof.popout.spec.ts "tmp/$EDITION/tests/e2e/specs/bots/"
  routes=()
  for end in natural middle right middle-confirm right-confirm; do
    for typing in middle right; do
      for moment in early settled; do routes+=("$end-$typing-$moment"); done
    done
  done
  count=${#routes[@]}
  test "$count" = 20
  cmd=(npm --prefix "tmp/$EDITION" run test:e2e -- specs/bots/tc-819-proof.popout.spec.ts --reporter=list)
  list="$("${cmd[@]}" --list)"
  echo "$EDITION" | tee -a evidence/cases.txt evidence/checks.txt
  echo "$list" | tee -a evidence/cases.txt
  grep -Fxq "Total: $count tests in 1 file" <<< "$list"
  for route in "${routes[@]}"; do
    grep -Eq "bots/tc-819-proof[.]popout[.]spec[.]ts:[0-9]+:[0-9]+ › Bot terminal focus ${route}$" <<< "$list"
  done
  status=0
  xvfb-run -a -s "-screen 0 3360x1080x24" "${cmd[@]}" --workers=1 --retries=0 > "tmp/$EDITION.txt" 2>&1 || status=$?
  echo "$EDITION exit=$status (before expects input diverted to A after the list updates)" >> evidence/checks.txt
  grep -E '^  (✓|✘|[0-9]+ (passed|failed|skipped|did not run))' "tmp/$EDITION.txt" >> evidence/checks.txt || result=1
  grep -E '(^    (Error: (expect|locator|page)|Test timeout|TimeoutError: locator)|^    (Expected: (true|false|[0-9])|Received: (true|false|[0-9]))|^ +> [0-9]+ )' "tmp/$EDITION.txt" | cut -c1-140 >> evidence/checks.txt || true
  test "$status" = 0 || result=1
  grep -q "^  $count passed" "tmp/$EDITION.txt" || result=1
done
exit "$result"
