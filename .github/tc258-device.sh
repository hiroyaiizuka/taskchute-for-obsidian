#!/usr/bin/env bash
set -euo pipefail

# Runs the device check of the chats on the right in a real Obsidian (Linux).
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
node "$root/.github/tc258-check.mjs" isolation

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
rm -f "$image"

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
  # A version that writes down what it does, with one change taken out.
  if [[ "$1" = product && "$JOB_KIND" = trace-* ]]; then python3 "$root/.github/tc258-variants/variant.py" "$dir" "${JOB_KIND#trace-}"; fi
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

# Notes that have a number of their own, and those a person wrote by hand.
export TC258_NOTE="with-id"
if [[ "$JOB_KIND" = *-without-id || "$JOB_KIND" = trace-[abcd] ]]; then export TC258_NOTE="without-id"; fi
echo "notes $TC258_NOTE" >>"$evidence/versions.txt"

echo "verification commit=$(git rev-parse HEAD)" | tee -a "$evidence/versions.txt"
if [ "$JOB_KIND" = trace-a ]; then PRODUCT_SHA="$TRACE_BEFORE_SHA"; elif [[ "$JOB_KIND" = trace-* ]]; then PRODUCT_SHA="$TRACE_SHA"; fi
build product "$PRODUCT_SHA"
build dev "$DEV_SHA"
if [[ "$JOB_KIND" = first* || "$JOB_KIND" = settings* ]]; then
  build old "$OLD_SHA"
  stage="released"
  mkdir -p "$work/built/released"
  for file in main.js manifest.json styles.css; do
    curl -fsSL --retry 3 "https://github.com/hiroyaiizuka/taskchute-for-obsidian/releases/download/2.2.16/$file" -o "$work/built/released/$file"
  done
  echo "released version=2.2.16 main.js=$(sha256sum "$work/built/released/main.js" | cut -d' ' -f1)" | tee -a "$evidence/versions.txt"
fi

stage="overlay"
tree="$work/product"
mkdir -p "$tree/tests/e2e/specs/tc258"
cp "$root/tests/e2e/helpers/tc258.ts" "$tree/tests/e2e/helpers/"
cp "$root"/tests/e2e/specs/tc258/*.spec.ts "$tree/tests/e2e/specs/tc258/"
(cd "$tree" && ./node_modules/.bin/tsc -p tests/e2e/tsconfig.json --noEmit)

# run <name> <built> <target> <specs…>
run() {
  local name="$1" built="$2" target="$3" code=0
  shift 3
  stage="run-$name"
  mkdir -p "$evidence/$name"
  set +e
  (
    cd "$tree"
    export TASKCHUTE_E2E_PLUGIN_DIR="$work/built/$built" TC258_TARGET="$target"
    export TC258_OLD_DIR="" TC258_RELEASED_DIR="" TC258_DEV_DIR=""
    if [[ "$JOB_KIND" = first* || "$JOB_KIND" = settings* ]]; then
      export TC258_OLD_DIR="$work/built/old" TC258_RELEASED_DIR="$work/built/released" TC258_DEV_DIR="$work/built/dev"
    fi
    export TC258_OBSERVATIONS="$evidence/$name/observations.jsonl" TC258_SHOTS="$evidence/$name/shots"
    export PLAYWRIGHT_JSON_OUTPUT_NAME="$evidence/$name/playwright.json" PLAYWRIGHT_HTML_OPEN=never
    xvfb-run -a -s "-screen 0 1600x1000x24" npm run test:e2e -- "$@" --workers=1 --retries=0 --reporter=list,json
  ) 2>&1 | tee "$evidence/$name/run.txt"
  code="${PIPESTATUS[0]}"
  set -e
  # What the stand-in AI itself wrote down, of every test.
  node "$root/.github/tc258-check.mjs" collect "$tree/e2e-results/output" "$evidence/$name"
  node "$root/.github/tc258-check.mjs" check "$evidence/$name" "$target" "$code"
}

failed=0
case "$JOB_KIND" in
  first*)
    run after product after specs/tc258/lost.spec.ts || failed=1
    ;;
  before*)
    run before dev before specs/tc258/lost.spec.ts specs/tc258/use.spec.ts || failed=1
    ;;
  second*)
    run after product after specs/tc258/use.spec.ts || failed=1
    ;;
  quit*)
    run before dev before specs/tc258/quit.spec.ts || failed=1
    run after product after specs/tc258/quit.spec.ts || failed=1
    ;;
  probe)
    export TC258_PROBE="$evidence/probe.jsonl"
    run on-dev dev probe specs/tc258/probe.spec.ts || failed=1
    run on-product product probe specs/tc258/probe.spec.ts || failed=1
    ;;
  trace-e)
    export TC258_TRACE="$evidence/trace.txt"
    run after product after specs/tc258/use.spec.ts --repeat-each=5 -g "two chats have a copy each|while the AI of another chat goes on writing|note of a task is renamed after|another AI than its note says" || failed=1
    ;;
  trace-*)
    export TC258_TRACE="$evidence/trace.txt"
    run after product after specs/tc258/use.spec.ts:60 specs/tc258/use.spec.ts:152 specs/tc258/use.spec.ts:259 specs/tc258/use.spec.ts:341 --repeat-each=3 || failed=1
    ;;
  # What did not come out the same every time, three times over.
  thrice*)
    run after product after specs/tc258/use.spec.ts specs/tc258/lost.spec.ts --repeat-each=3 \
      -g "two chats have a copy each|note of a task is renamed after|while the AI of another chat goes on writing|half-written in the chat|AI of the note is changed after|another AI than its note says|while the AI starts, and Continue|the task is started anew|Continue in the chat that was cut off" || failed=1
    ;;
  # Whether Obsidian's own settings are cut short while it starts, and when.
  settings*)
    run after product after specs/tc258/lost.spec.ts --repeat-each=10 -g "the chats are still in the list" || failed=1
    ;;
  # Obsidian is closed right behind ×, in the version before and in this one.
  quick*)
    run before dev before specs/tc258/quick.spec.ts --repeat-each=3 --grep-invert "whether the task still runs" || failed=1
    run after product after specs/tc258/quick.spec.ts --repeat-each=3 --grep-invert "whether the task still runs" || failed=1
    ;;
  # Obsidian is closed so and so long behind ×: ten times each, in the version before and in this one.
  close-before*)
    run before dev before specs/tc258/quick.spec.ts --repeat-each=10 -g "whether the task still runs" || failed=1
    ;;
  close-after*)
    run after product after specs/tc258/quick.spec.ts --repeat-each=10 -g "whether the task still runs" || failed=1
    ;;
  existing)
    run existing product existing specs/ai-pane/keep-waiting-messages.spec.ts specs/ai-pane/leave-stuck-start.spec.ts specs/ai-pane/chat-with-ai.spec.ts specs/bots/talk-with-a-bot.spec.ts || failed=1
    ;;
  compare)
    # Whether what fails with the change fails without it as well.
    build release "$RELEASE_SHA"
    run on-dev dev existing specs/ai-pane/leave-stuck-start.spec.ts || failed=1
    run on-release release existing specs/ai-pane/leave-stuck-start.spec.ts || failed=1
    run on-product product existing specs/ai-pane/leave-stuck-start.spec.ts || failed=1
    ;;
  *)
    exit 64
    ;;
esac
stage="done"
exit "$failed"
