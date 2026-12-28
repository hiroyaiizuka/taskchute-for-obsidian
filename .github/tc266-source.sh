set -euo pipefail
export TC266_PROOF="$PWD/evidence/observations.jsonl"
root="$PWD"
stage=isolation
trap 'echo "Stopped at $stage"' ERR
exec 2>"$HOME/diagnostics"
node -e 'const os=require("node:os"); if(os.homedir()!==process.env.HOME||os.homedir()===os.userInfo().homedir||Object.keys(process.env).some(k=>/KEY|TOKEN|SECRET|PASSWORD/i.test(k))) process.exit(1)'
stage=integration
base=5923dbe0ea9adee265919909488dea045ddb1951
pr=369e04a231b2944d87372a20aad13b9ce9a71c9e
old=d4b5497707b1baca0027521d8e4e7c93fc990918
test "$(git rev-parse HEAD^)" = "128b75871da3b4be6b5a9d150c435eec820c8e19"
test "$(git rev-parse HEAD^^)" = "$base"
git diff --quiet "$base" HEAD -- . ':(exclude).github/tc266-source.ts' ':(exclude).github/tc266-source.sh' ':(exclude).github/workflows/tc266-source.yml' ':(exclude).github/tc266-log.patch'
test "$(git merge-base "$base" "$pr")" = "$old"
tree="$(git merge-tree --write-tree "$base" "$pr")"
test "$tree" = 640c287b7cc2e07d85f50c1d2baa47f4faccb60d
export TC266_SOURCES="$HOME/source-index"
git ls-tree -r --name-only "$tree" -- src | grep '\.ts$' >"$TC266_SOURCES"
export GIT_INDEX_FILE="$HOME/product-index"
git read-tree "$tree"
test "$(git write-tree)" = "$tree"
git apply --cached .github/tc266-log.patch
candidate="$(git write-tree)"
test "$candidate" = 68178ecbbe5dc385b9a451c5d0997451e042c370
mkdir "$HOME/product"
git checkout-index --all --prefix="$HOME/product/"
unset GIT_INDEX_FILE
printf 'verification=%s\nbase=%s\npr=%s\nancestor=%s\nproductTree=%s\ncandidateTree=%s\n' "$(git rev-parse HEAD)" "$base" "$pr" "$old" "$tree" "$candidate" | tee evidence/versions.txt

cd "$HOME/product"
stage=build
npm ci --ignore-scripts --no-audit --no-fund >"$HOME/packages"
npm run build >"$HOME/build"
cp main.js "$HOME/production"
sed 's/sourcemap: (prod || pluginDir) ? false : "inline"/sourcemap: "external"/' esbuild.config.mjs > tc266-source-map.mjs
node tc266-source-map.mjs production >"$HOME/build-map"
cmp -s main.js "$HOME/production"
test -s main.js.map
echo 'productionBytesMatch=true' | tee -a "$root/evidence/versions.txt"
stage=launcher
sed -e 's/return launch(options)$/return launchOnce(options)/' \
    -e 's/await launch(options, directories)/await launchOnce(options, directories)/' \
    -e 's/return process.platform === "darwin" ? \["--use-mock-keychain"\] : \[\]/return ["--use-mock-keychain"]/' \
    -e '/if (!opened) seedVaultFiles/a\  if (!opened) (options as any).observe(vaultDir)' \
    -e '/await page.reload()/i\    await (options as any).trace(page)' \
    tests/e2e/obsidian/launch.ts > tests/e2e/obsidian/tc266-source-launch.ts
for line in 'return launchOnce(options)' 'await launchOnce(options, directories)' 'return ["--use-mock-keychain"]' ').observe(vaultDir)' ').trace(page)'; do
  grep -Fq "$line" tests/e2e/obsidian/tc266-source-launch.ts
done
cp "$root/.github/tc266-source.ts" tests/e2e/specs/projects/tc266-source.spec.ts
stage=listing
args=(specs/projects/tc266-source.spec.ts --workers=1 --retries=0 --timeout=105000 --reporter=list)
npm run test:e2e -- "${args[@]}" --list >"$HOME/list"
grep -q '^Total: 1 test in 1 file' "$HOME/list"
grep -q 'tc266 warning origins and log selection$' "$HOME/list"
echo 'tc266 warning origins and log selection, listed=1 workers=1 retries=0' | tee "$root/evidence/result.txt"
stage=exercise
if xvfb-run -a -s "-screen 0 1600x1000x24" npm run test:e2e -- "${args[@]}" >"$HOME/run" 2>&1; then
  grep -q '1 passed' "$HOME/run"
  echo 'passed=1' | tee -a "$root/evidence/result.txt"
else
  echo 'failed=1' | tee -a "$root/evidence/result.txt"
  grep -Eo 'tc266-source\.spec\.ts:[0-9]+:[0-9]+' "$HOME/run" | cut -d: -f2,3 | sort -u || true
  exit 1
fi
grep -q 'Downloading Obsidian 1.13.7' "$HOME/run" && echo 'Obsidian 1.13.7' | tee -a "$root/evidence/result.txt"
cat "$TC266_PROOF"
