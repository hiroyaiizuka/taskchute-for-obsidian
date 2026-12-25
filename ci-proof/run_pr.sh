#!/usr/bin/env bash
# Lives on ci/lev-749-terminal-tabs only. Checks the pull request from a checkout of its own tip,
# with its own tests. PART: pr-tokyo, pr-utc, pr-proofs, pr-full.
set -euo pipefail
TIP=c78728a8bf405102ce213385606ab3113cb5c270
BASE=4ed041c7e757ae404f2e50931d2f75b51f23929c
TIP515=6693a665da9eb9ca08a3d92893896b3f5957c833
SPEC=specs/ai-pane/terminal-tabs.spec.ts
NAME="turning AI off asks first"

checkout() { # folder, commit
  git worktree add --detach "$1" "$2"
  ln -s "$PWD/node_modules" "$1/node_modules"
}
build() { # folder, name
  (cd "$1" && npm run build) > "$PROOF/build-$2.log" 2>&1
}
drive() { # folder, name, zone, playwright arguments
  local dir=$1 name=$2 zone=$3
  shift 3
  echo "::group::$name $zone $(date -u)"
  (cd "$dir" && TZ="$zone" TASKCHUTE_E2E_SKIP_BUILD=1 PLAYWRIGHT_JSON_OUTPUT_NAME="$PROOF/$name.json" \
    xvfb-run -a npm run test:e2e -- "$@" --reporter=list,json 2>&1 | tee "$PROOF/$name.log") || true
  echo "::endgroup::"
}

dir="$RUNNER_TEMP/pr"
checkout "$dir" "$TIP"
git diff --stat "$BASE" "$TIP" | tee "$PROOF/diff.txt"
build "$dir" tip

case "$PART" in
  pr-tokyo) drive "$dir" after-tokyo Asia/Tokyo "$SPEC" --repeat-each=20 ;;
  pr-utc) drive "$dir" after-utc UTC "$SPEC" --repeat-each=20 ;;
  pr-full) drive "$dir" full Asia/Tokyo ;;
  pr-pairs-*)
    before="$RUNNER_TEMP/before"
    checkout "$before" "$BASE"
    build "$before" before
    for i in 1 2 3 4; do
      drive "$before" "before-$i" Asia/Tokyo "$SPEC" --grep "$NAME" --repeat-each=12
      drive "$dir" "after-$i" Asia/Tokyo "$SPEC" --grep "$NAME" --repeat-each=12
    done
    ;;
  pr-proofs)
    before="$RUNNER_TEMP/before"
    checkout "$before" "$BASE"
    build "$before" before
    # Turn about, on the same machine.
    for i in 1 2; do
      drive "$before" "before-$i" Asia/Tokyo "$SPEC" --grep "$NAME" --repeat-each=12
      drive "$dir" "after-$i" Asia/Tokyo "$SPEC" --grep "$NAME" --repeat-each=12
    done

    file=src/settings/services/aiTaskLifecycle.ts
    break_product() { # name, text, replacement
      local broken="$RUNNER_TEMP/$1"
      checkout "$broken" "$TIP"
      node -e '
        const fs = require("node:fs"); const [file, from, to] = process.argv.slice(1); const text = fs.readFileSync(file, "utf8")
        if (text.split(from).length !== 2) throw new Error("not found once")
        fs.writeFileSync(file, text.replace(from, to))' "$broken/$file" "$2" "$3"
      git -C "$broken" diff | tee "$PROOF/$1.diff"
      build "$broken" "$1"
      drive "$broken" "$1" Asia/Tokyo "$SPEC" --grep "$NAME"
    }
    break_product broken-does-not-ask "    if (isBusy) {" "    if (!isBusy) {"
    break_product broken-cancel-stops-ai "if (!confirmed || !guard.isNewest(plugin, request)) return" "if (!guard.isNewest(plugin, request)) return"

    with515="$RUNNER_TEMP/with515"
    git cat-file -e "$TIP515" 2>/dev/null || git fetch -q origin "$TIP515"
    checkout "$with515" "$TIP"
    export GIT_AUTHOR_NAME=ci GIT_AUTHOR_EMAIL=ci@example.invalid GIT_COMMITTER_NAME=ci GIT_COMMITTER_EMAIL=ci@example.invalid
    git -C "$with515" merge --no-edit "$TIP515"
    git -C "$with515" log -1 --format='%H %P' | tee "$PROOF/with515.txt"
    build "$with515" with515
    drive "$with515" with515 Asia/Tokyo "$SPEC" --repeat-each=5
    ;;
esac

node -e '
  const fs = require("node:fs")
  for (const file of process.argv.slice(1)) {
    const { stats, errors, suites } = JSON.parse(fs.readFileSync(file, "utf8"))
    console.log(file.split("/").pop(), "passed", stats.expected, "failed", stats.unexpected, "skipped", stats.skipped, "flaky", stats.flaky, "outside", errors.length)
    const walk = (suite) => { for (const s of suite.suites ?? []) walk(s); for (const spec of suite.specs ?? []) for (const t of spec.tests) for (const r of t.results) if (r.status !== "passed" && r.status !== "skipped") console.log("  x", spec.file + ":" + spec.line, r.status, (r.errors[0]?.message ?? "").replace(/\u001b\[\d+m/g, "").replace(/\s+/g, " ").slice(0, 300)) }
    suites.forEach(walk)
  }' "$PROOF"/*.json | tee "$PROOF/summary.txt"
