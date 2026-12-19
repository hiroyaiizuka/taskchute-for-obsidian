#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux ]] || exit 1
mkdir -p "$OUT"
real_home=$HOME
HOME=$(mktemp -d /tmp/lev631-home.XXXXXX)
export HOME USERPROFILE=$HOME SHELL=/bin/bash LANG=C.UTF-8
unset ZDOTDIR HISTFILE XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME
unset TCO_TASK_ID TCO_RUN_ID TCO_VAULT_PATH
REAL_HOME=$real_home node -e '
  const os = require("node:os")
  const home = os.homedir()
  if (home === process.env.REAL_HOME || home === os.userInfo().homedir || !home.startsWith("/tmp/lev631-home.")) process.exit(1)
'

# Only CI test files may differ from the commit under review.
head=$(cat .github/lev-631-ci/head.txt)
changed=$(git diff --name-only "$head" HEAD)
if grep -v '^\.github/' <<<"$changed"; then
  echo "The branch changes more than its own test files" >&2
  exit 1
fi
rename="renaming a task file while a save of its month is being written keeps the save and the rename"
straddle="two saves whose reads straddle a cache drop both keep their day"
flush="a write barrier flush and a save of another view that both wait for a write keep every day"
case "$VERSION" in
  # The head of PR #416 with #418 merged in, before this fix
  before) subject=62ea9fe61057ea984f444754f05867e9aca670bc; expected=("$rename" "$straddle" "$flush") ;;
  after) subject=$head; expected=() ;;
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

cp .github/lev-631-ci/*.spec.ts tests/e2e/specs/
# The stock launcher passes this flag only on macOS. Include Linux before the first spawn.
sed -i 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -F '["--use-mock-keychain", "--no-sandbox",' tests/e2e/obsidian/launch.ts

status=0
xvfb-run -a npm run test:e2e -- reread-after-write.spec.ts --reporter=list 2>&1 | tee "$OUT/reread-after-write.log" || status=$?
# Exactly the scenarios this version still has may fail, and every other one passes.
failed=$(grep -E '^ +✘ ' "$OUT/reread-after-write.log" | sed -E 's/^.* › //; s/ \([0-9.]+m?s\)$//' | sort -u || true)
want=$(printf '%s\n' "${expected[@]}" | sed '/^$/d' | sort -u)
if [[ $failed != "$want" ]]; then
  printf 'Failed:\n%s\nExpected to fail:\n%s\n' "$failed" "$want" >&2
  exit 1
fi
grep -E "^ +$((3 - ${#expected[@]})) passed" "$OUT/reread-after-write.log" || [[ ${#expected[@]} == 3 ]]
if [[ $VERSION != after ]]; then
  exit 0
fi
# The day-state checks of #416 and #418 keep passing with this fix.
xvfb-run -a npm run test:e2e -- per-view.spec.ts partial-read.spec.ts same-time-read.spec.ts --reporter=list 2>&1 \
  | tee "$OUT/day-state-416-418.log" || status=$?
grep -E '^ +7 passed' "$OUT/day-state-416-418.log"
# Existing day-state and rename E2E specs must continue passing.
xvfb-run -a npm run test:e2e -- write-comments.spec.ts edit-and-delete-comments.spec.ts restore-backup.spec.ts \
  move-reset-and-rerun-task.spec.ts link-task-to-goal.spec.ts --reporter=list 2>&1 | tee "$OUT/existing.log" || status=$?
exit "$status"
