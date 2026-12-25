#!/usr/bin/env bash
# Lives on ci/ branches only. PART is <what>-<system>[-<n>]. Windows: Obsidian 1.13.7. macOS: app 1.16.2,
# on installer 1.13.7 unless said otherwise.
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
  npm run test:e2e -- "$@" --reporter=list,./ci-proof/stepReporter.ts 2>&1 | tee "$PROOF/$name.log" || true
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
  export LEV749_APP_ASAR="$from/obsidian-1.16.2.asar"
else
  # Installed for the user of the runner, where the tests look for it.
  cd "$from"
  USERPROFILE="$(cygpath -w "$REAL_HOME")" MSYS_NO_PATHCONV=1 ./Obsidian-1.13.7.exe /S
  cd - > /dev/null
fi
case "$PART" in
  borders-*)
    for installer in 1.15.1 1.14.4 1.14.5 1.15.0 1.13.7; do
      mac_installer "$installer"
      export LEV749_CELL="installer-$installer-app-1.16.2"
      drive "$LEV749_CELL" specs/ci-cause.spec.ts --grep "cause: (nothing|settings)$"
    done
    cut -c1-330 "$PROOF/cause.jsonl"
    ;;
  random-*)
    if [ "$RUNNER_OS" = macOS ]; then mac_installer 1.13.7; fi
    export LEV749_SEED="7530${PART##*-}"
    drive random specs/ci-random.spec.ts
    test -s "$PROOF/random.jsonl"
    ;;
  aimed-*)
    if [ "$RUNNER_OS" = macOS ]; then mac_installer 1.13.7; fi
    LEV749_END_ROUNDS=2 LEV749_START_ROUNDS=1 drive aimed specs/ci-plain.spec.ts --grep plain:
    ;;
  freeze-*)
    if [ "$RUNNER_OS" = macOS ]; then mac_installer 1.13.7; fi
    drive freeze specs/ci-freeze.spec.ts
    if [ "$RUNNER_OS" = macOS ]; then
      mac_installer 1.16.2
      LEV749_APP_ASAR="" LEV749_CELL=replay-1.16.2 drive replay specs/ci-plain.spec.ts --grep replay:
    fi
    ;;
esac
