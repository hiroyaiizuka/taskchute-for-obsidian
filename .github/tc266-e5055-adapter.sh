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
ref=4da1c487583978a3e367c4ce9197b08926b68c8d
base=ff5af2b1f7119ca17c88683627a702113e51c410
pr=192d4876257364a3beecb0e55956619bd500a2a1
target=452945abb47bfcc2427fbd65fe8b660c25b08acb
product=a57724a2849a57e03de47f163a527b19de16657a
test "$(git merge-base "$ref" HEAD)" = "$ref"
git diff --quiet "$ref" HEAD -- . \
  ':(exclude).github/workflows/tc266-e5055-linux.yml' \
  ':(exclude).github/tc266-e5055-product.patch' \
  ':(exclude).github/tc266-e5055-adapter.sh' \
  ':(exclude).github/tc266-e5055-adapter.ts'
restore() {
  GIT_INDEX_FILE="$HOME/product-index" git read-tree "$1"
  GIT_INDEX_FILE="$HOME/product-index" git apply --cached --whitespace=nowarn .github/tc266-e5055-product.patch
  test "$(GIT_INDEX_FILE="$HOME/product-index" git write-tree)" = "$2"
}
restore "$pr" "$product"
case "$VARIANT" in
  integration)
    intermediate="$(git merge-tree --write-tree "$base" "$pr")"
    test "$intermediate" = 3fd63cd9db766b6d625f51588e351f6eaa918e53
    tree=32532c5ada3800ddd3a969d959f149af55f29162
    restore "$intermediate" "$tree" ;;
  product|macos) tree="$product" ;;
  *) exit 1 ;;
esac
mkdir "$HOME/product"
GIT_INDEX_FILE="$HOME/product-index" git checkout-index --all --prefix="$HOME/product/"
printf 'verification=%s\nreference=%s\nbase=%s\npr=%s\ntarget=%s\nproductTree=%s\nvariant=%s\nbuildTree=%s\n' \
  "$(git rev-parse HEAD)" "$ref" "$base" "$pr" "$target" "$product" "$VARIANT" "$tree" | tee "$root/evidence/versions.txt"

cd "$HOME/product"
stage=build
npm ci --ignore-scripts --no-audit --no-fund >"$HOME/packages"
npm run build >"$HOME/build"

if [ "$VARIANT" = macos ]; then
  stage=dmg
  curl -fsSL --retry 2 https://github.com/obsidianmd/obsidian-releases/releases/download/v1.13.7/Obsidian-1.13.7.dmg -o "$HOME/app.dmg"
  echo "05daa54f5e1a4458f75da29f8faaa17e8e37ae16998432537f674c626db99bce  $HOME/app.dmg" | shasum -a 256 -c -
  hdiutil attach -readonly -nobrowse -mountpoint "$HOME/image" "$HOME/app.dmg"
  ditto "$HOME/image/Obsidian.app" "$HOME/Obsidian.app"
  hdiutil detach "$HOME/image"
  export TASKCHUTE_E2E_OBSIDIAN_PATH="$HOME/Obsidian.app/Contents/MacOS/Obsidian"
else
  stage=regressions
  cases=(tests/settings/{storage-paths,folder-names}.test.ts tests/execution/execution-log-service.test.ts
    tests/project-board/project-board-{view,service}.test.ts tests/views/taskchute-view/redraw-on-note-change.test.ts)
  jest=(./node_modules/.bin/jest --runInBand --runTestsByPath "${cases[@]}")
  "${jest[@]}" --listTests | sed "s|$PWD/||" | sort | tee "$root/evidence/targets.txt"
  diff -u <(printf '%s\n' "${cases[@]}" | sort) "$root/evidence/targets.txt"
  "${jest[@]}" >"$HOME/unit" 2>&1 || { grep -E 'FAIL|Tests:|Test Suites:' "$HOME/unit"; exit 1; }
  grep -E 'PASS|Tests:|Test Suites:' "$HOME/unit" | tee "$root/evidence/regression.txt"
fi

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

cp "$root/.github/tc266-e5055-adapter.ts" tests/e2e/specs/log/tc266-e5055-adapter.spec.ts
./node_modules/.bin/tsc -p tests/e2e/tsconfig.json --noEmit 2>&1 | tee "$root/evidence/types.txt"

stage=listing
args=(specs/log/tc266-e5055-adapter.spec.ts --workers=1 --retries=0 --timeout=150000 --reporter=list)
npm run test:e2e -- "${args[@]}" --list >"$HOME/list"
count=12
if [ "$VARIANT" = macos ]; then count=3; fi
grep -q "^Total: $count tests in 1 file" "$HOME/list"
cat "$HOME/list" | tee -a "$TC266_RESULT"

stage=exercise
display=(env)
if [ "$VARIANT" != macos ]; then display=(xvfb-run -a -s "-screen 0 1600x1000x24"); fi
if "${display[@]}" npm run test:e2e -- "${args[@]}" >"$HOME/run" 2>&1; then
  grep -q "$count passed" "$HOME/run"
  echo "passed=$count" | tee -a "$TC266_RESULT"
else
  echo 'exercise failed' | tee -a "$TC266_RESULT"
  sed -E "s|$HOME|<HOME>|g" "$HOME/run" | tail -n 120 >>"$TC266_RESULT" || true
  cat "$TC266_RESULT"
  exit 1
fi
test -s "$TC266_OBSERVATIONS"
cat "$TC266_OBSERVATIONS"
