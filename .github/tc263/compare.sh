#!/usr/bin/env bash
set -euo pipefail
out="$PWD/evidence"
case "$VERSION" in
  product) sha=2df3e196e2e13aebe2cd21662db8778cd3d76028 ;;
  merged) sha=95d4866af010f9167103c345e87a83b8cee4bef2 ;;
  development) sha=544e72b6048daca4358503d63ee728696bb3a4cc ;;
  before-571) sha=1b114c9e1b634e21824b07e332ebf7ee8a02f8b7 ;;
  *) exit 1 ;;
esac
repeat=3
shard=()
case "$PART" in
  pane) specs=(ai-pane/keep-timer-when-obsidian-closes ai-pane/leave-nothing-after-background-start
    ai-pane/leave-stuck-start ai-pane/stop-one-row-of-note ai-pane/terminal-tabs) ;;
  screens) specs=(app/load-plugin projects/keep-instructions-changed-elsewhere settings/keep-restorable-backup
    settings/switch-language settings/turn-on-goals tree/browse-goal-tree) ;;
  proposal) specs=(goals/review-ai-proposal); repeat=10 ;;
  reopen-[1-4]) specs=(goals/review-ai-proposal); repeat=30; shard=(-g 'A review closed without a choice is offered when Obsidian opens again') ;;
  notes) specs=(projects/project-comments); repeat=8 ;;
  align) specs=(today/align-task-rows); repeat=2 ;;
  full-[1-4]) specs=(); repeat=1; shard=(--shard="${PART#full-}/4") ;;
  *) exit 1 ;;
esac
mkdir "$HOME/subject"
git archive "$sha" | tar -x -C "$HOME/subject"
echo "$VERSION $sha $PART" > "$out/version.txt"
cd "$HOME/subject"
files=()
for spec in ${specs[@]+"${specs[@]}"}; do
  test -f "tests/e2e/specs/$spec.spec.ts"
  files+=("specs/$spec.spec.ts")
done
npm ci --ignore-scripts --no-audit --no-fund > "$HOME/install.log" 2>&1
export TASKCHUTE_E2E_CACHE="$HOME/cache"
dir="$TASKCHUTE_E2E_CACHE/obsidian-1.13.7"
mkdir -p "$dir"
curl -fsSL --retry 2 https://github.com/obsidianmd/obsidian-releases/releases/download/v1.13.7/Obsidian-1.13.7.AppImage -o "$HOME/app"
echo "e0d8e0a611624de8c9c7dcd8a9e648279fb0a0d552faa1312b7e4f3a5fa72663  $HOME/app" | sha256sum -c - >/dev/null
chmod 700 "$HOME/app"
(cd "$dir" && "$HOME/app" --appimage-extract >/dev/null)
code=0
PLAYWRIGHT_JSON_OUTPUT_FILE="$out/report.json" xvfb-run -a -s "-screen 0 1600x1000x24" \
  npm run test:e2e -- --retries=0 --repeat-each="$repeat" --reporter=list,json ${shard[@]+"${shard[@]}"} ${files[@]+"${files[@]}"} > "$out/list.txt" 2>&1 || code=$?
exit "$code"
