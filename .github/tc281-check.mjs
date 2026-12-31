import console from "node:console"
import process from "node:process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

// isolation                       no real home, no secrets
// collect <output> <evidence>     what the stand-in AI wrote down, of each test
// check <evidence> <target> <rc>  counts it all again, apart from the tests

const [mode, ...args] = process.argv.slice(2)
const fail = (text) => {
  console.error(text)
  process.exitCode = 1
}
const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [])

if (mode === "isolation") {
  if (os.homedir() !== process.env.HOME || fs.realpathSync(os.homedir()) === fs.realpathSync(os.userInfo().homedir)) fail("The home folder is not one of its own")
  const names = Object.keys(process.env).filter((name) => /KEY|TOKEN|SECRET|PASSWORD/i.test(name))
  if (names.length) fail(`Variables with the name of a secret: ${names.join()}`)
}

if (mode === "collect") {
  const [output, evidence] = args
  const to = path.join(evidence, "ai")
  fs.mkdirSync(to, { recursive: true })
  for (const test of fs.existsSync(output) ? fs.readdirSync(output) : []) {
    const log = path.join(output, test, "home", ".fake-claude", "received.jsonl")
    if (fs.existsSync(log)) fs.copyFileSync(log, path.join(to, `${test}.jsonl`))
    for (const name of ["error-context.md"]) {
      const file = path.join(output, test, name)
      if (fs.existsSync(file)) fs.copyFileSync(file, path.join(to, `${test}.${name}`))
    }
    const attached = path.join(output, test, "attachments")
    if (fs.existsSync(attached)) fs.cpSync(attached, path.join(evidence, "failed", test), { recursive: true })
  }
}

if (mode === "check") {
  const [evidence, target, rc] = args
  const existing = target === "existing" || target === "existing-base"
  const report = JSON.parse(fs.readFileSync(path.join(evidence, "playwright.json"), "utf8"))
  const tests = []
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) for (const test of spec.tests) tests.push({ title: spec.title, status: test.status, results: test.results.length })
    for (const inner of suite.suites ?? []) walk(inner)
  }
  for (const suite of report.suites) walk(suite)
  const count = (status) => tests.filter((test) => test.status === status).length
  const table = [`passed ${count("expected")}, failed ${count("unexpected")}, flaky ${count("flaky")}, skipped ${count("skipped")}`]
  if (!tests.length) fail("No test ran")
  if (rc !== "0" || count("unexpected") || count("flaky")) fail("A test failed")
  if (tests.some(({ results }) => results > 1)) fail("A test was run again")
  if (count("skipped")) fail("A test was skipped")
  if (!existing && tests.length !== (target === "baseline" ? 6 : 16)) fail("Missing device cases")

  if (existing) {
    const files = fs.readdirSync("tests/e2e/specs/bots").filter(name => name.endsWith(".spec.ts"))
    files.push("keep-waiting-messages.spec.ts", "chat-with-ai.spec.ts")
    for (const file of files) {
      if (!report.suites.some(suite => path.basename(suite.file) === file)) fail("No results for " + file)
    }
  } else {
    // The logs of the AI, read apart from what the tests made of them.
    const logs = fs.readdirSync(path.join(evidence, "ai")).filter((name) => name.endsWith(".jsonl"))
    const raw = logs.map((name) =>
      lines(path.join(evidence, "ai", name))
        .filter(({ method }) => method === "session/prompt")
        .map(({ params }) => ({ session: params.sessionId, text: params.prompt.filter(({ type }) => type === "text").map(({ text }) => text).join("\n") })),
    )
    const ends = lines(path.join(evidence, "observations.jsonl")).filter(({ step }) => step === "end")
    if (ends.length !== count("expected")) fail(`${count("expected")} tests passed, and ${ends.length} wrote down how they ended`)
    const required = ["a", "e", ...(target === "baseline" ? [] : ["c"])].flatMap(key => ["reload", "window", "kill"].map(exit => key + "-" + exit))
    if (target !== "baseline") required.push("b", "d", "f", "g", "h", "i-middle", "i-right")
    for (const name of required) if (ends.filter(entry => entry.op === name).length !== 1) fail("Missing or repeated case " + name)
    for (const { op, expected, deliveries } of ends) {
      if (new Set(deliveries.map(({ session }) => session)).size !== (op === "f" ? 3 : 1) || deliveries.some(each => !each.session)) fail(op + " changed conversation")
      if (!fs.existsSync(path.join(evidence, "shots", op + "-end.png"))) fail(op + " lacks a screenshot")
      // The same list has to be among the logs, each log for one test. An AI that was never started wrote none.
      const at = raw.findIndex((log) => JSON.stringify(log) === JSON.stringify(deliveries))
      if (at >= 0) raw.splice(at, 1)
      else if (deliveries.length) fail(`${op}: the list of the test is not that of the AI`)
      for (const [text, times] of Object.entries(expected)) {
        const got = deliveries.flatMap(each => each.text.split(text).slice(1).map(() => each))
        table.push(`${op} | ${text.split("\n")[0]} | expected ${times} | got ${got.length} | ${got.map(({ session }) => session.slice(0, 8)).join(" ")}`)
        if (got.length !== times) fail(`${op}: "${text.split("\n")[0]}" reached the AI ${got.length} times, not ${times}`)
      }
    }
    if (!count("unexpected") && raw.some((log) => log.length)) fail("The AI got messages no test wrote down")
  }
  fs.writeFileSync(path.join(evidence, "counted.txt"), `${table.join("\n")}\n`)
  console.log(table.join("\n"))
}
