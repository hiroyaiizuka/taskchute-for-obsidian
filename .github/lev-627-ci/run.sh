#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux ]] || exit 1
mkdir -p "$OUT"
real_home=$HOME
HOME=$(mktemp -d /tmp/lev627-home.XXXXXX)
export HOME SHELL=/bin/bash LANG=C.UTF-8
unset XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME ZDOTDIR HISTFILE
unset TCO_TASK_ID TCO_RUN_ID TCO_VAULT_PATH
REAL_HOME=$real_home node -e '
  const os = require("node:os")
  const home = os.homedir()
  if (home === process.env.REAL_HOME || home === os.userInfo().homedir || !home.startsWith("/tmp/lev627-home.")) process.exit(1)
'

# Only CI files may differ from the commit under review.
head=$(cat .github/lev-627-ci/head.txt)
changed=$(git diff --name-only "$head" HEAD)
if grep -v '^\.github/' <<<"$changed"; then
  echo "The branch changes more than its own CI files" >&2
  exit 1
fi
case "$VERSION" in
  # d7d5667d: main at 3.1.9, which the pull request targets
  before) subject=d7d5667d4c1add243d8ed1067fc0c520849c55ba ;;
  # 65237af3: the fix before the watcher forgot renamed paths
  mid) subject=65237af3cea27aacae7bb76fa7e4bc1ee94ff8b2 ;;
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

# The stock launcher passes this flag only on macOS. Include Linux before the first spawn.
sed -i 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -F '["--use-mock-keychain", "--no-sandbox",' tests/e2e/obsidian/launch.ts

status=0
xvfb-run -a npm run test:e2e -- specs/today/see-notes-changed-outside.spec.ts --reporter=list 2>&1 | tee "$OUT/see-notes-changed-outside.log" || status=$?
# Each version must pass and fail exactly the tests it should.
node .github/lev-627-ci/check.mjs "$OUT/see-notes-changed-outside.log" "$VERSION" | tee "$OUT/check.txt"
# Pictures for the pull request, before and after the fix.
if [[ $VERSION != mid ]]; then
  cp .github/lev-627-ci/shots.spec.ts tests/e2e/specs/today/lev627-shots.spec.ts
  LEV627_SHOTS_DIR="$OUT/shots" xvfb-run -a npm run test:e2e -- specs/today/lev627-shots.spec.ts --reporter=list 2>&1 | tee "$OUT/shots.log" || true
  rm tests/e2e/specs/today/lev627-shots.spec.ts
fi
if [[ $VERSION != after ]]; then
  exit 0
fi
if [[ $status -ne 0 ]]; then
  exit "$status"
fi
# The other today-list and cross-screen specs must keep passing with the fix.
xvfb-run -a npm run test:e2e -- specs/today specs/app --reporter=list 2>&1 | tee "$OUT/existing.log" || status=$?
exit "$status"
