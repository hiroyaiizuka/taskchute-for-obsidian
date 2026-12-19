#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux ]] || exit 1
mkdir -p "$OUT"
real_home=$HOME
HOME=$(mktemp -d /tmp/lev647-home.XXXXXX)
export HOME SHELL=/bin/bash LANG=C.UTF-8
unset XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME ZDOTDIR HISTFILE USERPROFILE
unset TCO_TASK_ID TCO_RUN_ID TCO_VAULT_PATH
REAL_HOME=$real_home node -e '
  const os = require("node:os")
  const home = os.homedir()
  if (home === process.env.REAL_HOME || home === os.userInfo().homedir || !home.startsWith("/tmp/lev647-home.")) process.exit(1)
'
head=$(cat .github/lev-647-ci/head.txt)
git merge-base --is-ancestor "$head" HEAD
git diff --exit-code "$head" HEAD -- . ':(exclude).github/lev-647-ci/**' ':(exclude).github/workflows/lev-647-unapplied-proposal.yml'
case "$VERSION" in
  before) subject=d7d5667d4c1add243d8ed1067fc0c520849c55ba ;;
  after) subject=$head ;;
  *) exit 1 ;;
esac

npm ci --no-fund --no-audit --ignore-scripts
git worktree add --detach "$HOME/source" "$subject"
test "$(git -C "$HOME/source" rev-parse HEAD)" = "$subject"
ln -s "$PWD/node_modules" "$HOME/source/node_modules"
(cd "$HOME/source" && npm run build)
export TASKCHUTE_E2E_PLUGIN_DIR="$HOME/plugin"
mkdir "$TASKCHUTE_E2E_PLUGIN_DIR"
for file in main.js manifest.json styles.css; do
  cp "$HOME/source/$file" "$TASKCHUTE_E2E_PLUGIN_DIR/"
done
{
  echo "$VERSION $subject"
  sha256sum "$TASKCHUTE_E2E_PLUGIN_DIR"/*
} | tee "$OUT/versions.txt"

sed -i 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -F '["--use-mock-keychain", "--no-sandbox",' tests/e2e/obsidian/launch.ts
cp .github/lev-647-ci/inbox.spec.ts tests/e2e/specs/goals/lev647.spec.ts
xvfb-run -a npm run test:e2e -- specs/goals/lev647.spec.ts --reporter=list 2>&1 | tee "$OUT/e2e.log"
