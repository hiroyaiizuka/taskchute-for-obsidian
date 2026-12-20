#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux && ${GITHUB_REF:-} == refs/heads/ci/home142-095c1d64 ]] || exit 1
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
ci=.github/home142-ci
head=$(cat "$ci/head.txt")
test "$head" = "7cf017704798c32638ae57c04c93c2cca75df375"
git merge-base --is-ancestor "$head" HEAD
git diff --exit-code "$head" HEAD -- . ':!.github/home142-ci/' ':!.github/workflows/home142-inbox.yml'
case "$VERSION" in
  before) subject=10ee8080e1b223c27a6a43003b7bf96865047329 ;;
  after) subject=$head ;;
  *) exit 1 ;;
esac
for sha in 8861b5adbd50ef38aa1ccbdb624e229c628d962d 10ee8080e1b223c27a6a43003b7bf96865047329 b8db85050f9856f4a90b5fd187ccbeb03f555929; do
  git merge-base --is-ancestor "$sha" "$head"
  test "$(git merge-tree --write-tree "$sha" "$head")" = "$(git rev-parse "$head^{tree}")"
done
[[ $UI_LANG == ja || $UI_LANG == en || $UI_LANG == multi ]] || exit 1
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
  sha256sum "$TASKCHUTE_E2E_PLUGIN_DIR"/* "$ci"/*.spec.ts
} | tee "$OUT/versions.txt"
sed -i 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -F '["--use-mock-keychain", "--no-sandbox",' tests/e2e/obsidian/launch.ts
sessions=specs/goals/record-ai-sessions-as-tasks.spec.ts
case "$SUITE" in
  recheck-*)
    trial=specs/goals/recheck.spec.ts
    sed '/^interface Entry {/,$d' "tests/e2e/$sessions" > "tests/e2e/$trial"
    sed '/^test("task session/,$d' "$ci/trial.spec.ts" >> "tests/e2e/$trial"
    cat "$ci/recheck.spec.ts" >> "tests/e2e/$trial"
    args=("$trial" --fully-parallel --workers=1 --shard="${SUITE#recheck-}/4") ;;
  trial)
    # Use the very same CLI, run history and task helpers as the regression.
    trial=specs/goals/release-3110-trial.spec.ts
    sed '/^interface Entry {/,$d' "tests/e2e/$sessions" > "tests/e2e/$trial"
    cat "$ci/trial.spec.ts" >> "tests/e2e/$trial"
    args=("$trial") ;;
  review|failures|select)
    file=review
    if [[ $SUITE == select ]]; then file=select; fi
    cp "$ci/$file.spec.ts" "tests/e2e/specs/goals/home142-$file.spec.ts"
    args=("specs/goals/home142-$file.spec.ts") ;;
  *) exit 1 ;;
esac
status=0
xvfb-run -a -s "-screen 0 1600x1100x24" npm run test:e2e -- "${args[@]}" --reporter=list 2>&1 | tee out/e2e.log || status=$?
if [[ $VERSION == after && $SUITE == select ]]; then
  for lang in "$UI_LANG"; do
    frames="$HOME/frames-$lang"
    mkdir "$frames"
    names=(notice initial modal pressed result retry)
    times=(6 6 7 1 7 6)
    n=0
    for i in "${!names[@]}"; do
      shot="$OUT/selective-$lang-${names[$i]}.png"
      if [[ ! -f "$shot" ]]; then status=1; continue 2; fi
      for ((j=0; j<times[i]; j++)); do
        ln "$shot" "$(printf '%s/shot-%03d.png' "$frames" "$n")"
        n=$((n+1))
      done
    done
    ffmpeg -v error -framerate 3 -i "$frames/shot-%03d.png" -filter_complex 'split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=bayer' -loop 0 "$OUT/selective-$lang.gif"
  done
fi
exit "$status"
