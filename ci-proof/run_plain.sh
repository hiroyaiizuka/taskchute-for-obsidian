#!/usr/bin/env bash
# Lives on ci/lev-749-terminal-tabs only. The settings closed as a user does, with nothing that keeps
# the window busy. Windows: 1.13.7. macOS: installer 1.13.7 with app 1.16.2.
set -euo pipefail
NEW=4ed041c7e757ae404f2e50931d2f75b51f23929c
git diff --exit-code --stat "$NEW" HEAD -- src styles.css manifest.json build-number.json esbuild.config.mjs package.json package-lock.json
export LEV749_EVENTS="$PROOF/events.jsonl" TZ=Asia/Tokyo TASKCHUTE_E2E_SKIP_BUILD=1 LEV749_SHA="$NEW" LEV749_CELL="$PART"
mkdir -p "$PROOF/shots"
npm run build > "$PROOF/build.log" 2>&1
from="$RUNNER_TEMP/obsidian"
drive() { # name, playwright arguments
  local name=$1
  shift
  npm run test:e2e -- specs/ci-plain.spec.ts "$@" --reporter=list,./ci-proof/stepReporter.ts 2>&1 | tee "$PROOF/$name.log" || true
}
mac_installer() { # version
  local place="$RUNNER_TEMP/installer-$1"
  mkdir -p "$place"
  hdiutil attach -nobrowse -mountpoint "$place/image" "$from/Obsidian-$1.dmg"
  cp -R "$place/image/Obsidian.app" "$place/"
  export TASKCHUTE_E2E_OBSIDIAN_PATH="$place/Obsidian.app/Contents/MacOS/Obsidian" TASKCHUTE_E2E_OBSIDIAN_VERSION="$1"
}
if [ "$RUNNER_OS" = macOS ]; then
  gunzip -k "$from/obsidian-1.16.2.asar.gz"
  if [ "$PART" = plain-macos-1 ]; then
    mac_installer 1.16.2
    LEV749_APP_ASAR="" LEV749_CELL=replay-1.16.2 drive replay --grep replay:
  fi
  mac_installer 1.13.7
  export LEV749_APP_ASAR="$from/obsidian-1.16.2.asar"
else
  # Installed for the user of the runner, where the tests look for it.
  cd "$from"
  USERPROFILE="$(cygpath -w "$REAL_HOME")" MSYS_NO_PATHCONV=1 ./Obsidian-1.13.7.exe /S
  cd - > /dev/null
fi
drive plain --grep plain:
