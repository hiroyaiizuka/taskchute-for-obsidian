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
node "$root/.github/tc281-check.mjs" isolation

stage="obsidian"
version="1.13.7"
export TASKCHUTE_E2E_CACHE="$work/cache"
app="$TASKCHUTE_E2E_CACHE/obsidian-$version"
mkdir -p "$app"
image="$work/Obsidian-$version.AppImage"
curl -fsSL --retry 3 "https://github.com/obsidianmd/obsidian-releases/releases/download/v$version/Obsidian-$version.AppImage" -o "$image"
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
built=product
case "$JOB_KIND" in
  layout-*) specs=(specs/tc281/layout.spec.ts --grep "${JOB_KIND#layout-}-") ;;
  probe-*) export TC281_PROBE="$JOB_KIND"; specs=(specs/tc281/probe.spec.ts) ;;
  product) specs=(specs/tc281/recovery.spec.ts) ;;
  baseline) build baseline "$BASE_SHA"; built=baseline; specs=(specs/tc281/recovery.spec.ts --grep 'TC281 (a|e) ') ;;
  existing|existing-base)
    if [ "$JOB_KIND" = existing-base ]; then build baseline "$BASE_SHA"; built=baseline; fi
    specs=(specs/bots/ specs/ai-pane/keep-waiting-messages.spec.ts specs/ai-pane/chat-with-ai.spec.ts) ;;
  *) exit 2 ;;
esac
stage=overlay
tree="$work/product"
mkdir -p "$tree/tests/e2e/specs/tc281" "$evidence/shots"
cp "$root/tests/e2e/helpers/tc281.ts" "$tree/tests/e2e/helpers/"
cp "$root"/tests/e2e/specs/tc281/*.spec.ts "$tree/tests/e2e/specs/tc281/"
(cd "$tree" && ./node_modules/.bin/tsc -p tests/e2e/tsconfig.json --noEmit)

stage="run-$JOB_KIND"
export TASKCHUTE_E2E_PLUGIN_DIR="$work/built/$built" TC281_EVIDENCE="$evidence"
export PLAYWRIGHT_JSON_OUTPUT_NAME="$evidence/playwright.json" PLAYWRIGHT_HTML_OPEN=never
cd "$tree"
set +e
xvfb-run -a -s "-screen 0 1920x1080x24" npm run test:e2e -- "${specs[@]}" --workers=1 --retries=0 --reporter=list,json 2>&1 | tee "$evidence/run.txt"
code="${PIPESTATUS[0]}"
set -e
stage=check
node "$root/.github/tc281-check.mjs" collect "$tree/e2e-results/output" "$evidence"
if [[ "$JOB_KIND" = probe-* || "$JOB_KIND" = layout-* ]]; then exit "$code"; fi
node "$root/.github/tc281-check.mjs" check "$evidence" "$JOB_KIND" "$code"
