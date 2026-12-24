#!/usr/bin/env bash
# One group of scenes on one version of the plugin and one of Obsidian. PIECE, GROUP, COMMIT and
# TASKCHUTE_E2E_OBSIDIAN_VERSION come from the matrix.
set -euo pipefail

scene="$GITHUB_WORKSPACE/scene/lev715-fix"
out="$GITHUB_WORKSPACE/out"
mkdir -p "$out"
cd "$GITHUB_WORKSPACE/subject"
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]]
test "$(git rev-parse HEAD)" = "$COMMIT"

case "$GROUP" in
  start-root) export LAYOUT=root; files=(specs/settings/lev715-fix-start.spec.ts) ;;
  start-folder) export LAYOUT=folder; files=(specs/settings/lev715-fix-start.spec.ts) ;;
  kill-0 | kill-30 | reload | again) files=(specs/settings/lev715-fix-loop.spec.ts) ;;
  places) files=(specs/settings/lev715-fix-places.spec.ts) ;;
  # The specs that stay in the repository.
  e2e) files=(specs/settings/restore-settings.spec.ts specs/settings/move-license-to-device.spec.ts specs/settings/choose-folders.spec.ts) ;;
  *) echo "unknown group" >&2; exit 1 ;;
esac

# What opening the list does depends on the time of day: the start scenes always run between two and three in the afternoon.
case "$GROUP" in
  start-*)
    offset=$((14 - 10#$(date -u +%H)))
    if [ "$offset" -gt 0 ]; then TZ="Etc/GMT-$offset"; elif [ "$offset" -lt 0 ]; then TZ="Etc/GMT+$((-offset))"; else TZ=Etc/GMT; fi
    export TZ
    test "$(date +%H)" -eq 14 || test "$(date +%H)" -eq 15
    ;;
esac

export REAL_HOME="$HOME"
HOME=$(mktemp -d)
export HOME USERPROFILE="$HOME" LANG=C.UTF-8
unset ZDOTDIR HISTFILE XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME
node -e 'const os=require("node:os"); if(os.homedir()!==process.env.HOME || os.homedir()===process.env.REAL_HOME) process.exit(1)'

npm ci --no-fund --no-audit --ignore-scripts
perl -pi -e 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -F '"--use-mock-keychain"' tests/e2e/obsidian/launch.ts

cp "$scene"/specs/settings/*.ts tests/e2e/specs/settings/
for file in "${files[@]}"; do test -f "tests/e2e/$file"; done
npx tsc -p tests/e2e/tsconfig.json

export LEV715_OUT="$out" PLAYWRIGHT_JSON_OUTPUT_FILE="$out/report.json"
xvfb-run -a --server-args="-screen 0 1600x1000x24" npm run test:e2e -- "${files[@]}" --reporter=list,json 2>&1 | tee "$out/run.log"
