set -euo pipefail
export TC266_OBSERVATIONS="$PWD/evidence/observations.jsonl"
export TC266_RESULT="$PWD/evidence/result.txt"
root="$PWD"
stage=isolation
trap 'echo "Stopped at $stage" | tee -a "$root/evidence/result.txt"' ERR
exec 2>"$HOME/diagnostics"

test "$(id -u)" -ne 0
node -e 'const os=require("node:os"); if(os.homedir()!==process.env.HOME||os.homedir()===os.userInfo().homedir||Object.keys(process.env).some(k=>/KEY|TOKEN|SECRET|PASSWORD/i.test(k))) process.exit(1)'

stage=restore
ref=d143eae441f5703e5ed9129a4af0ecf0a2cd0617
base=f3b365c07a130fd19ab37838dc692a41363eba6b
pr=1dbdcb79398418a4c61d3e792f7b4d68d9c79394
first=07271c7c5dc2654185cead183baefbbe457bda80
target=db28cb6fb5ae22f301eacf41df7ff645100061d2
tree=e56384ad1df6d8ffceab7fdd2e9a70c26c1979ee
test "$(git show -s --format=%P HEAD)" = "$ref"
test "$(git rev-parse origin/release/3.2.0)" = "$base"
test "$(git rev-parse origin/hiroyaiizuka/tc266-folder-exit)" = "$pr"
git diff --quiet "$ref" HEAD -- . \
  ':(exclude).github/workflows/tc266-e5055-linux.yml' \
  ':(exclude).github/tc266-e5055-product.patch' \
  ':(exclude).github/tc266-e5055-adapter.sh' \
  ':(exclude).github/tc266-e5055-stage1.ts' \
  ':(exclude).github/tc266-e5055-observer.cjs'
restore() (
  export GIT_INDEX_FILE="$HOME/product-index"
  git read-tree "$1"
  git apply --cached --unidiff-zero .github/tc266-e5055-product.patch
  test "$(git write-tree)" = "$2"
)
restore "$pr" 8eb32249cadf234cfb19cff1bd7a7eecf6d89e9e
intermediate="$(git merge-tree --write-tree "$base" "$pr")"
test "$intermediate" = abd4f0351fa7b0d805c20ec8b5b7522158dacff0
restore "$intermediate" "$tree"
mkdir "$HOME/product"
GIT_INDEX_FILE="$HOME/product-index" git checkout-index --all --prefix="$HOME/product/"
printf 'verification=%s\ntarget=%s\nparent1=%s\nparent2=%s\npr=%s\nbuildTree=%s\n' \
  "$(git rev-parse HEAD)" "$target" "$first" "$base" "$pr" "$tree" | tee "$root/evidence/versions.txt"
export TC266_OUTPUT="$root/evidence" TC266_SOURCE="$root/.github/tc266-e5055-observer.cjs"
cd "$HOME/product"
stage=build
npm ci --ignore-scripts --no-audit --no-fund >"$HOME/packages"
npm run build >"$HOME/build"
sha256sum main.js manifest.json styles.css >"$TC266_OUTPUT/build.txt"

stage=launcher
node -e '
const fs = require("node:fs");
let src = fs.readFileSync("tests/e2e/obsidian/launch.ts", "utf8");
const replacements = [
  [/return launch\(options\)$/m, "return launchOnce(options)"],
  [/await launch\(options, directories\)/, "await launchOnce(options, directories)"],
  [/return process\.platform === "darwin" \? \["--use-mock-keychain"\] : \[\]/, "return [\"--use-mock-keychain\"]"],
  [
    /if \(!opened\) seedVaultFiles\(vaultDir, options\.seedVault \?\? \{\}\)/,
    "$&\n  if (opened) (options as { beforeRestore?: (vaultDir: string) => void }).beforeRestore?.(vaultDir)",
  ],
  [/    await page\.reload\(\)/, "    if (!opened) await page.reload()"],
];
for (const [pattern, replacement] of replacements) {
  const next = src.replace(pattern, replacement);
  if (next === src) {
    console.error("Launcher patch pattern did not match:", String(pattern));
    process.exit(1);
  }
  src = next;
}
fs.writeFileSync("tests/e2e/obsidian/tc266-e5055-launch.ts", src);
'

for line in \
  'return launchOnce(options)' \
  'await launchOnce(options, directories)' \
  'return ["--use-mock-keychain"]' \
  ').beforeRestore?.(vaultDir)' \
  'if (!opened) await page.reload()'; do
  grep -Fq "$line" tests/e2e/obsidian/tc266-e5055-launch.ts
done

cp "$root/.github/tc266-e5055-stage1.ts" tests/e2e/specs/settings/tc266-stage1.spec.ts
stage=listing
args=(specs/settings/tc266-stage1.spec.ts --workers=1 --retries=0 --timeout=90000 --reporter=list)
npm run test:e2e -- "${args[@]}" --list >"$HOME/list"
grep -Fxq 'Total: 7 tests in 1 file' "$HOME/list"
for caseName in same added failed reload resume choice creation; do
  grep -Fq "› stage1 $caseName" "$HOME/list"
done
cat "$HOME/list" | tee -a "$TC266_RESULT"
stage=exercise
if ! xvfb-run -a -s "-screen 0 1600x1000x24" npm run test:e2e -- "${args[@]}" >"$HOME/run" 2>&1; then
  echo 'exercise failed' | tee -a "$TC266_RESULT"
  exit 1
fi
grep -q '7 passed' "$HOME/run"
echo 'passed=7' | tee -a "$TC266_RESULT"
test -s "$TC266_OBSERVATIONS"
