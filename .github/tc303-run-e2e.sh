#!/usr/bin/env bash
set -euo pipefail

root="$PWD"
base=edb1f05d31b705cd81e9d75ab9b31abfb67a2131
[[ "$PRODUCT_SHA" =~ ^[0-9a-f]{40}$ && "$PRODUCT_SHA" != "$base" ]]
[[ "$(git rev-parse --verify "${PRODUCT_SHA}^{commit}")" == "$PRODUCT_SHA" ]]
git merge-base --is-ancestor "$base" "$PRODUCT_SHA"

spec=specs/today/tc303-comment-failure.spec.ts
specs=("$spec")
case "$TC303_MODE" in
  base) target="$base" ;;
  candidate)
    target="$PRODUCT_SHA"
    specs+=(
      specs/today/write-comments.spec.ts
      specs/today/edit-and-delete-comments.spec.ts
      specs/app/keep-comment-changed-elsewhere.spec.ts
      specs/projects/record-comments-in-project-note.spec.ts
      specs/recipes/rename-running-note.spec.ts
    )
    ;;
  *) exit 1 ;;
esac

node - <<'NODE'
const fs = require("node:fs")
const os = require("node:os")
const home = fs.realpathSync(os.homedir())
if (process.getuid() === 0 || home !== process.env.HOME || home !== process.env.USERPROFILE ||
    home === fs.realpathSync(os.userInfo().homedir) ||
    Object.keys(process.env).some(k => /KEY|TOKEN|SECRET|PASSWORD/i.test(k))) {
  throw new Error("Expected a fresh unprivileged HOME and a clean environment")
}
NODE

version=1.13.7
export TASKCHUTE_E2E_CACHE="$HOME/cache"
app="$HOME/Obsidian-$version.AppImage"
dir="$TASKCHUTE_E2E_CACHE/obsidian-$version"
mkdir -p "$dir"
curl -fsSL --retry 3 -o "$app" \
  "https://github.com/obsidianmd/obsidian-releases/releases/download/v$version/Obsidian-$version.AppImage"
printf '%s  %s\n' e0d8e0a611624de8c9c7dcd8a9e648279fb0a0d552faa1312b7e4f3a5fa72663 "$app" | sha256sum -c -
chmod 700 "$app"
(cd "$dir" && "$app" --appimage-extract >/dev/null)
test -x "$dir/squashfs-root/obsidian"
export TASKCHUTE_E2E_OBSIDIAN_VERSION="$version"
export TASKCHUTE_E2E_SKIP_BUILD=1
export TC303_ASSETS="$HOME/frames"
mkdir "$TC303_ASSETS"

checks="$(git rev-parse HEAD)"
printf 'base=%s\ncandidate=%s\nchecks=%s\ntarget=%s\nobsidian=%s\n' \
  "$base" "$PRODUCT_SHA" "$checks" "$target" "$version" | tee "$HOME/versions.txt"
git worktree add --detach "$HOME/target" "$target"
cd "$HOME/target"
test "$(git rev-parse HEAD)" = "$target"
cp "$root/tests/e2e/$spec" "tests/e2e/$spec"
launch=tests/e2e/obsidian/launch.ts
sed -i 's/return process.platform === "darwin" ? \["--use-mock-keychain"\] : \[\]/return ["--use-mock-keychain"]/' "$launch"
grep -Fq 'return ["--use-mock-keychain"]' "$launch"
git diff --exit-code --quiet "$target" -- . ":(exclude)$launch" ":(exclude)tests/e2e/$spec"

npm ci --ignore-scripts --no-audit --no-fund >/dev/null
npm run build >/dev/null
./node_modules/.bin/tsc -p tests/e2e/tsconfig.json --noEmit

(( ${#specs[@]} > 0 ))
args=("${specs[@]}" --workers=1 --retries=0)
npm run test:e2e -- "${args[@]}" --list --reporter=list | tee "$HOME/list.txt"
grep -Eq '^Total: [1-9][0-9]* tests? in ' "$HOME/list.txt"
for file in "${specs[@]}"; do
  grep -Fq "  ${file#specs/}:" "$HOME/list.txt"
done
export PLAYWRIGHT_JSON_OUTPUT_NAME="$HOME/results.json"
xvfb-run -a -s "-screen 0 1280x900x24" npm run test:e2e -- "${args[@]}" --reporter=list,json
node "$root/.github/tc303-evidence.cjs" "$root/checked" "${specs[@]}"
