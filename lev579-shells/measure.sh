#!/usr/bin/env bash
# Usage: measure.sh <fish|dash>   Measures only, without Obsidian and without an AI.
set -euo pipefail

scene="$GITHUB_WORKSPACE/scene/lev579-shells"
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

{
  uname -a
  grep PRETTY_NAME /etc/os-release
  ls -l /bin/sh /bin/dash
  if command -v rpm > /dev/null; then rpm -q dash util-linux coreutils; else dpkg-query -W dash fish util-linux coreutils; fi
} 2>&1 | tee "$out/system.log" || true

status=0
if [ "$1" = fish ]; then
  # What fish itself says about when it makes them.
  fish --no-config -c 'functions __fish_config_interactive' > "$out/fish-config-interactive.txt" 2>&1 || true
  grep -n -B4 -A25 generated_completions "$out/fish-config-interactive.txt" | tee "$out/fish-source.txt" || true
  node "$scene/fish.cjs" "$out/fixed.cjs" "$out" || status=1
fi
# On Ubuntu as well, for a dash where the fix made it better.
python3 "$scene/dash.py" /bin/dash "$out/base.cjs" "$out/fixed.cjs" "$out" || status=1
exit "$status"
