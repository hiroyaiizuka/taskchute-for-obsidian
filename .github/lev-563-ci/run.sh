#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux ]] || exit 1
[[ $SCENE =~ ^[a-z]+$ ]] || exit 1
mkdir -p "$OUT"
real_home=$HOME
HOME=$(mktemp -d /tmp/lev563-home.XXXXXX)
export HOME SHELL=/bin/bash LANG=C.UTF-8
unset XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME
unset TCO_TASK_ID TCO_RUN_ID TCO_VAULT_PATH
REAL_HOME=$real_home node -e '
  const os = require("node:os")
  const home = os.homedir()
  if (home === process.env.REAL_HOME || home === os.userInfo().homedir || !home.startsWith("/tmp/lev563-home.")) process.exit(1)
'

# Only CI test files may differ from the commit under review.
head=$(cat .github/lev-563-ci/head.txt)
changed=$(git diff --name-only "$head" HEAD)
if grep -Ev '^(\.github/|tests/e2e/specs/(two-bodies|hidden-window|run-ledger)\.spec\.ts$)' <<<"$changed"; then
  echo "The branch changes more than its own test files" >&2
  exit 1
fi

npm ci --no-fund --no-audit --ignore-scripts
# Reads a copy of Obsidian's localStorage files; never part of the plugin.
export LEVEL_DIR=/tmp/lev563-level
mkdir -p "$LEVEL_DIR"
npm i --prefix "$LEVEL_DIR" --no-fund --no-audit --ignore-scripts classic-level@3.0.0

# The plugin this is built on, and the last release, to compare with and update from.
build_at() {
  git worktree add --detach "$2" "$1"
  ln -s "$PWD/node_modules" "$2/node_modules"
  (cd "$2" && npm run build)
}
if [[ $SCENE == compare || $SCENE == soonbase ]]; then
  build_at 3320bf61 /tmp/lev563-base
  export BASE_PLUGIN=/tmp/lev563-base
fi
if [[ $SCENE == twooffold || $SCENE == twooffbackold ]]; then
  build_at 6e768f52 /tmp/lev563-prev
  export PREV_PLUGIN=/tmp/lev563-prev
fi
if [[ $SCENE == update ]]; then
  build_at 3.1.8 /tmp/lev563-old
  export OLD_PLUGIN=/tmp/lev563-old
fi

xvfb-run -a npm run test:e2e -- run-ledger.spec.ts -g " $SCENE( |\$)" --reporter=list 2>&1 | tee "$OUT/$SCENE.log"
