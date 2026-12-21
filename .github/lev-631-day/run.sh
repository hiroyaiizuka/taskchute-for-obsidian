#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux ]]
base=ff79c6830da5aece2ac21a9ff6aa3305d0dfc854
dir=.github/lev-631-day
read -r subject tree < "$dir/target"
[[ $subject =~ ^[a-f0-9]{40}$ && $tree =~ ^[a-f0-9]{40}$ ]]
test "$(git rev-parse "$subject^{tree}")" = "$tree"
test "$(git show -s --format=%P "$base")" = '0edb7751a54a7ed994716b9c9e2fc229692d8968 15afb530b0bf82cc6383e242923cf51312300bd5'
git diff --exit-code "$base" HEAD -- . ':(exclude).github/lev-631-day/**' ':(exclude).github/workflows/lev-631-day-restore.yml'
git merge-base --is-ancestor "$base" "$subject"
git diff --exit-code "$base" "$subject" -- . ':(exclude)src/services/DayStatePersistenceService.ts' ':(exclude)tests/services/**'
mkdir out
git show -s --format='%H tree %T parents %P' HEAD "$base" "$subject" | tee out/revisions.txt
HOME=$(mktemp -d /tmp/day-check.XXXXXX)
export HOME USERPROFILE=$HOME SHELL=/bin/bash LANG=C.UTF-8
unset HISTFILE ZDOTDIR XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME
node -e 'const os=require("node:os"); if (!os.homedir().startsWith("/tmp/day-check.") || os.homedir()===os.userInfo().homedir) process.exit(1)'
git worktree add --detach "$HOME/source" "$subject"
test "$(git -C "$HOME/source" rev-parse HEAD)" = "$subject"
test "$(git -C "$HOME/source" write-tree)" = "$tree"
(
  cd "$HOME/source"
  npm ci --ignore-scripts --no-fund --no-audit
  npm run build
  sha256sum main.js styles.css manifest.json
) | tee out/build.log
ln -s "$HOME/source/node_modules" node_modules
export TASKCHUTE_E2E_PLUGIN_DIR="$HOME/source"
sed -i 's/\["--no-sandbox",/["--use-mock-keychain", "--no-sandbox",/' tests/e2e/obsidian/launch.ts
grep -F '["--use-mock-keychain", "--no-sandbox",' tests/e2e/obsidian/launch.ts
cp "$dir/day-conflicts.spec.ts" tests/e2e/specs/
if [[ $subject == "$base" ]]; then
  export DAY_CONTROL=1
  xvfb-run -a npm run test:e2e -- day-conflicts.spec.ts --reporter=list 2>&1 | tee out/control.log
  grep -E '^ +3 passed' out/control.log
  exit
fi
git merge-base --is-ancestor 1d5127d525a405bf87f0630853bdf6122e4f7579 "$subject"
if [[ $subject == 381c135628122d4fed41acdbc2c02332bf9bedcf ]]; then
  export DAY_CONTROL=6
  xvfb-run -a npm run test:e2e -- day-conflicts.spec.ts --reporter=list 2>&1 | tee out/changes.log
  grep -E '^ +2 passed' out/changes.log
  exit
fi
if [[ $subject == 39a567a7bb83dc5ff4726479f7217ac21aa12ff4 ]]; then
  export DAY_CONTROL=5
  xvfb-run -a npm run test:e2e -- day-conflicts.spec.ts --reporter=list 2>&1 | tee out/rename.log
  grep -E '^ +2 passed' out/rename.log
  exit
fi
if [[ $subject == d33869e61605127d1bb2a6864bd43fcebca74b4c ]]; then
  export DAY_CONTROL=4
  xvfb-run -a npm run test:e2e -- day-conflicts.spec.ts --reporter=list 2>&1 | tee out/notification.log
  grep -E '^ +5 passed' out/notification.log
  exit
fi
if [[ $subject == 25184897197767905ab4104b6441571f5251788f ]]; then
  export DAY_CONTROL=3
  xvfb-run -a npm run test:e2e -- day-conflicts.spec.ts --reporter=list 2>&1 | tee out/sync.log
  grep -E '^ +2 passed' out/sync.log
  exit
fi
if [[ $subject == 6dfa0971b5abcdbbce99c4bf42a2720d99dc6ac3 ]]; then
  export DAY_CONTROL=2
  xvfb-run -a npm run test:e2e -- day-conflicts.spec.ts --reporter=list 2>&1 | tee out/overlaps.log
  grep -E '^ +7 passed' out/overlaps.log
  exit
fi
git show -s --format='%H tree %T parents %P' "$(git rev-list --merges --first-parent "$base..$subject" | tail -1)" | tee -a out/revisions.txt
for task in test:unit typecheck lint; do
  (cd "$HOME/source" && npm run "$task") 2>&1 | tee "out/${task//:/-}.log"
done
export OUT="$PWD/out"
perView=bc30aacb75b73b3a7d3dfcbb3f4a1c8b5580eddb:.github/lev-615-ci
specs=tests/e2e/specs
git show "$perView/partial-read.spec.ts" > "$specs/partial-read.spec.ts"
git show "$perView/same-time-read.spec.ts" > "$specs/same-time-read.spec.ts"
{
  git show "$perView/per-view.spec.ts"
  git show "$perView/review-cases.ts"
  git show "$perView/cache-clear.ts"
  echo 'runCacheClear(true)'
  echo 'runCacheClear(true, true)'
  git show "$perView/third-view.ts"
  echo 'thirdView(true)'
} > "$specs/per-view.spec.ts"
git show 5f88c90182c20785bf174b2e9d0b62c1029a4186:.github/lev-631-ci/reread-after-write.spec.ts > "$specs/reread-after-write.spec.ts"
xvfb-run -a npm run test:e2e -- --reporter=list 2>&1 | tee out/all.log
grep -E '^ +[0-9]+ passed' out/all.log
