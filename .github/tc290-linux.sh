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
first=5c4c399ea233ffa8e1169ec2509db482d57dea30
previous=23961ccc6d68d2988b3b89aade072b339e66d2ea
test "$(git rev-parse HEAD^)" = "$previous"
test "$(git rev-parse "$previous^")" = "$first"
test "$(git rev-parse "$first^")" = "$head"
git diff --quiet "$previous" HEAD -- . ':(exclude).github/tc290-linux.sh' ':(exclude).github/tc290-heatmap.spec.ts' ':(exclude).github/tc290-record.ts'
test "$(git rev-parse "$head~2")" = "$base"
test "$(git rev-parse "$commit^{tree}")" = "$tree"
git diff --quiet "$head" HEAD -- . ':(exclude).github/workflows/tc290-linux.yml' ':(exclude).github/tc290-linux.sh' ':(exclude).github/tc290-heatmap.spec.ts' ':(exclude).github/tc290-record.ts'
printf 'verification=%s\nsubject=%s\ntree=%s\n' "$(git rev-parse HEAD)" "$commit" "$tree" > "$TC290_DIR/versions.txt"
sha256sum .github/tc290-heatmap.spec.ts .github/tc290-record.ts >> "$TC290_DIR/versions.txt"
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
stage=diagnostics
# Instrument only the disposable copy. record.ts masks every message and path it writes.
cp "$root/.github/tc290-record.ts" tests/e2e/obsidian/record.ts
patch -F0 tests/e2e/fixtures.ts <<'TC290'
--- tests/e2e/fixtures.ts
+++ tests/e2e/fixtures.ts
@@ -3,2 +3,3 @@
 import { type ObsidianLanguage, type ObsidianSession, launchObsidian } from "./obsidian/launch"
+import { begin, mark, note, settle } from "./obsidian/record"
 
@@ -41,2 +42,4 @@
 
+    const name = testInfo.titlePath.includes("existing visible year") ? "visible" : "hidden"
+    begin(name)
     const session = await launchObsidian({
@@ -50,9 +53,43 @@
       seedVault,
+    }).catch((error: unknown) => {
+      note("launch-failed", error)
+      throw error
     })
+    const output = process.env.TC290_DIR + "/" + name + "-stages.jsonl"
+    // reopen prepends the previous errors to the new array. Keep the boundary.
+    const initial = session.errors
+    function counts(errors: string[]) {
+      const page = errors.filter(e => e.startsWith("[pageerror]")).length
+      return { page, console: errors.length - page }
+    }
+    function trace(stage: string, error?: { stack?: string }) {
+      const stack = error?.stack ?? ""
+      const at = stack.match(/^\s+at .*\/(tc290-heatmap\.spec\.ts|fixtures\.ts|launch\.ts|aiTask\.ts):(\d+):\d+/m)
+      const type = stack.match(/^(TypeError|ReferenceError|SyntaxError|TimeoutError|RangeError|AssertionError):/)?.[1]
+      const kind = !error ? null : type ?? (stage === "session-check-failed" || /expect\(/.test(stack) ? "assertion" : "other")
+      if (error) note(stage, error)
+      fs.appendFileSync(output, JSON.stringify({
+        stage, file: at?.[1] ?? null, line: at ? Number(at[2]) : null, kind,
+        first: counts(initial),
+        restart: session.errors === initial ? null : counts(session.errors.slice(initial.length)),
+      }) + "\n")
+    }
+    let checkingSession = false
     try {
+      trace("body-start")
       await use(session)
-
+      for (const error of testInfo.errors) trace("body-error", error)
+      trace("before-session-check")
+      mark("session-check")
+      checkingSession = true
       // Every test also asserts the plugin logged no errors while it ran.
       expect(session.errors, "console errors / uncaught exceptions in Obsidian").toEqual([])
+      checkingSession = false
+      trace("after-session-check")
+    } catch (error) {
+      trace(checkingSession ? "session-check-failed" : "body-error", error instanceof Error ? error : {})
+      throw error
     } finally {
+      trace("cleanup-start")
+      mark("attach-evidence")
       if (testInfo.status !== testInfo.expectedStatus) {
@@ -67,3 +104,13 @@
       }
-      await session.close()
+      trace("before-close")
+      try {
+        await session.close()
+      } catch (error) {
+        trace("close-failed", error instanceof Error ? error : {})
+        throw error
+      } finally {
+        mark(null)
+        settle(session.errors.length)
+      }
+      trace("after-close")
     }
TC290
patch -F0 "$launcher" <<'TC290'
--- tests/e2e/obsidian/launch.ts
+++ tests/e2e/obsidian/launch.ts
@@ -9,2 +9,3 @@
 import { PLUGIN_ID, REPO_ROOT, pluginArtifactsDir } from "./paths"
+import { enter, mark, watch, watchProtocol } from "./record"
 
@@ -296,2 +297,4 @@
 async function launchOnce(options: LaunchOptions, opened?: Directories): Promise<ObsidianSession> {
+  enter(opened ? "restart" : "first")
+  mark("launch")
   const home = homeEnv(options.home)
@@ -328,3 +331,5 @@
     // The broker runs outside Obsidian's process group; ask it to exit first.
+    mark("close-ai-runtime")
     if (page) await shutDownAiRuntime(page)
+    mark("close-browser")
     await browser?.close().catch(() => undefined)
@@ -335,2 +340,3 @@
   try {
+    mark("connect")
     browser = await connect(port)
@@ -350,2 +356,3 @@
 
+    await watchProtocol(page)
     const errors: string[] = []
@@ -361,4 +368,7 @@
     })
+    watch(page)
 
+    mark("reload")
     await page.reload()
+    mark("wait-layout")
     await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, {
@@ -369,2 +379,3 @@
     // instead of a bare timeout.
+    mark("wait-plugin")
     await page
@@ -381,2 +392,3 @@
 
+    mark("window-ready")
     return {
@@ -388,2 +400,3 @@
       async reopen(this: ObsidianSession, { killed = false } = {}) {
+        mark("close-first-window")
         if (!killed) {
@@ -401,4 +414,6 @@
           ])
+          mark("wait-first-exit")
           await Promise.race([quit, sleep(QUIT_TIMEOUT_MS)])
         }
+        mark("disconnect-first")
         await browser?.close().catch(() => undefined)
TC290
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
passed=true
xvfb-run -a -s "-screen 0 1600x1000x24" npm run test:e2e -- "${args[@]}" > "$HOME/run.log" 2>&1 || passed=false
for name in visible hidden; do
  grep "\"event\":\"counts\",\"case\":\"$name\"" "$TC290_DIR/steps.jsonl" | grep -Fq '"ok":true' ||
    echo "side=$1 case=$name 記録不備" | tee -a "$TC290_DIR/result.txt"
done
if "$passed"; then
  grep -Eq '2 passed' "$HOME/run.log"
else
  echo "side=$1 stage=observations failed or incomplete" >> "$TC290_DIR/result.txt"
  grep -E '^ +[0-9]+ (failed|passed|skipped|did not run)$' "$HOME/run.log" >> "$TC290_DIR/result.txt" || true
  exit 1
fi
for name in visible hidden; do
  test -s "$TC290_DIR/$name.jsonl"
  grep -Fq '"stage":"summary"' "$TC290_DIR/$name.jsonl"
done
echo "side=$1 listed=2 passed=2 workers=1 retries=0" | tee -a "$TC290_DIR/result.txt"
