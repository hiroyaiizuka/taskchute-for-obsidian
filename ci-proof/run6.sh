#!/usr/bin/env bash
# Lives on ci/lev-749-terminal-tabs only. The newest Obsidian app on the Electron of older and
# newer installers: the app updates by itself, Electron only when the installer is run again.
# The workflow has put the app and the installers in $RUNNER_TEMP/obsidian.
set -euo pipefail
NEW=4ed041c7e757ae404f2e50931d2f75b51f23929c
APP=1.16.2
git diff --exit-code --stat "$NEW" HEAD -- src styles.css manifest.json build-number.json esbuild.config.mjs package.json package-lock.json
export LEV749_EVENTS="$PROOF/events.jsonl" TZ=Asia/Tokyo TASKCHUTE_E2E_SKIP_BUILD=1 LEV749_SHA="$NEW"
mkdir -p "$PROOF/shots"
npm run build > "$PROOF/build.log" 2>&1
from="$RUNNER_TEMP/obsidian"
gunzip -k "$from/obsidian-$APP.asar.gz"
if [ "$RUNNER_OS" = Linux ]; then
  screen=(xvfb-run -a)
  installers=(1.13.7 1.16.2 1.14.4 1.12.7 1.11.7)
else
  screen=(env)
  installers=(1.13.7 1.16.2)
fi
for installer in "${installers[@]}"; do
  export LEV749_CELL="installer-$installer-app-$APP"
  if [ "$installer" = "$APP" ]; then export LEV749_APP_ASAR=""; else export LEV749_APP_ASAR="$from/obsidian-$APP.asar"; fi
  export TASKCHUTE_E2E_OBSIDIAN_VERSION="$installer"
  if [ "$RUNNER_OS" = macOS ]; then
    place="$RUNNER_TEMP/installer-$installer"
    mkdir -p "$place"
    hdiutil attach -nobrowse -mountpoint "$place/image" "$from/Obsidian-$installer.dmg"
    cp -R "$place/image/Obsidian.app" "$place/"
    export TASKCHUTE_E2E_OBSIDIAN_PATH="$place/Obsidian.app/Contents/MacOS/Obsidian"
  fi
  echo "::group::$LEV749_CELL"
  "${screen[@]}" npm run test:e2e -- specs/ci-cause.spec.ts --reporter=list,./ci-proof/stepReporter.ts 2>&1 | tee "$PROOF/$LEV749_CELL.log" || true
  if [ "$installer" = 1.13.7 ] || [ "$installer" = 1.16.2 ]; then
    "${screen[@]}" npm run test:e2e -- specs/ci-consequence.spec.ts --grep "the end of an answer|a question|parts of an answer|first answer" --reporter=list,./ci-proof/stepReporter.ts 2>&1 | tee "$PROOF/$LEV749_CELL-consequence.log" || true
  fi
  echo "::endgroup::"
done
cut -c1-330 "$PROOF/cause.jsonl"
