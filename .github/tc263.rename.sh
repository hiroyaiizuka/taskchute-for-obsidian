set -euo pipefail
root=$PWD
scratch=$HOME
out=$root/evidence
mkdir "$out"
check_home() {
  node -e 'const os=require("node:os"); if(os.homedir()!==process.env.HOME || os.homedir()===os.userInfo().homedir) process.exit(1)'
}
check_home
base=e980e0952905e92e485b3e99198cbc5a3fe26d7f
first=4f4f1247ef1fe60ed33649c6d88a21ec087c2fab
second=fb85d2f50d221d7260ddec031923ab684ee83d7c
previous=ff23091d48567f7cb9b0cb4985be3ffa665b1360
test "$(git show -s --format=%P HEAD)" = "$previous"
test "$(git show -s --format=%P "$previous")" = "$second"
test "$(git show -s --format=%P "$second")" = "$first"
test "$(git show -s --format=%P "$first")" = "$base"
git diff --quiet "$previous" HEAD -- . ':(exclude).github/tc263.rename.sh' ':(exclude).github/timer.patch' ':(exclude).github/workflows/tc263-rename.yml'
git rev-parse HEAD > "$out/versions.txt"
export GIT_INDEX_FILE="$scratch/index"
git read-tree "$base"
restore() {
  git apply --cached --whitespace=nowarn ".github/$1.patch"
  test "$(git write-tree)" = "$2"
  git diff --quiet "$base" "$2" -- package.json package-lock.json esbuild.config.mjs
  echo "$1 $3 $2" >> "$out/versions.txt"
}
restore stage1 7d1f56961552d1e605839bc9578de87142796609 b9664c774f90b73a001dd9cb8e8bd1a329ec8dbc
restore stage2 038be17ef688deba5050888e41bdb62327e56ec4 9409a652176218f08d260687d149c65d8c19f9b1
draft=6262c19eee3c0b9f7570a51b1143b161811fba01
left=4b3c6ab62f7b952a9263569ddaa5cd04bd8f0cdb
right=80480d82d9bbd50391cbcebc863929a45d430843
restore draft "$draft" d08a6add0f1405201bf94beb502a6e5be7ebcdf0
# The same timer fix goes on top of each side of the comparison.
restore timer "$left" 3f6efd5d5ba8149f311fc30daf0903a1b064b8eb
git read-tree "$draft"
restore rename 70a23647ce4378785b2b0cbbf4f2194c4eb01f1b cf6dd31d8b85151f2f5122696310d0c634790962
restore timer "$right" 2605a9c6ae411ae7d6c2a75aa0e17bc2a7de7dca
unset GIT_INDEX_FILE
sha256sum -c .github/tc263.sums.txt
sha256sum .github/*.patch .github/tc263.rename.ts .github/tc263.errors.* > "$out/inputs.txt"
npm ci --no-audit --no-fund
test -x .husky/_/pre-commit

export TASKCHUTE_E2E_OBSIDIAN_VERSION=1.13.7
export TASKCHUTE_E2E_CACHE="$scratch/app"
run_case() (
  set -euo pipefail
  side=$1
  dir="$scratch/$side"
  export TC_EVIDENCE="$out/$side" TASKCHUTE_E2E_PLUGIN_DIR="$dir"
  export HOME="$scratch/home-$side" USERPROFILE="$scratch/home-$side"
  mkdir "$dir" "$HOME" "$TC_EVIDENCE"
  echo before-test > "$TC_EVIDENCE/phase.txt"
  check_home
  git archive "$2" | tar -x -C "$dir"
  cd "$dir"
  ln -s "$root/node_modules" node_modules
  npm run build
  sha256sum main.js manifest.json styles.css > "$TC_EVIDENCE/build.txt"
  spec=specs/projects/tc263-rename.spec.ts
  cp "$root/.github/tc263.rename.ts" "tests/e2e/$spec"
  cmp "$root/.github/tc263.rename.ts" "tests/e2e/$spec"
  cp "$root/.github/tc263.errors.ts" tests/e2e/obsidian/errorRecord.ts
  # Only the temporary launcher and fixture change. Do not retry a failed launch.
  node <<'NODE'
const fs = require('node:fs')
function replace(file, before, after) {
  const source = fs.readFileSync(file, 'utf8')
  if (source.split(before).length !== 2) throw Error('unexpected fixture')
  fs.writeFileSync(file, source.replace(before, after))
}
const launch = 'tests/e2e/obsidian/launch.ts'
replace(launch, 'return launch(options)', 'return launchOnce(options)')
replace(launch, 'return process.platform === "darwin" ? ["--use-mock-keychain"] : []', 'return ["--use-mock-keychain"]')
replace(launch, '    fs.copyFileSync(source, path.join(pluginDir, file))', [
  '    fs.copyFileSync(source, path.join(pluginDir, file))',
  '    if (!fs.readFileSync(source).equals(fs.readFileSync(path.join(pluginDir, file)))) throw Error("bundle_mismatch")',
].join('\n'))
replace(launch, 'import { PLUGIN_ID, REPO_ROOT', 'import * as errorRecord from "./errorRecord"\nimport { PLUGIN_ID, REPO_ROOT')
replace(launch, '  const home = homeEnv(options.home)\n', '  errorRecord.openingWindow()\n  const home = homeEnv(options.home)\n')
replace(launch, '  const close = async () => {\n', '  const close = async () => {\n    errorRecord.closingWindow()\n')
replace(launch, '      if (message.type() === "error") errors.push(line)\n', [
  '      if (message.type() === "error") {',
  '        errors.push(line)',
  '        errorRecord.recordConsole(message)',
  '      }\n',
].join('\n'))
replace(launch, '      errors.push(`[pageerror] ${error.message}`)\n', '      errors.push(`[pageerror] ${error.message}`)\n      errorRecord.recordPageError(error)\n')
replace(launch, '    await page.reload()\n', [
  '    await errorRecord.watchDevTools(page)',
  '    errorRecord.startingStep("reload")',
  '    await page.reload()',
  '    errorRecord.startingStep("wait-layout")\n',
].join('\n'))
replace(launch, '    // Community plugins load around layout-ready.', '    errorRecord.startingStep("wait-plugin")\n    // Community plugins load around layout-ready.')
const fixture = 'tests/e2e/fixtures.ts'
replace(fixture, 'import fs from "node:fs"', 'import fs from "node:fs"\nimport path from "node:path"\nimport * as errorRecord from "./obsidian/errorRecord"')
replace(fixture, '      await use(session)', [
  '      const out = process.env.TC_EVIDENCE!',
  '      fs.writeFileSync(path.join(out, "installed.txt"), "bundle matched\\n")',
  '      const phase = path.join(out, "phase.txt")',
  '      fs.writeFileSync(phase, "in-test")',
  '      errorRecord.step("test:start")',
  '      try { await use(session) } finally {',
  '        errorRecord.step("cleanup:screenshot")',
  '        fs.writeFileSync(phase, testInfo.status === "passed" ? "after-test" : "in-test")',
  '        const panel = session.page.locator(".project-screen-frame > .taskchute-day-comments-window")',
  '        await panel.screenshot({ path: path.join(out, "panel.png"), timeout: 2000 }).catch(() => {})',
  '        fs.writeFileSync(path.join(out, "errors.txt"), String(session.errors.length))',
  '        errorRecord.step("cleanup:check-errors")',
  '      }',
].join('\n'))
replace(fixture, '      if (testInfo.status !== testInfo.expectedStatus) {', '      errorRecord.step("cleanup:attach")\n      if (testInfo.status !== testInfo.expectedStatus) {')
replace(fixture, '      await session.close()\n', '      await session.close()\n      errorRecord.finish(session.errors.length)\n')
NODE
  args=("$spec" --workers=1 --retries=0)
  npm run test:e2e -- "${args[@]}" --list --reporter=list > "$TC_EVIDENCE/list.txt"
  grep -Fxq 'Total: 1 test in 1 file' "$TC_EVIDENCE/list.txt"
  grep -Fq 'tc263-rename.spec.ts:18:5 › a renamed project retains its draft and receives the only post' "$TC_EVIDENCE/list.txt"
  echo "$side: running one project"
  status=0
  PLAYWRIGHT_JSON_OUTPUT_FILE="$dir/result.json" xvfb-run -a npm run test:e2e -- "${args[@]}" --reporter=json > "$dir/private.log" 2>&1 || status=$?
  echo "$status" > "$TC_EVIDENCE/exit.txt"
  # Reports only. The verdict below keeps its own conditions.
  node "$root/.github/tc263.errors.check.cjs" "$TC_EVIDENCE" || echo "記録不備: 記録を読めない"
  node - "$side" "$status" <<'NODE'
const fs = require('node:fs')
const dir = process.env.TC_EVIDENCE
const phase = fs.readFileSync(dir+'/phase.txt', 'utf8').trim()
const json = fs.existsSync('result.json') ? JSON.parse(fs.readFileSync('result.json', 'utf8')) : {suites:[], errors:[]}
const results = json.suites.flatMap(s => s.specs.flatMap(t => t.tests.flatMap(test => test.results)))
const result = results[0]
const errors = result?.errors ?? []
const lines = errors.map(e => e.location?.line ?? (Number(e.stack?.match(/tc263-rename\.spec\.ts:(\d+):/)?.[1]) || 0))
const files = errors.map(e => {
  const file = e.location?.file ?? ''
  return file.endsWith('/fixtures.ts') ? 'fixture' : file.endsWith('/tc263-rename.spec.ts') ? 'spec' : 'other'
})
const missing = ['installed.txt','rename.jsonl','errors.txt'].filter(name => !fs.existsSync(dir+'/'+name))
if (!fs.existsSync('result.json')) missing.push('report')
fs.writeFileSync(dir+'/result.json', JSON.stringify({count:results.length, status:result?.status, phase, missing, files, lines, globalErrors:json.errors.length}))
if (missing.length) {
  console.log(process.argv[2], phase, 'incomplete', missing.join(','))
  process.exit(1)
}
const rows = fs.readFileSync(dir+'/rename.jsonl', 'utf8').trim().split('\n').map(line => JSON.parse(line))
const clean = results.length === 1 && !json.errors.length && fs.readFileSync(dir+'/errors.txt','utf8') === '0'
const expected = process.argv[2] === 'before' && process.argv[3] === '1' &&
  result?.status === 'failed' && lines.length === 1 && lines[0] === 90 &&
  rows.length === 2 && rows[0].step === 'reused' && rows[1].step === 'reopened' && rows[1].draft === 'empty' &&
  rows.every(r => r.sameTab && r.sameFile && r.distinct && r.pointsToMoved && r.reread &&
    r.originalIntact && r.otherIntact && r.originalCount === 0 && r.otherCount === 0)
const passed = process.argv[3] === '0' && result?.status === 'passed' && rows.length === 4
const verdict = !clean ? 'invalid' : expected ? 'control lost draft' : passed ? 'posted once' : 'unexpected'
console.log(process.argv[2], verdict)
if (!clean || !(expected || passed)) process.exitCode = 1
NODE
)
# Keep errexit inside each independent case even when the control fails.
set +e
run_case before "$left"
first=$?
run_case after "$right"
second=$?
set -e
echo "before=$first after=$second"
test "$first" = 0 && test "$second" = 0
