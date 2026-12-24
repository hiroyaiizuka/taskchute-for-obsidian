set -euo pipefail
umask 077
d=$(dirname "$HOME")
scope="$1"
test "$(uname -sm)" = "Linux x86_64"
test "$PWD" = "$d/w"
test -z "$(command -v claude agy codex cursor-agent || true)"
node -e 'const os = require("node:os"); if (!/^\/tmp\/ag\.[A-Za-z0-9]+\/h$/.test(os.homedir()) || os.homedir() !== process.env.HOME || os.tmpdir() !== process.env.TMPDIR) process.exit(1)'
npm ci --no-fund --no-audit --ignore-scripts > "$d/npm.log" 2>&1
case "$scope" in *_*) node "$d/variant.cjs" "${scope##*_}" ;; esac
npm run build > "$d/build.log" 2>&1
download() {
  curl --fail --silent --show-error --location --retry 3 "$1" -o "$2"
  printf '%s  %s\n' "$3" "$2" | sha256sum -c - > /dev/null
}
download https://github.com/obsidianmd/obsidian-releases/releases/download/v1.13.7/Obsidian-1.13.7.AppImage "$d/app" e0d8e0a611624de8c9c7dcd8a9e648279fb0a0d552faa1312b7e4f3a5fa72663
chmod +x "$d/app"
(cd "$d" && ./app --appimage-extract) > "$d/extract.log" 2>&1
test -x "$d/squashfs-root/obsidian"
printf '%s\n' '#!/bin/bash' 'set -eu' 'd=$(dirname "$0")' '[[ "$*" == *"--user-data-dir=$d/w/e2e-results/"* ]] || exit 2' 'exec "$d/squashfs-root/obsidian" --use-mock-keychain "$@"' > "$d/launch"
chmod +x "$d/launch"
export TASKCHUTE_E2E_OBSIDIAN_PATH="$d/launch" TASKCHUTE_E2E_SKIP_BUILD=1
export PLAYWRIGHT_JSON_OUTPUT_FILE="$d/results.json"
export IMAGES="$d/images" BUNDLES="$d/bundles"
mkdir -p "$IMAGES" "$BUNDLES"/{older,released,candidate}
root="https://github.com/hiroyaiizuka/taskchute-for-obsidian/releases/download"
release() {
  download "$root/$1/main.js" "$BUNDLES/$2/main.js" "$3"
  download "$root/$1/manifest.json" "$BUNDLES/$2/manifest.json" "$4"
  download "$root/$1/styles.css" "$BUNDLES/$2/styles.css" "$5"
}
release 3.1.3 older 96321670e9535e7eed809c006e964fcda91022e0e4b0511347616cd60b103965 44e6b93fc9eb4fe326ba81a48b08045539311174a34ee45fc4789bb3477b5949 e2b582da4b6e0bfae695fa0e46151b5ddcbff8f77a2971d666b9c714d70211d3
release 3.1.4 released 17571ebbc171d672e4f8a69f98b65807723d07b3d20d6104b34511141e95101f 47deb81eed7afd21b7d9b28fe8d33a75bba331bfda8af5669a4b50a2e53c8563 b21bc32341fc694beceeba033fb17fb65a4861076bc6ca8394304c8eefa3894e
cp main.js manifest.json styles.css "$BUNDLES/candidate/"
builds=
case "$scope" in
  screen-mix*) builds="nowait closed" ;;
  behind-five-loop*) builds="looprest" ;;
  behind-five-*) builds="late sealed timed" ;;
  screen-five-loopall*) builds="nowait looprest sealed" ;;
  *-five-loop*) builds="nowait looprest" ;;
  *-five-seal*) builds="nowait sealed" ;;
  *-five-*) builds="nowait late timed skip" ;;
esac
case "$builds" in ?*)
  grep -m 1 'model name' /proc/cpuinfo
  cp -a src "$d/whole"
  for v in $builds; do
    cp -a "$d/whole/." src/
    node "$d/variant.cjs" "$v"
    npm run build > "$d/build-$v.log" 2>&1
    mkdir -p "$BUNDLES/$v"
    cp main.js manifest.json styles.css "$BUNDLES/$v/"
    echo "$v main.js $(sha256sum < main.js | cut -d' ' -f1)"
  done
  ;;
esac
echo "Candidate main.js $(sha256sum < main.js | cut -d' ' -f1)"
cp "$d/updatelib.ts" tests/e2e/helpers/updatelib.ts
spec="${scope%%-*}"
export ARM="${scope#*-}"
case "$scope" in behind-*) export COMPARED="candidate $builds" ;; *) export COMPARED="$builds" ;; esac
cp "$d/$spec.spec.ts" "tests/e2e/specs/update-$spec.spec.ts"
echo "Running $scope on an isolated X display"
rc=0
xvfb-run -a npm run test:e2e -- "update-$spec.spec.ts" --reporter=list,json > "$d/run.log" 2>&1 || rc=$?
grep -E '^(CHECK |[[:space:]]*[0-9]+ (passed|failed|skipped|flaky|did not run))' "$d/run.log" || true
node "$d/digest.cjs" build "$d/results.json" "$scope" "$d/run.log" "$d/digest.txt" || rc=1
if grep -qE 'obsidian\[[0-9]+\].*(trap|segfault)' <(sudo dmesg); then
  sudo dmesg > "$d/crashes.txt"
  version=$(strings -n 8 "$d/squashfs-root/obsidian" | grep -oE 'Electron/[0-9]+\.[0-9]+\.[0-9]+' | head -n 1 | cut -d/ -f2 || true)
  echo "Electron $version"
  mkdir -p "$d/symbols"
  if curl --fail --silent --show-error --location "https://github.com/electron/electron/releases/download/v$version/electron-v$version-linux-x64-symbols.zip" -o "$d/symbols.zip" \
    && unzip -q "$d/symbols.zip" -d "$d/symbols"; then
    python3 -I "$d/symbols.py" "$d/crashes.txt" "$d/squashfs-root/obsidian" "$d/symbols" 2>&1 | tee "$d/symbols.txt" || true
  fi
fi
exit "$rc"
