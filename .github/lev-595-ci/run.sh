#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux ]] || exit 1
[[ $SCENE =~ ^[a-z]+$ && $PLUGIN =~ ^(base|head)$ && $SHARD =~ ^[0-9]+/[0-9]+$ ]] || exit 1
mkdir -p "$OUT"
real_home=$HOME
HOME=$(mktemp -d /tmp/lev595-home.XXXXXX)
export HOME SHELL=/bin/bash LANG=C.UTF-8
unset XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME
unset TCO_TASK_ID TCO_RUN_ID TCO_VAULT_PATH TASKCHUTE_E2E_REAL_CLAUDE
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
log="$OUT/$SCENE-$PLUGIN-${SHARD/\//of}.log"

case $SCENE in
  # The whole suite, as npm run test:e2e runs it. base is the commit the PR
  # stacks on, tests and plugin both, to tell old failures from new ones.
  full)
    dir=$PWD
    if [[ $PLUGIN == base ]]; then
      git worktree add --detach /tmp/lev595-base f5be493c
      ln -s "$PWD/node_modules" /tmp/lev595-base/node_modules
      dir=/tmp/lev595-base
    fi
    echo "suite at $(git -C "$dir" rev-parse HEAD) (under review: $head), shard $SHARD"
    (cd "$dir" && xvfb-run -a npm run test:e2e -- --shard="$SHARD" --reporter=list) 2>&1 | tee "$log"
    ;;
  # The new spec, five times over, to see that it does not flake.
  crash)
    [[ $PLUGIN == head ]] || exit 1
    echo "crash spec at $(git rev-parse HEAD) (under review: $head)"
    xvfb-run -a npm run test:e2e -- restore-terminal-after-crash --repeat-each=5 --reporter=list 2>&1 | tee "$log"
    ;;
  # The new spec against the plugin the PR stacks on, where it should fail.
  crashbase)
    [[ $PLUGIN == base ]] || exit 1
    git worktree add --detach /tmp/lev595-base f5be493c
    ln -s "$PWD/node_modules" /tmp/lev595-base/node_modules
    (cd /tmp/lev595-base && npm run build)
    echo "crash spec at $(git rev-parse HEAD), plugin at f5be493c (under review: $head)"
    TASKCHUTE_E2E_PLUGIN_DIR=/tmp/lev595-base xvfb-run -a npm run test:e2e -- restore-terminal-after-crash --reporter=list 2>&1 | tee "$log"
    ;;
  # Three specs that leave or restore terminals, twice in a row on one
  # machine. base is 588516e9, before each test had its own temporary
  # directory; head is the commit under review.
  twice)
    dir=$PWD
    if [[ $PLUGIN == base ]]; then
      git worktree add --detach /tmp/lev595-before 588516e9
      ln -s "$PWD/node_modules" /tmp/lev595-before/node_modules
      dir=/tmp/lev595-before
    fi
    echo "twice at $(git -C "$dir" rev-parse HEAD) (under review: $head)"
    status=0
    for pass in 1 2; do
      echo "== pass $pass"
      (cd "$dir" && xvfb-run -a npm run test:e2e -- open-terminal keep-terminal-across-reload restore-terminal-after-crash --reporter=list) 2>&1 | tee "$OUT/twice-$PLUGIN-pass$pass.log" || status=1
      echo "== files of live terminals in /tmp after pass $pass"
      { find /tmp -maxdepth 2 -name 'taskchute-plus-ai-terminals-*.json' -print -exec cat {} \; -exec echo \; 2>/dev/null || true; } | tee "$OUT/twice-$PLUGIN-left$pass.txt"
    done
    exit $status
    ;;
  *)
    exit 1
    ;;
esac
