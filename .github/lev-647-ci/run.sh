#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux ]] || exit 1
mkdir -p "$OUT"
real_home=$HOME
HOME=$(mktemp -d /tmp/lev647-home.XXXXXX)
export HOME SHELL=/bin/bash LANG=C.UTF-8
unset XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME ZDOTDIR HISTFILE USERPROFILE
unset TCO_TASK_ID TCO_RUN_ID TCO_VAULT_PATH
REAL_HOME=$real_home node -e '
  const os = require("node:os")
  const home = os.homedir()
  if (home === process.env.REAL_HOME || home === os.userInfo().homedir || !home.startsWith("/tmp/lev647-home.")) process.exit(1)
'
head=$(cat .github/lev-647-ci/head.txt)
git merge-base --is-ancestor "$head" HEAD
git diff --exit-code "$head" HEAD -- . ':(exclude).github/lev-647-ci/**' ':(exclude).github/workflows/lev-647-unapplied-proposal.yml'
case "$VERSION" in
  before) subject=d7d5667d4c1add243d8ed1067fc0c520849c55ba ;;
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

sed -i 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -F '["--use-mock-keychain", "--no-sandbox",' tests/e2e/obsidian/launch.ts
cp .github/lev-647-ci/inbox.spec.ts tests/e2e/specs/goals/lev647.spec.ts
status=0
xvfb-run -a npm run test:e2e -- specs/goals/lev647.spec.ts --reporter=list 2>&1 | tee "$OUT/e2e.log" || status=$?
if [[ $VERSION == after ]]; then
  cd "$OUT"
  font=$(fc-match -f '%{file}' 'Noto Sans CJK JP')
  test -f "$font"
  frames=(disabled enabled arrived late second-tick)
  labels=("1   プラグインを停止" "2   再読込が完了   /   受信箱に未反映の候補なし" "3   合成の AI 案が受信箱に到着" "4   再読込から約 30 秒後   /   宛先とパスを通知" "5   次の確認時   /   同じ案の再通知なし")
  repeats=(9 12 14 55 11)
  mkdir "$HOME/frames"
  cd "$HOME/frames"
  n=0
  for i in 0 1 2 3 4; do
    ffmpeg -loglevel error -y -i "$OUT/after-${frames[$i]}.png" -vf "pad=iw:ih+60:0:0:color=0x192D44,drawtext=fontfile=$font:text='${labels[$i]}':x=26:y=h-42:fontsize=23:fontcolor=white" -frames:v 1 "step$i.png"
    if [[ $i == 3 ]]; then
      for k in {0..9}; do
        ffmpeg -loglevel error -y -i "$OUT/after-poll$k.png" -vf "pad=iw:ih+60:0:0:color=0x192D44,drawtext=fontfile=$font:text='${labels[$i]}':x=26:y=h-42:fontsize=23:fontcolor=white" -frames:v 1 "$(printf 'gif-%03d.png' "$n")"
        n=$((n+1))
      done
    fi
    for ((j=0; j<repeats[i]; j++)); do
      ln "step$i.png" "$(printf 'gif-%03d.png' "$n")"
      n=$((n+1))
    done
  done
  ffmpeg -loglevel error -y -framerate 10 -i gif-%03d.png -filter_complex 'split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=bayer' -loop 0 "$OUT/after-delayed.gif"
fi
exit "$status"
