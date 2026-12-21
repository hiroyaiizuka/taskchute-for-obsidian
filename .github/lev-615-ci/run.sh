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
main=0edb7751a54a7ed994716b9c9e2fc229692d8968
pr=15afb530b0bf82cc6383e242923cf51312300bd5
test "$(git show -s --format=%P "$head")" = "$main $pr"
test "$(git rev-parse "$head^{tree}")" = "$(git merge-tree --write-tree "$main" "$pr")"
git diff --exit-code "$head" HEAD -- . ':(exclude).github/lev-615-ci/**' ':(exclude).github/workflows/lev-615-per-view-unreadable.yml'
git show -s --format='%H parents %P tree %T' HEAD "$head" | tee "$OUT/commits.txt"
background="a view opened in the background keeps the day another device wrote from being replaced"
at_once="two views saving into an empty month at once both keep their day"
during_write="a view opened while another view's save is still being written keeps that save"
case "$VERSION" in
  main) subject=$main; expected=("$background" "$during_write") ;;
  third) subject=532de85a991e071791e3a4da9fd11614666039a3; expected=("C merges the confirmed comment before saving another day") ;;
  refresh) subject=1d4aad039e30b2faaa42b174b149c7e3538774cd; expected=("a concurrent reload cannot free the barrier snapshot for a retry") ;;
  retry) subject=56f63e2da1cc24c8d601c3c0c5ff9daded1ec9f8; expected=("a barrier retry after a cache clear keeps the synced day") ;;
  cleared) subject=8daa226cf4d06c75865989a752ae6a16f8a45f66; expected=("a pending save survives a cache clear and a failed background read without overwriting sync") ;;
  reported) subject=3aa2ea618716afe44dd866a53fa1322c4a0b1f54; expected=("a failed background read protects the previously loaded day" "duplicate cleanup keeps the comment saved in the same turn") ;;
  checks) subject=$head; expected=() ;;
  # The head of LEV-604 (PR #410), before this fix
  before) subject=a25d0d8b2ec1a453d060488989428356e0ac937b; expected=("$background" "$during_write") ;;
  # #410's head merged in, before the provisional months and the month writes were shared between views
  merged) subject=028412875e7559d25482c83593b90d70983f0fb1; expected=("$at_once" "$during_write") ;;
  # Shared between views, before a load waited for the month's running write
  unfixed) subject=d05422a30cd52fd4d58d1a3f3a7b0e0a602d2d3f; expected=("$during_write") ;;
  after) subject=$head; expected=() ;;
  *) exit 1 ;;
esac

git worktree add --detach "$HOME/source" "$subject"
test "$(git -C "$HOME/source" rev-parse HEAD)" = "$subject"
if [[ $VERSION == checks ]]; then
  bash .github/lev-615-ci/checks.sh "$main" 2>&1 | tee "$OUT/checks.log"
  exit 0
fi
npm ci --no-fund --no-audit --ignore-scripts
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
total=5
case "$VERSION" in
  main|reported|cleared|retry|refresh|third|after)
    cat .github/lev-615-ci/review-cases.ts >> tests/e2e/specs/per-view.spec.ts
    total=7 ;;
esac
case "$VERSION" in
  main|cleared|retry|refresh|third|after)
    cat .github/lev-615-ci/cache-clear.ts >> tests/e2e/specs/per-view.spec.ts
    total=8 ;;
esac
case "$VERSION" in
  main|retry|refresh|third|after)
    echo 'runCacheClear(true)' >> tests/e2e/specs/per-view.spec.ts
    total=9 ;;
esac
case "$VERSION" in
  main|refresh|third|after)
    echo 'runCacheClear(true, true)' >> tests/e2e/specs/per-view.spec.ts
    total=10 ;;
esac
case "$VERSION" in
  main|third|after)
    cat .github/lev-615-ci/third-view.ts >> tests/e2e/specs/per-view.spec.ts
    total=11 ;;
esac
if [[ $VERSION == after ]]; then
  echo 'thirdView(true)' >> tests/e2e/specs/per-view.spec.ts
  total=12
fi
# The stock launcher passes this flag only on macOS. Include Linux before the first spawn.
sed -i 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -F '["--use-mock-keychain", "--no-sandbox",' tests/e2e/obsidian/launch.ts

status=0
xvfb-run -a npm run test:e2e -- per-view.spec.ts partial-read.spec.ts --reporter=list 2>&1 | tee "$OUT/per-view.log" || status=$?
# Exactly the scenarios this version still has may fail, and every other one passes.
failed=$(grep -E '^ +✘ ' "$OUT/per-view.log" | sed -E 's/^.* › //; s/ \([0-9.]+m?s\)$//' | sort -u || true)
want=$(printf '%s\n' "${expected[@]}" | sed '/^$/d' | sort -u)
if [[ $failed != "$want" ]]; then
  printf 'Failed:\n%s\nExpected to fail:\n%s\n' "$failed" "$want" >&2
  exit 1
fi
grep -E "^ +$((total - ${#expected[@]})) passed" "$OUT/per-view.log"
if [[ $VERSION == retry ]]; then
  grep -F 'barrier retry saved' "$OUT/per-view.log" | grep -F '"text":"mine"' | grep -F '"deletedInstances":[]'
fi
if [[ $VERSION == refresh ]]; then
  grep -F 'concurrent reload saved' "$OUT/per-view.log" | grep -F '"text":"mine"' | grep -F '"deletedInstances":[]'
fi
if [[ $VERSION == third ]]; then
  grep -F 'third view saved' "$OUT/per-view.log" | grep -F '"comments":["other device today"]' | grep -F '"seventh":["next"]'
fi
if [[ $VERSION != after ]]; then
  exit 0
fi
# The check of two saves that read a month at once (#418) passes with this fix merged in.
cp .github/lev-615-ci/same-time-read.spec.ts tests/e2e/specs/
xvfb-run -a npm run test:e2e -- same-time-read.spec.ts --reporter=list 2>&1 | tee "$OUT/same-time-read.log" || status=$?
grep -E '^ +2 passed' "$OUT/same-time-read.log"
# Existing day-state E2E specs must continue passing.
xvfb-run -a npm run test:e2e -- write-comments.spec.ts edit-and-delete-comments.spec.ts restore-backup.spec.ts \
  move-reset-and-rerun-task.spec.ts --reporter=list 2>&1 | tee "$OUT/existing.log" || status=$?
exit "$status"
