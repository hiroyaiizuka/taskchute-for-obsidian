#!/usr/bin/env bash
set -euo pipefail
release=0c3c7e1eaae1f8889e9c8a921f41a58b2cc50222
parent=5d9b18bbb8cedfe8d9796360ab1d53d5897b7b40
candidate=571db8af5b0702c682e48fcd80f710fc43f34333
spec=tests/e2e/specs/projects/project-comments.spec.ts
blob=1709d2b77f2a3ddb5d9f5b79fe6142e6afb2c65e
root="$PWD"
mkdir "$TCROOT/evidence"
out="$TCROOT/evidence"
nice -n 15 node .github/tc263.controls.cjs > "$out/controls.txt"
cat "$out/controls.txt"
patch=.github/tc263.candidate.patch
echo "9bb72418e90f77b7564bbc1fefab97bb48a79274fbcb3e6d39b35f9334256c3b  $patch" | shasum -a 256 -c -
restore() (
  export GIT_INDEX_FILE="$TCROOT/index"
  git read-tree "$1"
  git apply --cached --unidiff-zero "$patch"
  git write-tree
)
source_tree="$(restore "$parent")"
test "$source_tree" = 74d8a02dd3b60fcc9394b0355aa3f492ccf94fe5
left="$(git merge-tree --write-tree "$release" "$parent")"
test "$left" = 036935920ae1425bf2944b09659bbb352632e44c
right="$(restore "$left")"
test "$right" = 3bf25c556feb14bb466b4b1a2bacf5a556bed7a1
git diff --name-only "$left" "$right" > "$out/delta.txt"
printf '%s\n' src/features/project/services/initialProjectComments.ts tests/project-screen/initial-project-comments.test.ts | cmp - "$out/delta.txt"
git diff --quiet HEAD "$left" -- package.json package-lock.json
printf '%s\n' "$(git rev-parse HEAD)" "$release" "$parent" "$candidate" "$source_tree" "$left" "$right" "$blob" > "$out/versions.txt"

for version in left right; do
  dir="$TCROOT/$version"
  mkdir "$dir" "$out/$version"
  test "$(git rev-parse "${!version}:$spec")" = "$blob"
  git archive "${!version}" | tar -x -C "$dir"
  ln -s "$root/node_modules" "$dir/node_modules"
  (
    cd "$dir"
    nice -n 15 npm run build
    shasum -a 256 main.js manifest.json styles.css > "$out/$version/build.txt"
    test "$(git hash-object "$spec")" = "$blob"
    node - <<'NODE'
const fs = require("node:fs")
function replace(file, before, after) {
  const text = fs.readFileSync(file, "utf8")
  if (text.split(before).length !== 2) throw Error(file)
  fs.writeFileSync(file, text.replace(before, after))
}
const spec = "tests/e2e/specs/projects/project-comments.spec.ts"
const original = "    await close.click()"
if (fs.readFileSync(spec, "utf8").split("\n")[46] !== original) throw Error("unexpected call site")
replace(spec, original, "    await page.tc263Close(preferences, close, () => close.click())")
const launch = "tests/e2e/obsidian/launch.ts"
replace(launch, "return launch(options)", "return launchOnce(options)")
replace(launch, 'return process.platform === "darwin" ? ["--use-mock-keychain"] : []', 'return ["--use-mock-keychain"]')
const fixture = "tests/e2e/fixtures.ts"
replace(fixture, "    try {\n      await use(session)", `    let finish
    try {
      finish = await require(process.env.TC_OBSERVER)(session)
      await use(session)`)
replace(fixture, "      if (testInfo.status !== testInfo.expectedStatus) {", `      const teardown = await finish?.(testInfo.status !== testInfo.expectedStatus || session.errors.length > 0)
      if (testInfo.status !== testInfo.expectedStatus) {`)
replace(fixture, "      await session.close()", `      teardown?.closing()
      try {
        await session.close()
      } finally {
        teardown?.flush()
      }`)
NODE
    git hash-object "$spec" > "$out/$version/runtime.txt"
    grep -Fq 'expect(session.errors, "console errors / uncaught exceptions in Obsidian").toEqual([])' tests/e2e/fixtures.ts
    grep -Fq 'await session.close()' tests/e2e/fixtures.ts
    list="$out/$version/list.txt"
    nice -n 15 npm run test:e2e -- "$@" --list --reporter=list > "$list"
    cat "$list"
    grep -Fxq 'Total: 1 test in 1 file' "$list"
    grep -Fq 'project-comments.spec.ts:95:7 › project comments › the switch also reaches the open project inside the command center' "$list"
  )
done
cmp "$out/left/list.txt" "$out/right/list.txt"
cmp "$TCROOT/left/$spec" "$TCROOT/right/$spec"
