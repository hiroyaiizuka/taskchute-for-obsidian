#!/usr/bin/env node
// Checks the save of AI proposals: the model with TLC, then the real code (see SKILL.md).
//   TLA2TOOLS=<path of tla2tools.jar> node .claude/skills/proposal-inbox/check.mjs
//   node .claude/skills/proposal-inbox/check.mjs --code
// Every rule is also run with one fault put in, which has to break it.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, "../../..")
const inbox = "src/features/goal/proposal/ProposalInbox.ts"
const applier = "src/features/goal/proposal/AiProposalApplier.ts"
const importer = "src/features/goal/proposal/UnappliedProposalImporter.ts"

// The same four faults in the model and in the code. `from` has to be in the file exactly once. `list` does the
// same harm in `importer`, which saves from the list with code of its own.
const FAULTS = [
  {
    name: "removeFirst", rule: "Kept", test: /is not lost/,
    file: inbox, from: "        previous = text\n", to: "        previous = text\n        await adapter.remove(path)\n",
    list: ["      await retry.mark()\n", "      await retry.mark()\n      await adapter.remove(this.path)\n"],
  },
  {
    name: "noCompare", rule: "Kept", test: /leaves a revised one/,
    file: inbox, from: "          if (previous !== text || await adapter.read(path) !== text) return\n", to: "",
    list: ["complete && !rewritten &&", "complete &&"],
  },
  {
    name: "noRecord", rule: "Once", test: /is saved once when Obsidian quits outside a save/,
    file: inbox, from: "    await adapter.write(path, JSON.stringify(keys))\n", to: "",
    list: ["      await adapter.write(this.record, record)\n", ""],
  },
  {
    name: "noCheck", rule: "ByHand", test: /never replaces what is edited by hand/,
    file: applier, from: "          deps.checkProjectContent?.(note)\n", to: "",
  },
]

const work = fs.mkdtempSync(path.join(os.tmpdir(), "proposal-inbox-"))
process.on("exit", () => fs.rmSync(work, { recursive: true, force: true }))

/** The rule TLC found broken, or null. */
function runModel(name, config) {
  const dir = path.join(work, `model-${name}`)
  fs.mkdirSync(dir)
  fs.copyFileSync(path.join(here, "SaveProposal.tla"), path.join(dir, "SaveProposal.tla"))
  fs.writeFileSync(path.join(dir, "SaveProposal.cfg"), config)
  const { status, stdout, stderr } = spawnSync(
    process.env.JAVA ?? "java",
    ["-XX:+UseParallelGC", "-cp", path.resolve(process.env.TLA2TOOLS), "tlc2.TLC", "-workers", "1", "SaveProposal.tla"],
    { cwd: dir, encoding: "utf8", timeout: 120_000 },
  )
  const broken = /^Error: Invariant (\w+) is violated/m.exec(stdout)?.[1] ?? null
  assert.equal(status, broken ? 12 : 0, `${name}\n${stdout}\n${stderr}`)
  const states = /(\d+) distinct states found/.exec(stdout)?.[1]
  console.log(`model ${name}: ${broken ? `${broken} broken` : "every rule holds"}, ${states} states`)
  return { broken, trace: stdout }
}

/** The title and message of each test that failed in a copy of the code with `fault` in it. */
function runCode(name, fault) {
  const dir = path.join(work, `code-${name}`)
  fs.mkdirSync(dir)
  for (const entry of ["src", "tests", "__mocks__", "jest.config.js", "package.json", "tsconfig.json", "tsconfig.test.json"]) {
    fs.cpSync(path.join(repo, entry), path.join(dir, entry), { recursive: true })
  }
  fs.symlinkSync(path.join(repo, "node_modules"), path.join(dir, "node_modules"), "dir")
  const edits = fault ? [[fault.file, fault.from, fault.to]] : []
  if (fault?.list) edits.push([importer, ...fault.list])
  for (const [source, from, to] of edits) {
    const file = path.join(dir, source)
    const text = fs.readFileSync(file, "utf8")
    assert.equal(text.split(from).length, 2, `${source} changed: point the fault "${name}" at the same step again`)
    fs.writeFileSync(file, text.replace(from, () => to))
  }
  const out = path.join(dir, "result.json")
  const { stderr } = spawnSync(
    process.execPath,
    ["node_modules/jest/bin/jest.js", "--runInBand", "--testMatch", "**/proposal-save.replay.ts", "--json", `--outputFile=${out}`],
    { cwd: dir, encoding: "utf8", timeout: 180_000 },
  )
  assert(fs.existsSync(out), stderr)
  const { testResults } = JSON.parse(fs.readFileSync(out, "utf8"))
  const tests = testResults.flatMap((suite) => suite.assertionResults)
  assert(tests.length > 0, stderr)
  const failed = tests.filter((test) => test.status !== "passed").map((test) => [test.fullName, ...test.failureMessages].join("\n"))
  console.log(`code ${name}: ${failed.length} of ${tests.length} failed`)
  if (!fault && failed.length) console.log(stderr)
  return failed
}

if (!process.argv.includes("--code")) {
  assert(process.env.TLA2TOOLS, "Set TLA2TOOLS to the path of tla2tools.jar, or pass --code to check the code alone")
  const config = fs.readFileSync(path.join(here, "SaveProposal.cfg"), "utf8")
  assert.equal(runModel("as it is", config).broken, null)
  for (const { name, rule } of FAULTS) assert.equal(runModel(name, config.replace('"none"', `"${name}"`)).broken, rule)
  // Quitting: nothing is lost or replaced, but a task not yet on record can be made twice (SKILL.md, "Known gap").
  assert.equal(runModel("quits, on record", config.replace('"never"', '"recorded"')).broken, null)
  const quits = config.replace('"never"', '"any"')
  assert.equal(runModel("quits", quits.replace("Kept Once ByHand", "Kept ByHand")).broken, null)
  const gap = runModel("quits, known gap", quits)
  assert.equal(gap.broken, "Once", 'The known gap is gone: ask for Once at every quit, here and in the replay, and update "Known gap" in SKILL.md')
  console.log(gap.trace.slice(gap.trace.indexOf("Error: Invariant")))
}

// Throwaway branch only: two more faults, in the code alone.
const EXTRA = [
  {
    name: "eraseBeforeRecord", only: ["conversation"], test: /nor repeated once on record/,
    file: inbox, from: "    await adapter.write(path, JSON.stringify(keys))\n",
    to: "    await adapter.remove?.(path)\n    await adapter.write(path, JSON.stringify(keys))\n",
  },
  {
    name: "noRecordAfterStop", only: ["list"], test: /is saved once when the plugin stops/,
    file: importer, from: "      await this.readRecord().catch(() => this.readRecord())\n",
    to: "      if (!this.active()) return 'unrecorded'\n      await this.readRecord().catch(() => this.readRecord())\n",
  },
]
assert.deepEqual(runCode("as it is"), [])
for (const fault of [...FAULTS, ...EXTRA]) {
  const failed = runCode(fault.name, fault)
  for (const from of fault.only ?? ["conversation", "list"]) {
    // A comparison that differs, not a timeout or a crash.
    const found = failed.find((test) => test.includes(`from the ${from}`) && fault.test.test(test) && test.includes(".toEqual("))
    assert(found, `The replay no longer finds "${fault.name}" in a save from the ${from}`)
    console.log(found.split("\n").filter((line, i) => !i || /^\s*[-+] /.test(line)).slice(0, 9).join("\n"))
  }
}
console.log("The save keeps its rules, and every fault was found.")
