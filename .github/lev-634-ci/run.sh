#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux ]] || exit 1
mkdir -p "$OUT"
real_home=$HOME
HOME=$(mktemp -d /tmp/lev634-home.XXXXXX)
export HOME SHELL=/bin/bash LANG=C.UTF-8
unset XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME ZDOTDIR HISTFILE
unset TCO_TASK_ID TCO_RUN_ID TCO_VAULT_PATH
REAL_HOME=$real_home node -e '
  const os = require("node:os")
  const home = os.homedir()
  if (home === process.env.REAL_HOME || home === os.userInfo().homedir || !home.startsWith("/tmp/lev634-home.")) process.exit(1)
'

# Only CI files may differ from the commit under review.
head=$(cat .github/lev-634-ci/head.txt)
changed=$(git diff --name-only "$head" HEAD)
if grep -v '^\.github/' <<<"$changed"; then
  echo "The branch changes more than its own CI files" >&2
  exit 1
fi
case "$VERSION" in
  # 65237af3: the LEV-627 branch, which the fix branch starts from
  before) subject=65237af3cea27aacae7bb76fa7e4bc1ee94ff8b2 ;;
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
spec=specs/today/drag-task-while-list-redraws.spec.ts
# Closing the view mid-drag, checked in real Obsidian only on this branch.
probe=specs/today/close-view-while-dragging.spec.ts
cp .github/lev-634-ci/close-view-while-dragging.spec.ts "tests/e2e/$probe"
xvfb-run -a npm run test:e2e -- "$spec" "$probe" --reporter=list 2>&1 | tee "$OUT/drag-task-while-list-redraws.log" || status=$?
# Each version must pass and fail exactly the tests it should.
node .github/lev-634-ci/check.mjs "$OUT/drag-task-while-list-redraws.log" "$VERSION" | tee "$OUT/check.txt"
if [[ $VERSION != after ]]; then
  exit 0
fi
if [[ $status -ne 0 ]]; then
  exit "$status"
fi
# The today-list and cross-screen specs, and every spec that reorders by dragging, must keep passing with the fix.
xvfb-run -a npm run test:e2e -- specs/today specs/app specs/recipes specs/projects specs/tree specs/goals --reporter=list 2>&1 | tee "$OUT/existing.log" || status=$?
exit "$status"
