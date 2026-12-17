#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux ]] || exit 1
mkdir -p "$OUT"
real_home=$HOME
HOME=$(mktemp -d /tmp/lev563-home.XXXXXX)
export HOME SHELL=/bin/bash LANG=C.UTF-8
unset XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME
unset TCO_TASK_ID TCO_RUN_ID TCO_VAULT_PATH
REAL_HOME=$real_home node -e '
  const os = require("node:os")
  const home = os.homedir()
  if (home === process.env.REAL_HOME || home === os.userInfo().homedir || !home.startsWith("/tmp/lev563-home.")) process.exit(1)
'

# Only CI test files may differ from the commit under review.
head=$(cat .github/lev-563-ci/head.txt)
changed=$(git diff --name-only "$head" HEAD)
if grep -Ev '^(\.github/|tests/e2e/specs/(two-bodies|hidden-window)\.spec\.ts$)' <<<"$changed"; then
  echo "The branch changes more than its own test files" >&2
  exit 1
fi

npm ci --no-fund --no-audit --ignore-scripts
npm run build
cp .github/lev-563-ci/two-bodies.spec.ts .github/lev-563-ci/hidden-window.spec.ts tests/e2e/specs/
# The stock launcher passes this flag only on macOS. Include Linux before the first spawn.
sed -i 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -F '["--use-mock-keychain", "--no-sandbox",' tests/e2e/obsidian/launch.ts

case "$CONDITION" in
  two-bodies)
    xvfb-run -a npm run test:e2e -- two-bodies.spec.ts --repeat-each=3 --reporter=list 2>&1 | tee "$OUT/two-bodies.log"
    ;;
  visible | hidden | minimized)
    xvfb-run -a npm run test:e2e -- hidden-window.spec.ts --reporter=list 2>&1 | tee "$OUT/hidden-window.log"
    ;;
  *) exit 1 ;;
esac
