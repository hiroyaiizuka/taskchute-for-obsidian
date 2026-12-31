#!/usr/bin/env bash
set -euo pipefail

root="$PWD"
checked="$root/checked"
rm -rf "$checked"
mkdir -p "$checked"

case "${TC296_MODE:-}" in
  candidate) target_sha="${PRODUCT_SHA:?}" ;;
  development) target_sha="${DEVELOPMENT_SHA:?}" ;;
  *) echo "Invalid TC296_MODE" >&2; exit 1 ;;
esac

if [[ ! "$target_sha" =~ ^[0-9a-f]{40}$ ]]; then
  echo "Invalid target SHA" >&2
  exit 1
fi

test "$(id -u)" -ne 0
node - <<'NODE'
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
if (!process.env.HOME || path.resolve(os.homedir()) !== path.resolve(process.env.HOME)) {
  console.error("os.homedir() does not match isolated HOME");
  process.exit(1);
}
const own = fs.statSync(os.homedir(), { bigint: true });
const real = fs.statSync(os.userInfo().homedir, { bigint: true });
if (own.dev === real.dev && own.ino === real.ino) {
  console.error("Refusing to run against real account HOME");
  process.exit(1);
}
for (const k of Object.keys(process.env)) {
  if (/(?:KEY|TOKEN|SECRET|PASSWORD)/i.test(k)) {
    console.error("Refusing to run with secret-named env var present");
    process.exit(1);
  }
}
NODE

OBSIDIAN_VERSION="1.13.7"
e2e_cache="$HOME/e2e-cache"
mkdir -p "$e2e_cache"
export TASKCHUTE_E2E_CACHE="$e2e_cache"

appimage="$HOME/Obsidian-${OBSIDIAN_VERSION}.AppImage"
curl -fsSL --retry 3 \
  "https://github.com/obsidianmd/obsidian-releases/releases/download/v${OBSIDIAN_VERSION}/Obsidian-${OBSIDIAN_VERSION}.AppImage" \
  -o "$appimage"

node - "$appimage" "e0d8e0a611624de8c9c7dcd8a9e648279fb0a0d552faa1312b7e4f3a5fa72663" <<'NODE'
const crypto = require("node:crypto");
const fs = require("node:fs");
const [file, expected] = process.argv.slice(2);
const actual = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
if (actual.toLowerCase() !== expected.toLowerCase()) {
  console.error(`SHA-256 mismatch: expected ${expected}, got ${actual}`);
  process.exit(1);
}
NODE

chmod 0755 "$appimage"
obs_dir="$e2e_cache/obsidian-${OBSIDIAN_VERSION}"
mkdir -p "$obs_dir"
(cd "$obs_dir" && "$appimage" --appimage-extract >/dev/null)
rm -f "$appimage"
test -x "$obs_dir/squashfs-root/obsidian"

dest_dir="$HOME/checkout"
index_file="$HOME/git-index"
mkdir -p "$dest_dir"

resolved_commit="$(git --git-dir="$root/.git" rev-parse --verify "${target_sha}^{commit}")"
test "$resolved_commit" = "$target_sha"
expected_tree="$(git --git-dir="$root/.git" rev-parse --verify "${target_sha}^{tree}")"

GIT_INDEX_FILE="$index_file" git -c core.autocrlf=false -c core.filemode=false --git-dir="$root/.git" read-tree "$target_sha"
actual_tree="$(GIT_INDEX_FILE="$index_file" git -c core.autocrlf=false -c core.filemode=false --git-dir="$root/.git" write-tree)"
test "$actual_tree" = "$expected_tree"
GIT_INDEX_FILE="$index_file" git -c core.autocrlf=false -c core.filemode=false --git-dir="$root/.git" checkout-index --all --prefix="${dest_dir}/"
GIT_INDEX_FILE="$index_file" git -c core.autocrlf=false -c core.filemode=false --git-dir="$root/.git" --work-tree="$dest_dir" diff --quiet --exit-code "$target_sha"

