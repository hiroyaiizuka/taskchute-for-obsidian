#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux ]] || exit 1
mkdir -p "$OUT"
real_home=$HOME
HOME=$(mktemp -d /tmp/lev607-home.XXXXXX)
export HOME SHELL=/bin/bash LANG=C.UTF-8
unset XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME
unset TCO_TASK_ID TCO_RUN_ID TCO_VAULT_PATH
REAL_HOME=$real_home node -e '
  const os = require("node:os")
  const home = os.homedir()
  if (home === process.env.REAL_HOME || home === os.userInfo().homedir || !home.startsWith("/tmp/lev607-home.")) process.exit(1)
'

# Only CI files may differ from the change under review.
head=$(cat .github/lev-607-ci/head.txt)
if git diff --name-only "$head" HEAD | grep -v '^\.github/'; then
  echo "The branch changes more than its own CI files" >&2
  exit 1
fi
case "$JOB" in
  # release/3.1.9 before LEV-607
  before) subject=4e0339c8fd99bc3e8a6cd586a28e9df8056b4a21 ;;
  # the branch before these fixes
  previous) subject=ede78bc03886ba3a81e35ee9f2840e3c64f7bb34 ;;
  after|full) subject=$head ;;
  *) exit 1 ;;
esac
subject=$(git rev-parse --verify "$subject^{commit}")

npm ci --no-fund --no-audit --ignore-scripts
git worktree add --detach "$HOME/source" "$subject"
ln -s "$PWD/node_modules" "$HOME/source/node_modules"
(cd "$HOME/source" && npm run build)
export TASKCHUTE_E2E_PLUGIN_DIR="$HOME/plugin"
mkdir "$TASKCHUTE_E2E_PLUGIN_DIR"
for file in main.js manifest.json styles.css; do
  cp "$HOME/source/$file" "$TASKCHUTE_E2E_PLUGIN_DIR/"
done
{
  echo "$JOB $subject"
  sha256sum "$TASKCHUTE_E2E_PLUGIN_DIR"/*
} | tee "$OUT/versions.txt"

# The stock launcher passes this flag only on macOS. Include Linux before the first spawn.
sed -i 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -F '["--use-mock-keychain", "--no-sandbox",' tests/e2e/obsidian/launch.ts

summary() { grep -E "^ +[0-9]+ (passed|failed|flaky|skipped|did not run)" "$1" | tee "$2" || true; }
collect() { find e2e-results/output -name 'task-list-*.png' -exec cp {} "$OUT/" \; 2>/dev/null || true; }
if [[ $JOB == full ]]; then
  status=0
  xvfb-run -a npm run test:e2e -- --reporter=list 2>&1 | tee "$OUT/e2e-full.log" || status=$?
  summary "$OUT/e2e-full.log" "$OUT/e2e-full-summary.txt"
  grep -F "✘" "$OUT/e2e-full.log" | tee "$OUT/e2e-full-failed.txt" || true
  exit "$status"
fi
# The goal and project conversations, on before and after alike, and the specs
# whose behavior around them stays as it was.
specs=(
  specs/goals/record-ai-sessions-as-tasks.spec.ts
  specs/goals/brainstorm-with-ai.spec.ts
  specs/tree/browse-goal-tree.spec.ts
  specs/ai-pane/resume-past-session.spec.ts
  specs/ai-pane/name-run-tabs.spec.ts
  specs/ai-pane/link-ai-and-human-task.spec.ts
  specs/ai-pane/open-terminal.spec.ts
)
[[ $JOB == previous ]] && specs=(specs/goals/record-ai-sessions-as-tasks.spec.ts)
repeat=1
[[ $JOB == after ]] && repeat=3
status=0
xvfb-run -a npm run test:e2e -- "${specs[@]}" --repeat-each="$repeat" --reporter=list 2>&1 | tee "$OUT/sessions.log" || status=$?
summary "$OUT/sessions.log" "$OUT/sessions-summary.txt"
grep -F "✘" "$OUT/sessions.log" | tee "$OUT/sessions-failed.txt" || true
collect
[[ $JOB == before || $JOB == previous ]] && exit 0
# The tree start with TaskChute unloaded behind it, ten times more: it once raced the background view's close.
if [[ $JOB == after ]]; then
  xvfb-run -a npm run test:e2e -- specs/goals/record-ai-sessions-as-tasks.spec.ts -g "waits unloaded behind it" --repeat-each=10 --reporter=list 2>&1 | tee "$OUT/unloaded-repeat.log" || status=$?
  summary "$OUT/unloaded-repeat.log" "$OUT/unloaded-repeat-summary.txt"
fi
exit "$status"
