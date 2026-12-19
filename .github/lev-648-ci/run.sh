#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux && ${GITHUB_REF:-} == refs/heads/ci/lev-648-note-confirm-prompts ]] || exit 1
real_home=$HOME
HOME=$(mktemp -d /tmp/lev648-home.XXXXXX)
export HOME SHELL=/bin/bash LANG=C.UTF-8
unset XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME ZDOTDIR HISTFILE
unset TCO_TASK_ID TCO_RUN_ID TCO_VAULT_PATH TASKCHUTE_E2E_REAL_CLAUDE
REAL_HOME=$real_home node -e '
  const os = require("node:os")
  const home = os.homedir()
  if (home === process.env.REAL_HOME || home === os.userInfo().homedir || !home.startsWith("/tmp/lev648-home.")) process.exit(1)
  console.log("Confirmed isolated HOME")
'
mkdir -p "$OUT"
ci=.github/lev-648-ci
head=$(cat "$ci/head.txt")
test "$head" = "7d27240ed135015f8553109934a03ef975f33281"
git merge-base --is-ancestor "$head" HEAD
git diff --exit-code "$head" HEAD -- . ':!.github/lev-648-ci/' ':!.github/workflows/lev-648-note-confirm-prompts.yml'
npm ci --no-fund --no-audit --ignore-scripts
git worktree add --detach "$HOME/source" "$head"
test "$(git -C "$HOME/source" rev-parse HEAD)" = "$head"
ln -s "$PWD/node_modules" "$HOME/source/node_modules"
(cd "$HOME/source" && npm run build)
export TASKCHUTE_E2E_PLUGIN_DIR="$HOME/plugin"
mkdir "$TASKCHUTE_E2E_PLUGIN_DIR"
for file in main.js manifest.json styles.css; do
  cp "$HOME/source/$file" "$TASKCHUTE_E2E_PLUGIN_DIR/"
done
{
  echo "Product commit: $head"
  sha256sum "$TASKCHUTE_E2E_PLUGIN_DIR"/* "$ci"/*.json
} | tee "$OUT/versions.txt"
sed -i 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -F '["--use-mock-keychain", "--no-sandbox",' tests/e2e/obsidian/launch.ts
cp "$ci/replay.spec.ts" tests/e2e/specs/goals/lev648-replay.spec.ts
xvfb-run -a npm run test:e2e -- specs/goals/lev648-replay.spec.ts specs/goals/brainstorm-with-ai.spec.ts --reporter=list 2>&1 | tee "$OUT/obsidian.log"
grep -E '13 passed' "$OUT/obsidian.log"
grep -E '1 skipped' "$OUT/obsidian.log"
