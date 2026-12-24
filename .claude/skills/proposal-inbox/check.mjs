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

// The same four faults in the model and in the code. `from` has to be in the file exactly once.
const FAULTS = [
  {
    name: "removeFirst", rule: "Kept", test: /is not lost when Obsidian quits/,
    file: inbox, from: "        previous = text\n", to: "        previous = text\n        await adapter.remove(path)\n",
  },
  {
    name: "noCompare", rule: "Kept", test: /leaves a revised one/,
    file: inbox, from: "          if (previous !== text || await adapter.read(path) !== text) return\n", to: "",
  },
  {
    name: "noRecord", rule: "Once", test: /is saved once when Obsidian quits outside a save/,
    file: inbox, from: "    await adapter.write(path, JSON.stringify(keys))\n", to: "",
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

/** The titles that failed in a copy of the code with `fault` in it. */
function runCode(name, fault) {
  const dir = path.join(work, `code-${name}`)
  fs.mkdirSync(dir)
  for (const entry of ["src", "tests", "__mocks__", "jest.config.js", "package.json", "tsconfig.json", "tsconfig.test.json"]) {
    fs.cpSync(path.join(repo, entry), path.join(dir, entry), { recursive: true })
  }
  fs.symlinkSync(path.join(repo, "node_modules"), path.join(dir, "node_modules"), "dir")
  if (fault) {
    const file = path.join(dir, fault.file)
    const text = fs.readFileSync(file, "utf8")
    assert.equal(text.split(fault.from).length, 2, `${fault.file} changed: point the fault "${name}" at the same step again`)
    fs.writeFileSync(file, text.replace(fault.from, () => fault.to))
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
  const failed = tests.filter((test) => test.status !== "passed").map((test) => test.fullName)
  console.log(`code ${name}: ${failed.length} of ${tests.length} failed`)
  if (!fault && failed.length) console.log(stderr)
  return failed
}

if (!process.argv.includes("--code")) {
  assert(process.env.TLA2TOOLS, "Set TLA2TOOLS to the path of tla2tools.jar, or pass --code to check the code alone")
  const config = fs.readFileSync(path.join(here, "SaveProposal.cfg"), "utf8")
  assert.equal(runModel("as it is", config).broken, null)
  for (const { name, rule } of FAULTS) assert.equal(runModel(name, config.replace('"none"', `"${name}"`)).broken, rule)
  // Quitting: nothing is lost or replaced, but a task can be made twice (SKILL.md, "Known gap").
  const quits = config.replace("Quits = FALSE", "Quits = TRUE")
  assert.equal(runModel("quits", quits.replace("Kept Once ByHand", "Kept ByHand")).broken, null)
  const gap = runModel("quits, known gap", quits)
  if (gap.broken) console.log(gap.trace.slice(gap.trace.indexOf("Error: Invariant")))
}

assert.deepEqual(runCode("as it is"), [])
for (const fault of FAULTS) {
  const failed = runCode(fault.name, fault)
  assert(failed.some((title) => fault.test.test(title)), `The replay no longer finds "${fault.name}"`)
}
console.log("The save keeps its rules, and every fault was found.")
