set -euo pipefail
export TC266_PROOF="$PWD/evidence/observations.jsonl"
root="$PWD"
stage=isolation
trap 'echo "Stopped at $stage"' ERR
exec 2>"$HOME/diagnostics"
node -e 'const os=require("node:os"); if(os.homedir()!==process.env.HOME||os.homedir()===os.userInfo().homedir||Object.keys(process.env).some(k=>/KEY|TOKEN|SECRET|PASSWORD/i.test(k))) process.exit(1)'
stage=integration
base=5b4cbebff9ef32ae7df50e613bd31f65f943b010
pr=369e04a231b2944d87372a20aad13b9ce9a71c9e
old=d4b5497707b1baca0027521d8e4e7c93fc990918
test "$(git rev-parse HEAD^)" = 075e5a6ce244071476b2c75b4a31f374e92cad63
test "$(git rev-parse HEAD^^)" = "$base"
git diff --quiet "$base" HEAD -- . ':(exclude).github/tc266-pin.ts' ':(exclude).github/tc266-pin.sh' ':(exclude).github/workflows/tc266-pin.yml'
test "$(git merge-base "$base" "$pr")" = "$old"
tree="$(git merge-tree --write-tree "$base" "$pr")"
test "$tree" = 172e8fede999d1edfaa495400e8ec55c446a0603
export GIT_INDEX_FILE="$HOME/product-index"
git read-tree "$tree"
test "$(git write-tree)" = "$tree"
mkdir "$HOME/product"
git checkout-index --all --prefix="$HOME/product/"
unset GIT_INDEX_FILE
printf 'verification=%s\nbase=%s\npr=%s\nancestor=%s\nproductTree=%s\n' "$(git rev-parse HEAD)" "$base" "$pr" "$old" "$tree" | tee evidence/versions.txt

cd "$HOME/product"
stage=build
npm ci --ignore-scripts --no-audit --no-fund >"$HOME/packages"
npm run build >"$HOME/build"
stage=launcher
sed -e 's/return launch(options)$/return launchOnce(options)/' \
    -e 's/await launch(options, directories)/await launchOnce(options, directories)/' \
    -e 's/return process.platform === "darwin" ? \["--use-mock-keychain"\] : \[\]/return ["--use-mock-keychain"]/' \
    -e '/if (!opened) seedVaultFiles/a\  if (!opened) (options as any).observe(vaultDir)' \
    tests/e2e/obsidian/launch.ts > tests/e2e/obsidian/tc266-pin-launch.ts
for line in 'return launchOnce(options)' 'await launchOnce(options, directories)' 'return ["--use-mock-keychain"]' ').observe(vaultDir)'; do
  grep -Fq "$line" tests/e2e/obsidian/tc266-pin-launch.ts
done
cp "$root/.github/tc266-pin.ts" tests/e2e/specs/projects/tc266-pin.spec.ts
stage=listing
args=(specs/projects/tc266-pin.spec.ts --workers=1 --retries=0 --timeout=105000 --reporter=list)
npm run test:e2e -- "${args[@]}" --list >"$HOME/list"
grep -q '^Total: 1 test in 1 file' "$HOME/list"
grep -q 'tc266 pin retention with pending folders$' "$HOME/list"
echo 'tc266 pin retention with pending folders, listed=1 workers=1 retries=0' | tee "$root/evidence/result.txt"
stage=exercise
if xvfb-run -a -s "-screen 0 1600x1000x24" npm run test:e2e -- "${args[@]}" >"$HOME/run" 2>&1; then
  grep -q '1 passed' "$HOME/run"
  echo 'passed=1' | tee -a "$root/evidence/result.txt"
else
  echo 'failed=1' | tee -a "$root/evidence/result.txt"
  grep -Eo 'tc266-pin\.spec\.ts:[0-9]+:[0-9]+' "$HOME/run" | cut -d: -f2,3 | sort -u || true
  exit 1
fi
grep -q 'Downloading Obsidian 1.13.7' "$HOME/run" && echo 'Obsidian 1.13.7' | tee -a "$root/evidence/result.txt"
cat "$TC266_PROOF"
