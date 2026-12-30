import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const base = {
  sha: "1b114c9e1b634e21824b07e332ebf7ee8a02f8b7",
  tree: "58fe09e08ead45cc93e00812e0dd8c866ac160ac",
}
const versions = {
  final: { sha: "e2f4fb6d3a3b846c78a67e0129946d8c6c9fea67", tree: "7086fae6fe0cb19c3fead0dc2f85905e403fb697", patches: ["before", "final"] },
  before: { sha: "6b9ec9e01bccc487e8ea2c30b1d7b9600a2316a4", tree: "1bbe33192a9127ad84b7c66c690807649e66f1aa", patches: ["before"] },
  base: { ...base, patches: [] },
}
const root = process.cwd()
const kit = "tests/e2e/lev-814"
const specs = "tests/e2e/specs/lev-814"
const metadata = process.argv[2] === "--metadata"
const device = process.argv[2] === "--device" || metadata
assert.notEqual(fs.realpathSync(os.homedir()), fs.realpathSync(os.userInfo().homedir))
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "menu-"))
const evidence = path.join(device ? root : temp, "evidence")
fs.mkdirSync(evidence, { recursive: true })
const save = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2))
const source = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim()
if (device) {
  assert.equal(process.platform, "linux")
  assert.match(process.env.GITHUB_RUN_ID, /^\d+$/)
  assert.equal(source("rev-parse", "HEAD"), process.env.GITHUB_SHA)
  assert.equal(source("rev-parse", "HEAD^"), base.sha)
}
save(path.join(evidence, "run.json"), {
  sample: "Synthetic vault and fake AI", versions, verification: source("rev-parse", "HEAD"),
  url: device ? "https://github.com/hiroyaiizuka/taskchute-for-obsidian/actions/runs/" + process.env.GITHUB_RUN_ID : null,
})

if (metadata) process.exit(0)

function prepare(cwd, version) {
  fs.mkdirSync(cwd)
  const env = { ...process.env, GIT_ALTERNATE_OBJECT_DIRECTORIES: path.resolve(source("rev-parse", "--git-path", "objects")) }
  const git = (...args) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim()
  git("init", "-q")
  assert.equal(git("rev-parse", base.sha + "^{tree}"), base.tree)
  git("read-tree", "--reset", "-u", base.tree)
  for (const name of version.patches) {
    git("apply", "--index", path.join(root, kit, name + ".patch"))
    assert.equal(git("write-tree"), versions[name].tree)
  }
  // Re-read the entire checkout, including tracked files which match ignore rules.
  git("add", "--force", "--all", ".")
  const tree = git("write-tree")
  assert.equal(tree, version.tree)
  console.log(version.sha, tree, "verified")
  for (const dir of [kit, specs]) fs.cpSync(dir, path.join(cwd, dir), { recursive: true })
  fs.symlinkSync(path.join(root, "node_modules"), path.join(cwd, "node_modules"), "dir")
  return tree
}

for (const [name, version] of Object.entries(versions)) {
  const cwd = path.join(temp, name)
  const out = path.join(evidence, name)
  const home = path.join(temp, name + "-home")
  fs.mkdirSync(out)
  fs.mkdirSync(home)
  const status = { ...version, phase: "prepare", ok: false }
  const report = () => save(path.join(out, "status.json"), status)
  report()
  try {
    status.verified = prepare(cwd, version)
    status.phase = "list"
    const env = {
      ...process.env, HOME: home, USERPROFILE: home, MENU_VERSION: name, MENU_OUT: out,
      TASKCHUTE_E2E_CACHE: path.join(temp, "app"), TASKCHUTE_E2E_SKIP_BUILD: "1",
    }
    const options = { cwd, env, encoding: "utf8", stdio: "inherit" }
    const args = ["node_modules/@playwright/test/cli.js", "test", "-c", kit + "/config.ts", "menu\\.device\\.ts$"]
    status.tests = []
    const listing = JSON.parse(execFileSync(process.execPath, [...args, "--list", "--reporter=json"], { ...options, stdio: "pipe" }))
    status.tests = listing.suites.flatMap(s => s.specs.map(t => [t.file, t.title, t.tests.length]))
    console.log(name, status.tests)
    assert.deepEqual(status.tests, [["menu.device.ts", "project menu " + name, 1]])
    assert.equal(listing.errors.length, 0)
    assert.equal(listing.suites.length, 1)
    assert.equal(listing.suites[0].suites?.length ?? 0, 0)
    if (device) {
      status.phase = "build"
      report()
      execFileSync("npm", ["run", "build"], options)
      status.phase = "fixture"
      report()
      execFileSync(process.execPath, args, options)
      status.phase = "observations"
      assert.ok(fs.existsSync(path.join(out, "complete.json")))
    }
    status.ok = true
  } catch (error) {
    process.exitCode = 1
    if (fs.existsSync(path.join(out, "preparation.json"))) status.phase = "sample"
    if (fs.existsSync(path.join(out, "started.json"))) status.phase = "observations"
    if (fs.existsSync(path.join(out, "blocked.json"))) status.secondLaunchRefused = true
    status.error = error.message.split("\n")[0].slice(0, 180)
    console.error(name, status.phase, error.message, error.stderr?.toString())
  } finally {
    report()
  }
}
console.log("Sample evidence:", evidence)
