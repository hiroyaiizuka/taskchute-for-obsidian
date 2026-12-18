#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux ]] || exit 1
mkdir -p "$OUT"
real_home=$HOME
HOME=$(mktemp -d /tmp/lev609-home.XXXXXX)
export HOME SHELL=/bin/bash LANG=C.UTF-8
unset XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME
unset TCO_TASK_ID TCO_RUN_ID TCO_VAULT_PATH
REAL_HOME=$real_home node -e '
  const os = require("node:os")
  const home = os.homedir()
  if (home === process.env.REAL_HOME || home === os.userInfo().homedir || !home.startsWith("/tmp/lev609-home.")) process.exit(1)
'

# Only CI files may differ from the commit under review.
head=$(cat .github/lev-609-ci/head.txt)
changed=$(git diff --name-only "$head" HEAD)
if grep -v '^\.github/' <<<"$changed"; then
  echo "The branch changes more than its own CI files" >&2
  exit 1
fi
case "$VERSION" in
  # 4d43b989: the head of PR #410, which this PR goes into, before LEV-609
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

# The stock launcher passes this flag only on macOS. Include Linux before the first spawn.
sed -i 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -F '["--use-mock-keychain", "--no-sandbox",' tests/e2e/obsidian/launch.ts

status=0
xvfb-run -a npm run test:e2e -- specs/settings/keep-restorable-backup.spec.ts --reporter=list 2>&1 | tee "$OUT/keep-restorable-backup.log" || status=$?
if [[ $VERSION == before ]]; then
  # Before LEV-609 the two broken-file scenarios fail and the month still in use passes.
  grep -E "^ +2 failed" "$OUT/keep-restorable-backup.log"
  grep -E "^ +1 passed" "$OUT/keep-restorable-backup.log"
  grep -A3 -E "^ +2 failed" "$OUT/keep-restorable-backup.log" | grep -F "broke while Obsidian was closed"
  grep -A3 -E "^ +2 failed" "$OUT/keep-restorable-backup.log" | grep -F "cannot be read is not restored"
  exit 0
fi
if [[ $status -ne 0 ]]; then
  exit "$status"
fi
# The existing backup and day-state specs must keep passing.
xvfb-run -a npm run test:e2e -- specs/settings/restore-backup.spec.ts write-comments.spec.ts edit-and-delete-comments.spec.ts \
  --reporter=list 2>&1 | tee "$OUT/existing.log" || status=$?
exit "$status"
