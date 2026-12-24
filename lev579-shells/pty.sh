#!/usr/bin/env bash
# Real shells in the plugin's PTY wrapper, before and after the fix, and in a plain terminal, without Obsidian.
set -euo pipefail

scene="$(cd "$(dirname "$0")" && pwd)"
out="$GITHUB_WORKSPACE/out"
mkdir -p "$out"
cd "$GITHUB_WORKSPACE/subject"
git config --global --add safe.directory "$GITHUB_WORKSPACE/subject"
test "$(git rev-parse HEAD)" = "$BASE"

export REAL_HOME="$HOME"
HOME=$(mktemp -d)
export HOME USERPROFILE="$HOME" LANG=C.UTF-8 FORCE_COLOR=0
unset ZDOTDIR HISTFILE XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME
node -e 'const os=require("node:os"); if(os.homedir()!==process.env.HOME || os.homedir()===process.env.REAL_HOME) process.exit(1)'

npm ci --no-fund --no-audit --ignore-scripts
node "$scene/bundle.mjs" . "$out/base.cjs"
git apply --verbose "$scene/fix320.patch"
node "$scene/bundle.mjs" . "$out/fixed.cjs"
if cmp -s "$out/base.cjs" "$out/fixed.cjs"; then echo "the fix is not in the bundle" >&2; exit 1; fi

{ uname -a; ls -l /bin/sh; bash --version | head -1; /usr/bin/env --default-signal=INT true && echo "env: --default-signal works" || echo "env: no --default-signal"; } 2>&1 | tee "$out/system.log"

shells=()
for shell in /bin/bash /bin/zsh /bin/dash /usr/bin/fish; do
  if [ -x "$shell" ]; then shells+=("$shell"); fi
done
for piece in base fixed plain; do
  pids=()
  for shell in "${shells[@]}"; do
    name="$(basename "$shell")"
    node "$scene/probe.cjs" "$out/${piece/plain/fixed}.cjs" "$piece" "$out/$piece-$name.json" "$shell" > "$out/$piece-$name.log" 2>&1 &
    pids+=($!)
  done
  for pid in "${pids[@]}"; do wait "$pid"; done
done

status=0
node "$scene/compare.cjs" "$out" | tee "$out/table.md" || status=$?
if [ "${JEST:-}" = yes ]; then
  for file in terminal-ctrl-c.integration dispatchers/terminal-shell-handover.integration pty-supervisor-stdin.integration node-process-gateway-pty-linux.integration owner-watchdog.integration terminals-of-earlier-release.integration chat/terminal-pane-xterm; do
    npx jest --runInBand "tests/features/ai-task/$file.test.ts" 2>&1 | tee "$out/jest-${file//\//-}.log" || status=1
  done
fi
exit "$status"
