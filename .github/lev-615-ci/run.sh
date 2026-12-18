#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux ]] || exit 1
mkdir -p "$OUT"
real_home=$HOME
HOME=$(mktemp -d /tmp/lev615-home.XXXXXX)
export HOME USERPROFILE=$HOME SHELL=/bin/bash LANG=C.UTF-8
unset ZDOTDIR HISTFILE XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME
unset TCO_TASK_ID TCO_RUN_ID TCO_VAULT_PATH
REAL_HOME=$real_home node -e '
  const os = require("node:os")
  const home = os.homedir()
  if (home === process.env.REAL_HOME || home === os.userInfo().homedir || !home.startsWith("/tmp/lev615-home.")) process.exit(1)
'

# Only CI test files may differ from the commit under review.
head=$(cat .github/lev-615-ci/head.txt)
changed=$(git diff --name-only "$head" HEAD)
if grep -v '^\.github/' <<<"$changed"; then
  echo "The branch changes more than its own test files" >&2
  exit 1
fi
case "$VERSION" in
  # The head of LEV-604 (PR #410), before this fix
  before) subject=4d43b9898722e5069e954edcdaf7375f13df1abb ;;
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

cp .github/lev-615-ci/per-view.spec.ts .github/lev-615-ci/partial-read.spec.ts tests/e2e/specs/
# The stock launcher passes this flag only on macOS. Include Linux before the first spawn.
sed -i 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -F '["--use-mock-keychain", "--no-sandbox",' tests/e2e/obsidian/launch.ts

status=0
xvfb-run -a npm run test:e2e -- per-view.spec.ts partial-read.spec.ts --reporter=list 2>&1 | tee "$OUT/per-view.log" || status=$?
if [[ $VERSION == before ]]; then
  # Only the background-view scenario may fail on before (4d43b989).
  grep -E "^ +1 failed" "$OUT/per-view.log"
  grep -A2 -E "^ +1 failed" "$OUT/per-view.log" | grep -F "a view opened in the background"
  grep -E "^ +2 passed" "$OUT/per-view.log"
  exit 0
fi
if [[ $status -ne 0 ]]; then
  exit "$status"
fi
# Existing day-state E2E specs must continue passing.
xvfb-run -a npm run test:e2e -- write-comments.spec.ts edit-and-delete-comments.spec.ts restore-backup.spec.ts \
  move-reset-and-rerun-task.spec.ts --reporter=list 2>&1 | tee "$OUT/existing.log" || status=$?
exit "$status"
