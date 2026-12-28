set -euo pipefail
export TC266_PROOF="$PWD/evidence/observations.jsonl"
root="$PWD"
stage=isolation
trap 'echo "Stopped at $stage"' ERR
exec 2>"$HOME/diagnostics"
node -e 'const os=require("node:os"); if(os.homedir()!==process.env.HOME||os.homedir()===os.userInfo().homedir||Object.keys(process.env).some(k=>/KEY|TOKEN|SECRET|PASSWORD/i.test(k))) process.exit(1)'
stage=integration
base=57664809c466b38cc222f052d57f26c9586d4d61
pr=192d4876257364a3beecb0e55956619bd500a2a1
old=d4b5497707b1baca0027521d8e4e7c93fc990918
prior=aa0e2a125cf8f87fa8909faa0d97f113336d96c3
test "$(git rev-parse HEAD^)" = "$prior"
git diff --quiet "$prior" HEAD -- . ':(exclude).github/tc266-source.sh'
test "$(git merge-base "$base" "$pr")" = "$old"
tree="$(git merge-tree --write-tree "$base" "$pr")"
test "$tree" = 2a5a48320ed83c4f5f2ba22c8a5fe3aa0894677f
src="$(git rev-parse "$tree:src")"
test "$src" = a757ad84b0f5e93d36c5e5a46188aa33a40e9847
export GIT_INDEX_FILE="$HOME/product-index"
git read-tree "$tree"
test "$(git write-tree)" = "$tree"
mkdir "$HOME/product"
git checkout-index --all --prefix="$HOME/product/"
unset GIT_INDEX_FILE
printf 'verification=%s\nbase=%s\npr=%s\nancestor=%s\nproductTree=%s\nsourceTree=%s\n' "$(git rev-parse HEAD)" "$base" "$pr" "$old" "$tree" "$src" | tee evidence/versions.txt

cd "$HOME/product"
stage=build
npm ci --ignore-scripts --no-audit --no-fund >"$HOME/packages"
npm run build >"$HOME/build"
stage=probe
node - "$root/.github/tc266-probe.js" <<'NODE'
const fs = require("node:fs")
const js = fs.readFileSync("main.js","utf8")
const key = "enqueueReconcile(){"
if (js.split(key).length !== 2) process.exit(1)
const prefix = fs.readFileSync(process.argv[2],"utf8") + "\n"
const probe = "window.tc266.arm(this);"
const output = prefix + js.replace(key,key+probe)
if (output.slice(prefix.length).replace(probe,"") !== js) process.exit(1)
fs.writeFileSync("main.js",output)
NODE
node --check main.js
echo 'probeReversible=true' | tee -a "$root/evidence/versions.txt"
stage=launcher
sed -e 's/return launch(options)$/return launchOnce(options)/' \
    -e 's/await launch(options, directories)/await launchOnce(options, directories)/' \
    -e 's/return process.platform === "darwin" ? \["--use-mock-keychain"\] : \[\]/return ["--use-mock-keychain"]/' \
    -e '/if (!opened) seedVaultFiles/a\  if (opened) (options as any).beforeRestore(vaultDir)' \
    -e 's/^    await page.reload()/    if (!opened) await page.reload()/' \
    tests/e2e/obsidian/launch.ts > tests/e2e/obsidian/tc266-source-launch.ts
for line in 'return launchOnce(options)' 'await launchOnce(options, directories)' 'return ["--use-mock-keychain"]' ').beforeRestore(vaultDir)' 'if (!opened) await page.reload()'; do
  grep -Fq "$line" tests/e2e/obsidian/tc266-source-launch.ts
done
cp "$root/.github/tc266-restore.ts" tests/e2e/specs/log/tc266-source.spec.ts
stage=listing
args=(specs/log/tc266-source.spec.ts --workers=1 --retries=0 --timeout=105000 --reporter=list)
npm run test:e2e -- "${args[@]}" --list >"$HOME/list"
grep -q '^Total: 1 test in 1 file' "$HOME/list"
grep -q 'tc266 restore with pending deltas$' "$HOME/list"
echo 'tc266 restore with pending deltas, listed=1 workers=1 retries=0' | tee -a "$root/evidence/result.txt"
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