mkdir -p "$dest_dir/tests/e2e/specs/recipes"
cp "$root/.github/tc296-visuals.spec.ts" "$dest_dir/tests/e2e/specs/recipes/tc296-visuals.spec.ts"

node - "$dest_dir/tests/e2e/obsidian/launch.ts" <<'NODE'
const fs = require("node:fs");
const target = process.argv[2];
const src = fs.readFileSync(target, "utf8");
const pattern = /return process\.platform === "darwin" \? \["--use-mock-keychain"\] : \[\]/;
const next = src.replace(pattern, 'return ["--use-mock-keychain"]');
if (next === src || !next.includes('return ["--use-mock-keychain"]')) {
  console.error("Could not patch platformArgs() in launch.ts");
  process.exit(1);
}
fs.writeFileSync(target, next);
NODE

GIT_INDEX_FILE="$index_file" git -c core.autocrlf=false -c core.filemode=false --git-dir="$root/.git" --work-tree="$dest_dir" diff --quiet --exit-code "$target_sha" -- \
  src main.ts styles.css manifest.json package.json package-lock.json esbuild.config.mjs tsconfig.json
rm -f "$index_file"

printf 'mode=%s\ntargetCommit=%s\ntargetTree=%s\nobsidian=linux-appimage-1.13.7\n' \
  "$TC296_MODE" "$resolved_commit" "$actual_tree" >"$checked/versions.txt"

cd "$dest_dir"
npm ci --ignore-scripts --no-audit --no-fund >/dev/null
npm run build >/dev/null
./node_modules/.bin/tsc -p tests/e2e/tsconfig.json --noEmit

if [ "$TC296_MODE" = "candidate" ]; then
  SPECS=(
    "specs/recipes/rename-running-note.spec.ts"
    "specs/recipes/reorder-steps.spec.ts"
    "specs/today/set-recipe-on-task.spec.ts"
    "specs/recipes/tc296-visuals.spec.ts"
  )
else
  SPECS=(
    "specs/recipes/tc296-visuals.spec.ts"
  )
fi

list_out="$(TASKCHUTE_E2E_SKIP_BUILD=1 npm run test:e2e -- "${SPECS[@]}" --workers=1 --retries=0 --list)"
printf '%s\n' "$list_out" | grep -Fq "Total:"

raw_json="$HOME/playwright-raw.json"
export TASKCHUTE_E2E_SKIP_BUILD=1
export TC296_ASSETS_DIR="$checked"
export PLAYWRIGHT_JSON_OUTPUT_NAME="$raw_json"
export PLAYWRIGHT_HTML_OPEN="never"

xvfb-run -a -s "-screen 0 1280x900x24" \
  nice -n 15 npm run test:e2e -- "${SPECS[@]}" --workers=1 --retries=0 --reporter=line,json

node - "$raw_json" "$checked/playwright-summary.json" "$TC296_MODE" "$resolved_commit" <<'NODE'
const fs = require("node:fs");
const [src, dst, mode, sha] = process.argv.slice(2);
const report = JSON.parse(fs.readFileSync(src, "utf8"));
const tests = [];
function walk(suite) {
  for (const spec of suite.specs || []) {
    for (const t of spec.tests || []) {
      const last = (t.results || [])[t.results.length - 1] || {};
      tests.push({
        title: spec.title,
        status: last.status || t.status || "unknown",
        durationMs: Number(last.duration || 0),
      });
    }
  }
  for (const child of suite.suites || []) walk(child);
}
for (const s of report.suites || []) walk(s);
if (!tests.length || tests.some((t) => t.status !== "passed")) {
  console.error("Not all tests passed", tests);
  process.exit(1);
}
fs.writeFileSync(dst, JSON.stringify({ mode, sha, total: tests.length, passed: tests.length, tests }, null, 2) + "\n");
NODE
