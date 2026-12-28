set -euo pipefail
export TC266_OBSERVATIONS="$PWD/evidence/observations.jsonl"
export TC266_RESULT="$PWD/evidence/result.txt"
root="$PWD"
stage=isolation
trap 'echo "Stopped at $stage" | tee -a "$root/evidence/result.txt"' ERR
exec 2>"$HOME/diagnostics"

test "$(id -u)" -ne 0
node -e 'const os=require("node:os"); if(os.homedir()!==process.env.HOME||os.homedir()===os.userInfo().homedir||Object.keys(process.env).some(k=>/KEY|TOKEN|SECRET|PASSWORD/i.test(k))) process.exit(1)'

stage=integration
base=57664809c466b38cc222f052d57f26c9586d4d61
pr=192d4876257364a3beecb0e55956619bd500a2a1
old=d4b5497707b1baca0027521d8e4e7c93fc990918
ref=a4f6abd1f1b010d464758d3288c6bfdb48dbea34

test "$(git merge-base "$ref" HEAD)" = "$ref"
git diff --quiet "$ref" HEAD -- . \
  ':(exclude).github/workflows/tc266-e5055-linux.yml' \
  ':(exclude).github/tc266-e5055-adapter.sh' \
  ':(exclude).github/tc266-e5055-adapter.ts'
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

printf 'verification=%s\nreference=%s\nbase=%s\npr=%s\nancestor=%s\nproductTree=%s\nsourceTree=%s\n' \
  "$(git rev-parse HEAD)" "$ref" "$base" "$pr" "$old" "$tree" "$src" | tee "$root/evidence/versions.txt"

cd "$HOME/product"
stage=build
npm ci --ignore-scripts --no-audit --no-fund >"$HOME/packages"
npm run build >"$HOME/build"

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
  [
    /    await page\.reload\(\)\n    await page\.waitForFunction\(\(\) => window\.app\?\.workspace\?\.layoutReady === true, undefined, \{\n      timeout: READY_TIMEOUT_MS,\n    \}\)\n    \/\/ Community plugins load around layout-ready\.[\s\S]*?throw new Error\(\n          `\$\{PLUGIN_ID\} did not load\. Console errors:\\n\$\{errors\.join\("\\n"\) \|\| "\(none\)"\}`,\n        \)\n      \}\)/,
    `    if (!opened) await page.reload()
    const allowUnreadyMs = (options as { allowUnreadyStartupMs?: number }).allowUnreadyStartupMs
    if (allowUnreadyMs !== undefined) {
      const becameReady = await page
        .waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, {
          timeout: allowUnreadyMs,
        })
        .then(() => true)
        .catch(() => false)
      if (becameReady) {
        await page
          .waitForFunction((id) => !!window.app.plugins.plugins[id], PLUGIN_ID, {
            timeout: PLUGIN_LOAD_TIMEOUT_MS,
          })
          .catch(() => undefined)
      }
    } else {
      await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, {
        timeout: READY_TIMEOUT_MS,
      })
      await page
        .waitForFunction((id) => !!window.app.plugins.plugins[id], PLUGIN_ID, {
          timeout: PLUGIN_LOAD_TIMEOUT_MS,
        })
        .catch((error: unknown) => {
          if (windowWasClosed(error)) throw error
          throw new Error(
            \`\${PLUGIN_ID} did not load. Console errors:\\n\${errors.join("\\n") || "(none)"}\`,
          )
        })
    }`,
  ],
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
  'allowUnreadyStartupMs' \
  'if (!opened) await page.reload()'; do
  grep -Fq "$line" tests/e2e/obsidian/tc266-e5055-launch.ts
done

cp "$root/.github/tc266-e5055-adapter.ts" tests/e2e/specs/log/tc266-e5055-adapter.spec.ts
./node_modules/.bin/tsc -p tests/e2e/tsconfig.json --noEmit

stage=listing
args=(specs/log/tc266-e5055-adapter.spec.ts --workers=1 --retries=0 --timeout=150000 --reporter=list)
npm run test:e2e -- "${args[@]}" --list >"$HOME/list"
grep -q '^Total: 1 test in 1 file' "$HOME/list"
grep -q 'tc266 e5055 real adapter observations$' "$HOME/list"
echo 'tc266 e5055 real adapter observations, listed=1 workers=1 retries=0' | tee -a "$TC266_RESULT"

stage=exercise
if xvfb-run -a -s "-screen 0 1600x1000x24" npm run test:e2e -- "${args[@]}" >"$HOME/run" 2>&1; then
  grep -q '1 passed' "$HOME/run"
  echo 'passed=1' | tee -a "$TC266_RESULT"
else
  echo 'failed=1' | tee -a "$TC266_RESULT"
  sed -E "s|$HOME|<HOME>|g; s|/tmp/[^ '\"/]+|<TMP>|g" "$HOME/run" | tail -n 80 >>"$TC266_RESULT" || true
  exit 1
fi

grep -q 'Downloading Obsidian 1.13.7' "$HOME/run" && echo 'downloadedObsidian=1.13.7' | tee -a "$TC266_RESULT"
test -s "$TC266_OBSERVATIONS"
cat "$TC266_OBSERVATIONS"
