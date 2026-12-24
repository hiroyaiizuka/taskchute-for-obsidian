#!/usr/bin/env bash
# One group of scenes on one version of Obsidian. GROUP and TASKCHUTE_E2E_OBSIDIAN_VERSION come from the matrix.
set -euo pipefail

scene="$GITHUB_WORKSPACE/scene/lev715-copy"
out="$GITHUB_WORKSPACE/out"
mkdir -p "$out"
cd "$GITHUB_WORKSPACE/subject"
test "$(git rev-parse HEAD)" = "$BASE"

case "$GROUP" in
  kill-short | kill-long | leave) file=specs/settings/lev715-copy-after.spec.ts ;;
  loop-kill-0 | loop-kill-30 | loop-reload) file=specs/settings/lev715-copy-loop.spec.ts ;;
  device) file=specs/settings/lev715-copy-device.spec.ts ;;
  *) echo "unknown group" >&2; exit 1 ;;
esac

export REAL_HOME="$HOME"
HOME=$(mktemp -d)
export HOME USERPROFILE="$HOME" LANG=C.UTF-8
unset ZDOTDIR HISTFILE XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME
node -e 'const os=require("node:os"); if(os.homedir()!==process.env.HOME || os.homedir()===process.env.REAL_HOME) process.exit(1)'

npm ci --no-fund --no-audit --ignore-scripts
cp "$scene"/specs/settings/*.ts tests/e2e/specs/settings/
test -f "tests/e2e/$file"
npx tsc -p tests/e2e/tsconfig.json

# Only the made-up plugin goes into the vault, so TaskChute is not built.
export TASKCHUTE_E2E_SKIP_BUILD=1 LEV715_OUT="$out" PLAYWRIGHT_JSON_OUTPUT_FILE="$out/report.json"
xvfb-run -a --server-args="-screen 0 1600x1000x24" npm run test:e2e -- "$file" --reporter=list,json 2>&1 | tee "$out/run.log"
