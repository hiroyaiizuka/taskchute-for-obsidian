#!/usr/bin/env bash
set -euo pipefail
root=$PWD
tools="$root/.github/tc263"
export TC_EVIDENCE="$root/evidence"
mkdir "$TC_EVIDENCE"
test "$(uname -s)" = Linux
test "$(id -u)" -ne 0
node -e 'const os=require("os"); if(os.homedir()!==process.env.HOME || os.homedir()===os.userInfo().homedir || Object.keys(process.env).some(k=>/KEY|TOKEN|SECRET|PASSWORD/i.test(k))) process.exit(1)'
sha=$PRODUCT_SHA
if [ "$GROUP" = control ] || [ "$GROUP" = exit-control ] || [ "$GROUP" = close-control ]; then sha=544e72b6048daca4358503d63ee728696bb3a4cc; fi
test "$(git rev-parse --verify "$sha^{commit}")" = "$sha"
git rev-parse HEAD "$sha" "$sha^{tree}" > "$TC_EVIDENCE/versions.txt"
echo "group=$GROUP obsidian=1.13.7" >> "$TC_EVIDENCE/versions.txt"
export TASKCHUTE_E2E_CACHE="$HOME/cache"
export TASKCHUTE_E2E_OBSIDIAN_VERSION=1.13.7
export TASKCHUTE_E2E_PLUGIN_DIR="$HOME/subject"
mkdir "$HOME/subject"
git archive "$sha" | tar -x -C "$HOME/subject"
cd "$HOME/subject"
npm ci --ignore-scripts --no-audit --no-fund > "$HOME/install.log" 2>&1
npm run build > "$HOME/build.log" 2>&1
sha256sum main.js styles.css manifest.json > "$TC_EVIDENCE/build.txt"
bash "$tools/launch.sh" pristine
node "$tools/stage.cjs" "$PWD"
bash "$tools/launch.sh" list
dir="$TASKCHUTE_E2E_CACHE/obsidian-1.13.7"
mkdir -p "$dir"
curl -fsSL --retry 2 https://github.com/obsidianmd/obsidian-releases/releases/download/v1.13.7/Obsidian-1.13.7.AppImage -o "$HOME/app"
echo "e0d8e0a611624de8c9c7dcd8a9e648279fb0a0d552faa1312b7e4f3a5fa72663  $HOME/app" | sha256sum -c - >/dev/null
chmod 700 "$HOME/app"
(cd "$dir" && "$HOME/app" --appimage-extract >/dev/null)
test -x "$dir/squashfs-root/obsidian"
code=0
xvfb-run -a -s "-screen 0 1600x1000x24" bash "$tools/launch.sh" run || code=$?
if [ "$GROUP" = images ]; then
  node "$tools/guard.cjs" --dom "$HOME/image-text"
  echo verified > "$TC_EVIDENCE/dom-check.txt"
fi
exit "$code"
