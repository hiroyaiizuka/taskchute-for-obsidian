# Runs one job's turns in an Obsidian of their own: run-e2e.sh <linux|macos>
# Called with an emptied environment, a home folder of its own, and the
# checked-out product in $PWD (see the workflow).
set -euo pipefail
umask 077
d=$(dirname "$HOME")
os="$1"
test "$PWD" = "$d/w"
test -z "$(command -v claude agy codex cursor-agent || true)"
node -e 'const os = require("node:os"); if (!/^(\/private)?\/tmp\/ag\.[A-Za-z0-9]+\/h$/.test(os.homedir()) || os.homedir() !== process.env.HOME || os.homedir() === os.userInfo().homedir || os.tmpdir() !== process.env.TMPDIR) process.exit(1)'

sha256() { if command -v sha256sum > /dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }
download() {
  curl --fail --silent --show-error --location --retry 3 "$1" -o "$2"
  test "$(sha256 "$2")" = "$3" || { echo "Not the expected file: $1"; exit 1; }
}

npm ci --no-fund --no-audit --ignore-scripts > "$d/npm.log" 2>&1

# The two compared versions were built once, by the build job.
export BUNDLES="$d/bundles" IMAGES="$d/images"
mkdir -p "$BUNDLES/old" "$IMAGES"
for v in current closed; do echo "$v main.js $(sha256 "$BUNDLES/$v/main.js")"; done
test "$(sha256 "$BUNDLES/current/main.js")" != "$(sha256 "$BUNDLES/closed/main.js")"
release="https://github.com/hiroyaiizuka/taskchute-for-obsidian/releases/download/3.1.12"
download "$release/main.js" "$BUNDLES/old/main.js" 9bd0833f24360fd152f1169a5c1786e1cf0493d37593386542c1a622e69f2e74
download "$release/manifest.json" "$BUNDLES/old/manifest.json" bf3a44bf83ed91f588917f80dbe4aa492d4a0fd97030f6f63adeeee3fa38283a
download "$release/styles.css" "$BUNDLES/old/styles.css" de64b54567a8ddf5cc42a83451a450f24c6f9156e30dae73295a8155e5e4a21c

obsidian="https://github.com/obsidianmd/obsidian-releases/releases/download/v1.13.7"
if [ "$os" = linux ]; then
  test "$(uname -sm)" = "Linux x86_64"
  grep -m 1 'model name' /proc/cpuinfo | sed 's/^model name[^:]*: //' > "$d/host.txt"
  download "$obsidian/Obsidian-1.13.7.AppImage" "$d/app" e0d8e0a611624de8c9c7dcd8a9e648279fb0a0d552faa1312b7e4f3a5fa72663
  chmod +x "$d/app"
  (cd "$d" && ./app --appimage-extract) > "$d/extract.log" 2>&1
  # Only this run's config folders, and never the runner's keyring.
  printf '%s\n' '#!/bin/bash' 'set -eu' 'd=$(dirname "$0")' '[[ "$*" == *"--user-data-dir=$d/w/e2e-results/"* ]] || exit 2' 'exec "$d/squashfs-root/obsidian" --use-mock-keychain "$@"' > "$d/launch"
  chmod +x "$d/launch"
  export TASKCHUTE_E2E_OBSIDIAN_PATH="$d/launch"
  display="xvfb-run -a"
else
  test "$(uname -s)" = Darwin
  sysctl -n machdep.cpu.brand_string > "$d/host.txt"
  # tests/e2e/obsidian/locate.ts finds it here, and launch.ts passes --use-mock-keychain.
  test ! -e /Applications/Obsidian.app
  download "$obsidian/Obsidian-1.13.7.dmg" "$d/app.dmg" 05daa54f5e1a4458f75da29f8faaa17e8e37ae16998432537f674c626db99bce
  hdiutil attach -nobrowse -readonly -mountpoint "$d/dmg" "$d/app.dmg" > "$d/extract.log" 2>&1
  cp -R "$d/dmg/Obsidian.app" /Applications/
  hdiutil detach "$d/dmg" >> "$d/extract.log" 2>&1 || true
  display=
fi

cp "$d/update-crash.spec.ts" tests/e2e/specs/update-crash.spec.ts
export TASKCHUTE_E2E_SKIP_BUILD=1
echo "Turns: $TURNS, and $FORCED with the page killed on purpose"
# Ends by itself before the step's time limit, so that every finished turn is reported.
rc=0
$display npm run test:e2e -- update-crash.spec.ts --reporter=list --global-timeout=5400000 > "$d/run.log" 2>&1 || rc=$?
echo "Playwright ended with $rc"
# A turn that failed is judged from its records. Only a job in which none ran fails here, to be run again.
grep -qE '^CHECK [0-9]+ [a-z]+ CLICK ' "$d/run.log" || { tail -n 40 "$d/run.log"; exit 1; }
