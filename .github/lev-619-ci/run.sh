#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux ]] || exit 1
mkdir -p "$OUT"
real_home=$HOME
HOME=$(mktemp -d /tmp/lev619-home.XXXXXX)
export HOME SHELL=/bin/bash LANG=C.UTF-8
unset XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME ZDOTDIR HISTFILE
unset TCO_TASK_ID TCO_RUN_ID TCO_VAULT_PATH
REAL_HOME=$real_home node -e '
  const os = require("node:os")
  const home = os.homedir()
  if (home === process.env.REAL_HOME || home === os.userInfo().homedir || !home.startsWith("/tmp/lev619-home.")) process.exit(1)
'

# Only CI files may differ from the commit under review.
head=$(cat .github/lev-619-ci/head.txt)
changed=$(git diff --name-only "$head" HEAD)
if grep -v '^\.github/' <<<"$changed"; then
  echo "The branch changes more than its own CI files" >&2
  exit 1
fi
case "$VERSION" in
  # 668bbbea: the head of PR #413, which this PR goes into, before LEV-619
  before) subject=668bbbea91738c620941a68fa8f5ad68f7222c6f ;;
  # 80bd12f3: this PR's head in the round before, not yet merged with main
  prev) subject=80bd12f3074497bf588da79df10bb411c027b319 ;;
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
xvfb-run -a npm run test:e2e -- specs/settings/keep-restorable-backup.spec.ts --reporter=list 2>&1 | tee "$OUT/keep-restorable-backup.log" || status=$?
# Each version must pass and fail exactly the tests it should.
node .github/lev-619-ci/check.mjs "$OUT/keep-restorable-backup.log" "$VERSION" | tee "$OUT/check.txt"
if [[ $VERSION == before ]]; then
  exit 0
fi
# The test that writes right after the view opens on a 0-byte month, again
# and again: no run may have its save refused. Only the head gates the job.
repeats=10
[[ $VERSION == prev ]] && repeats=5
repeat_status=0
xvfb-run -a npm run test:e2e -- specs/settings/keep-restorable-backup.spec.ts -g "two earlier dates looked at" --repeat-each="$repeats" \
  --reporter=list 2>&1 | tee "$OUT/repeat.log" || repeat_status=$?
node .github/lev-619-ci/repeat-check.mjs "$OUT/repeat.log" "$repeats" | tee "$OUT/repeat.txt" || repeat_status=1
if [[ $VERSION != after ]]; then
  exit 0
fi
if [[ $status -ne 0 ]]; then
  exit "$status"
fi
if [[ $repeat_status -ne 0 ]]; then
  exit "$repeat_status"
fi
# The existing backup and day-state specs must keep passing.
xvfb-run -a npm run test:e2e -- specs/settings/restore-backup.spec.ts write-comments.spec.ts edit-and-delete-comments.spec.ts \
  --reporter=list 2>&1 | tee "$OUT/existing.log" || status=$?
exit "$status"
