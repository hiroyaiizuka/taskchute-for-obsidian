#!/usr/bin/env bash
set -euo pipefail
root=$PWD
tools="$root/.github/tc554-goals"
test "$(uname -s)" = Linux
test "$(id -u)" -ne 0
node -e 'const os=require("os"); if(os.homedir()!==process.env.HOME || os.homedir()===os.userInfo().homedir || Object.keys(process.env).some(k=>/KEY|TOKEN|SECRET|PASSWORD/i.test(k))) process.exit(1)'
case "$VERSION" in
  development) sha=544e72b6048daca4358503d63ee728696bb3a4cc ;;
  combined) sha=65a8d305ee32a1ef2b82d641dbecd48fbf183026 ;;
  candidate) sha=c86c8ce90b5c65abb8fea86fc4a96f6f8123cac9 ;;
  *) exit 1 ;;
esac
test "$(git rev-parse --verify "$sha^{commit}")" = "$sha"
export SUBJECT="$sha" TC_ROOT="$root" TASKCHUTE_E2E_CACHE="$HOME/cache" TASKCHUTE_E2E_OBSIDIAN_VERSION=1.13.7
export TASKCHUTE_E2E_PLUGIN_DIR="$HOME/subject"
mkdir "$HOME/subject" "$root/evidence"
git archive "$sha" | tar -x -C "$HOME/subject"
cd "$HOME/subject"
npm ci --ignore-scripts --no-audit --no-fund > "$HOME/install.log"
npm run build > "$HOME/build.log"
sha256sum main.js styles.css manifest.json
spec=tests/e2e/specs/settings/turn-on-goals.spec.ts
if [ "$READER" = corrected ]; then
  cp "$root/$spec" "$spec"
else
  test "$READER" = original
fi
node "$tools/stage.cjs" "$PWD"
dir="$TASKCHUTE_E2E_CACHE/obsidian-1.13.7"
mkdir -p "$dir"
curl -fsSL --retry 2 https://github.com/obsidianmd/obsidian-releases/releases/download/v1.13.7/Obsidian-1.13.7.AppImage -o "$HOME/app"
echo "e0d8e0a611624de8c9c7dcd8a9e648279fb0a0d552faa1312b7e4f3a5fa72663  $HOME/app" | sha256sum -c - >/dev/null
chmod 700 "$HOME/app"
(cd "$dir" && "$HOME/app" --appimage-extract >/dev/null)
test -x "$dir/squashfs-root/obsidian"
code=0
export PLAYWRIGHT_JSON_OUTPUT_FILE="$HOME/result.json"
xvfb-run -a -s "-screen 0 1600x1000x24" npm run test:e2e -- specs/settings/turn-on-goals.spec.ts \
  --workers=1 --retries=0 --repeat-each=3 --reporter=json >"$HOME/run.log" 2>&1 || code=$?
node "$tools/check.cjs" judge "$code"
