#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux && ${GITHUB_REF:-} == refs/heads/ci/home143-095c1d64 ]] || exit 1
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
test "$head" = "10ee8080e1b223c27a6a43003b7bf96865047329"
git merge-base --is-ancestor "$head" HEAD
git diff --exit-code "$head" HEAD -- . ':!.github/lev-648-ci/' ':!.github/workflows/lev-648-project-update-confirm.yml'
case "$VERSION" in
  before) subject=8861b5adbd50ef38aa1ccbdb624e229c628d962d ;;
  after) subject=$head ;;
  *) exit 1 ;;
esac
[[ $UI_LANG == ja || $UI_LANG == en ]] || exit 1
[[ $SUITE == review || $SUITE == failures ]] || exit 1
export TASKCHUTE_E2E_OBSIDIAN_VERSION=1.13.7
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
  echo "Product commit: $subject"
  sha256sum "$TASKCHUTE_E2E_PLUGIN_DIR"/* "$ci"/review.spec.ts
} | tee "$OUT/versions.txt"
sed -i 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -F '["--use-mock-keychain", "--no-sandbox",' tests/e2e/obsidian/launch.ts
cp "$ci/review.spec.ts" tests/e2e/specs/goals/lev648-review.spec.ts
xvfb-run -a npm run test:e2e -- specs/goals/lev648-review.spec.ts --reporter=list 2>&1 | tee "$OUT/obsidian.log"
grep -E ' +[0-9]+ passed' "$OUT/obsidian.log"
if [[ $SUITE == review && $VERSION == after ]]; then
  frames="$HOME/frames"
  mkdir "$frames"
  names=(initial selected pressed result)
  times=(8 6 1 10)
  n=0
  for i in "${!names[@]}"; do
    for ((j=0; j<times[i]; j++)); do
      ln "$OUT/$UI_LANG-${names[$i]}.png" "$(printf '%s/shot-%03d.png' "$frames" "$n")"
      n=$((n+1))
    done
  done
  ffmpeg -v error -framerate 3 -i "$frames/shot-%03d.png" -filter_complex 'split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=bayer' -loop 0 "$OUT/$UI_LANG-review.gif"
fi
