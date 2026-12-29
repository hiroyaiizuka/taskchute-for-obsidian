set -euo pipefail
test "$(uname -s)" = Linux
test "$(id -u)" -ne 0
node -e 'const os=require("node:os"); if(os.homedir()!==process.env.HOME||os.homedir()===os.userInfo().homedir||Object.keys(process.env).some(k=>/KEY|TOKEN|SECRET|PASSWORD/i.test(k))) process.exit(1)'
base=e980e0952905e92e485b3e99198cbc5a3fe26d7f
head=c9e53a5cf68f4818dbb86183a95682ffe72a35da
case "$1" in
  base) commit="$base"; tree=4cb7b99d32a64c252ad54b4891ed07c1fc284fb3 ;;
  head) commit="$head"; tree=bda9947a2af48210ad174cef7a767e626b30c520 ;;
  *) exit 2 ;;
esac
root="$PWD"
export TC290_DIR="$root/evidence/$1" TC290_SIDE="$1" TC290_COMMIT="$commit"
mkdir "$TC290_DIR"
stage=versions
trap 'echo "Stopped at $stage" | tee -a "$TC290_DIR/result.txt"' ERR
test "$(git rev-parse HEAD^)" = "$head"
test "$(git rev-parse "$head~2")" = "$base"
test "$(git rev-parse "$commit^{tree}")" = "$tree"
git diff --quiet "$head" HEAD -- . ':(exclude).github/workflows/tc290-linux.yml' ':(exclude).github/tc290-linux.sh' ':(exclude).github/tc290-heatmap.spec.ts'
printf 'verification=%s\nsubject=%s\ntree=%s\n' "$(git rev-parse HEAD)" "$commit" "$tree" > "$TC290_DIR/versions.txt"
sha256sum .github/tc290-heatmap.spec.ts >> "$TC290_DIR/versions.txt"
export TASKCHUTE_BUILD_NUMBER="$(git rev-list --count "$commit")"
mkdir "$HOME/product"
git archive "$commit" | tar -x -C "$HOME/product"
cd "$HOME/product"
stage=build
npm ci --no-fund --no-audit >"$HOME/packages.log"
npm run build >"$HOME/build.log"
sha256sum main.js manifest.json styles.css >> "$TC290_DIR/versions.txt"
stage=launcher
launcher=tests/e2e/obsidian/launch.ts
sed -i -e 's/return launch(options)$/return launchOnce(options)/' \
  -e 's/await launch(options, directories)/await launchOnce(options, directories)/' \
  -e 's/return process.platform === "darwin" ? \["--use-mock-keychain"\] : \[\]/return ["--use-mock-keychain"]/' "$launcher"
grep -Fq 'return launchOnce(options)' "$launcher"
grep -Fq 'await launchOnce(options, directories)' "$launcher"
grep -Fq 'return ["--use-mock-keychain"]' "$launcher"
grep -Fq -- '--user-data-dir=' "$launcher"
spec=specs/log/tc290-heatmap.spec.ts
cp "$root/.github/tc290-heatmap.spec.ts" "tests/e2e/$spec"
export TASKCHUTE_E2E_SKIP_BUILD=1
stage=listing
args=("$spec" --workers=1 --retries=0 --timeout=150000 --reporter=list)
npm run test:e2e -- "${args[@]}" --list > "$TC290_DIR/list.txt"
grep -Eq '^Total: 2 tests in 1 file' "$TC290_DIR/list.txt"
grep -Fq 'existing visible year' "$TC290_DIR/list.txt"
grep -Fq 'hidden legacy year' "$TC290_DIR/list.txt"
stage=observations
if xvfb-run -a -s "-screen 0 1600x1000x24" npm run test:e2e -- "${args[@]}" > "$HOME/run.log" 2>&1; then
  grep -Eq '2 passed' "$HOME/run.log"
else
  echo "side=$1 stage=observations failed or incomplete" >> "$TC290_DIR/result.txt"
  grep -E '([0-9]+ (failed|passed|skipped|did not run))' "$HOME/run.log" >> "$TC290_DIR/result.txt" || true
  exit 1
fi
for name in visible hidden; do
  test -s "$TC290_DIR/$name.jsonl"
  grep -Fq '"stage":"summary"' "$TC290_DIR/$name.jsonl"
done
echo "side=$1 listed=2 passed=2 workers=1 retries=0" | tee -a "$TC290_DIR/result.txt"
