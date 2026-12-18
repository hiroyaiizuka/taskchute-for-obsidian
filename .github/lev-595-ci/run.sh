#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux ]] || exit 1
[[ $SCENE =~ ^[a-z]+$ && $PLUGIN =~ ^(base|head)$ ]] || exit 1
mkdir -p "$OUT"
real_home=$HOME
HOME=$(mktemp -d /tmp/lev595-home.XXXXXX)
export HOME SHELL=/bin/bash LANG=C.UTF-8
unset XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME
unset TCO_TASK_ID TCO_RUN_ID TCO_VAULT_PATH
REAL_HOME=$real_home node -e '
  const os = require("node:os")
  const home = os.homedir()
  if (home === process.env.REAL_HOME || home === os.userInfo().homedir || !home.startsWith("/tmp/lev595-home.")) process.exit(1)
'

# Only CI files may differ from the commit under review.
head=$(cat .github/lev-595-ci/head.txt)
if git diff --name-only "$head" HEAD | grep -Ev '^\.github/'; then
  echo "The branch changes more than its own CI files" >&2
  exit 1
fi

npm ci --no-fund --no-audit --ignore-scripts
cp .github/lev-595-ci/terminal-restore.spec.ts tests/e2e/specs/lev-595-terminal-restore.spec.ts

# The plugin before LEV-595, to compare with.
if [[ $PLUGIN == base ]]; then
  git worktree add --detach /tmp/lev595-base f5be493c
  ln -s "$PWD/node_modules" /tmp/lev595-base/node_modules
  (cd /tmp/lev595-base && npm run build)
  export PLUGIN_DIR=/tmp/lev595-base
fi

echo "measuring $(git rev-parse HEAD) (under review: $head), plugin: $PLUGIN"
xvfb-run -a npm run test:e2e -- lev-595-terminal-restore.spec.ts -g " $SCENE\$" --reporter=list 2>&1 | tee "$OUT/$SCENE-$PLUGIN.log"
