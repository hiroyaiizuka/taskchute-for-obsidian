#!/usr/bin/env bash
set -euo pipefail
old=caf848451766a9d91842177575084542eb160657
case "$VERSION" in
  before) target=af9847b36f3d873338f0fadc34cd9009faada35a ;;
  after) target=0c3ca2a4081fb92234987360d7f519320d894fd4 ;;
  *) exit 1 ;;
esac
node -e 'if (require("os").homedir() !== process.env.HOME || !process.env.HOME.startsWith("/tmp/")) process.exit(1)'
echo "Obsidian 1.13.7 $VERSION $old -> $target" | tee tc554-upgrade/builds.txt
npm ci --ignore-scripts --no-audit --no-fund
for sha in "$old" "$target"; do
  mkdir "$HOME/$sha"
  git archive "$sha" | tar -x -C "$HOME/$sha"
  ln -s "$PWD/node_modules" "$HOME/$sha/node_modules"
  if [[ "$sha" == "$target" && "$VERSION" == after ]]; then node .github/tc554-upgrade-probe.cjs "$HOME/$sha"; fi
  (cd "$HOME/$sha" && npm run build)
  sha256sum "$HOME/$sha/main.js" | tee -a tc554-upgrade/builds.txt
done
export TASKCHUTE_E2E_PLUGIN_DIR="$HOME/$old"
export TC554_UPGRADE_TARGET="$HOME/$target"
export TASKCHUTE_E2E_CACHE="$HOME/cache"
dir="$TASKCHUTE_E2E_CACHE/obsidian-1.13.7"
mkdir -p "$dir"
curl -fsSL --retry 2 https://github.com/obsidianmd/obsidian-releases/releases/download/v1.13.7/Obsidian-1.13.7.AppImage -o "$HOME/app"
echo "e0d8e0a611624de8c9c7dcd8a9e648279fb0a0d552faa1312b7e4f3a5fa72663  $HOME/app" | sha256sum -c -
chmod 700 "$HOME/app"
(cd "$dir" && "$HOME/app" --appimage-extract >/dev/null)
spec=specs/today/tc554-upgrade.spec.ts
test -s "tests/e2e/$spec"
npm run test:e2e -- "$spec" --list | tee tc554-upgrade/list.txt
grep -q 'Total: 1 test in 1 file' tc554-upgrade/list.txt
xvfb-run -a -s "-screen 0 1600x1000x24" bash -eu -c '
  ffmpeg -nostdin -loglevel error -f x11grab -framerate 10 -video_size 1600x1000 -i "$DISPLAY" -an -c:v libx264 -pix_fmt yuv420p -preset ultrafast -threads 2 tc554-upgrade/operation.mp4 &
  capture=$!
  finish() {
    kill -INT "$capture"
    wait "$capture" || test "$?" = 255
    test -s tc554-upgrade/operation.mp4
  }
  trap finish EXIT
  npm run test:e2e -- "$1" --retries=0 --reporter=list
' bash "$spec" | tee tc554-upgrade/run.txt
grep -q '1 passed' tc554-upgrade/run.txt
