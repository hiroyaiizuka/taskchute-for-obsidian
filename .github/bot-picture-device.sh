#!/usr/bin/env bash
set -euo pipefail

# Runs the device check of the Bot chats in a real Obsidian (Linux).
# Every version is built from its own commit, checked against that commit byte
# for byte, and handed to one and the same test tree, that of the product.

root="$PWD"
work="$HOME"
evidence="$root/evidence"
mkdir -p "$evidence"
stage="init"
finish() {
  code=$?
  echo "stage=$stage exit=$code" | tee -a "$evidence/result.txt"
  exit "$code"
}
trap finish EXIT

stage="isolation"
test "$(id -u)" -ne 0
node "$root/.github/bot-picture-check.mjs" isolation

stage="obsidian"
version="1.13.7"
export TASKCHUTE_E2E_CACHE="$work/cache"
app="$TASKCHUTE_E2E_CACHE/obsidian-$version"
mkdir -p "$app"
image="$work/Obsidian-$version.AppImage"
wget -q --tries=3 "https://github.com/obsidianmd/obsidian-releases/releases/download/v$version/Obsidian-$version.AppImage" -O "$image"
echo "e0d8e0a611624de8c9c7dcd8a9e648279fb0a0d552faa1312b7e4f3a5fa72663  $image" | sha256sum -c -
chmod 0755 "$image"
(cd "$app" && "$image" --appimage-extract >/dev/null)

# extract <sha> <dir>: the commit, checked byte for byte.
extract() {
  local index="$work/index-$1"
  test "$(git rev-parse --verify "$1^{commit}")" = "$1"
  mkdir -p "$2"
  GIT_INDEX_FILE="$index" git read-tree "$1"
  GIT_INDEX_FILE="$index" git checkout-index --all --prefix="$2/"
  GIT_INDEX_FILE="$index" git --git-dir="$root/.git" --work-tree="$2" diff --quiet --exit-code "$1"
}

# build <name> <sha>: main.js, manifest.json and styles.css of that commit.
build() {
  local dir="$work/$1"
  stage="build-$1"
  extract "$2" "$dir"
  if [ "$1" = product ]; then
    (cd "$dir" && npm ci --ignore-scripts --no-audit --no-fund >"$work/npm.log")
  else
    cmp "$work/product/package-lock.json" "$dir/package-lock.json"
    ln -s "$work/product/node_modules" "$dir/node_modules"
  fi
  (cd "$dir" && npm run build >"$work/build-$1.log")
  mkdir -p "$work/built/$1"
  cp "$dir/main.js" "$dir/manifest.json" "$dir/styles.css" "$work/built/$1/"
  echo "$1 commit=$2 tree=$(git rev-parse "$2^{tree}") main.js=$(sha256sum "$dir/main.js" | cut -d' ' -f1)" | tee -a "$evidence/versions.txt"
}

echo "verification commit=$(git rev-parse HEAD)" | tee -a "$evidence/versions.txt"
build product "$PRODUCT_SHA"
build baseline "$BASE_SHA"
stage=overlay
tree="$work/product"
mkdir -p "$tree/tests/e2e/specs/bot-picture"
cp "$root/tests/e2e/helpers/botPicture.ts" "$tree/tests/e2e/helpers/"
cp "$root"/tests/e2e/specs/bot-picture/*.spec.ts "$tree/tests/e2e/specs/bot-picture/"
cd "$tree"
./node_modules/.bin/tsc -p tests/e2e/tsconfig.json --noEmit
case "$JOB_KIND" in
  picture) total=3 ;;
  layout) total=6 ;;
  *) exit 2 ;;
esac
export PLAYWRIGHT_HTML_OPEN=never
failed=0
for build in baseline product; do
  stage="run-$build-$JOB_KIND"
  if [ "$JOB_KIND" = picture ] && [ "$build" = product ]; then total=4; fi
  dir="$evidence/$build"
  mkdir -p "$dir/shots"
  export TASKCHUTE_E2E_PLUGIN_DIR="$work/built/$build" DEVICE_EVIDENCE="$dir" DEVICE_BUILD="$build"
  export PLAYWRIGHT_JSON_OUTPUT_NAME="$dir/playwright.json"
  xvfb-run -a -s "-screen 0 1920x1080x24" npm run test:e2e -- "specs/bot-picture/$JOB_KIND.spec.ts" --workers=1 --retries=0 --reporter=list,json 2>&1 | tee "$dir/run.txt" || failed=1
  node "$root/.github/bot-picture-check.mjs" collect "$tree/e2e-results/output" "$dir" "$total" || failed=1
done
exit "$failed"
