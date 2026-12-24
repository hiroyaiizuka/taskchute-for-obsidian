// Compares which tests failed, and why, with what this piece is meant to show.
// usage: node verify.mjs <piece> <playwright json report>
import fs from "node:fs"

const [piece, file] = process.argv.slice(2)
const shows = (list) => `on a touch screen with a ${list} the project shows and its note opens`
const NARROW = [shows("760px list"), shows("840px list (is-phone)"), shows("840px list (is-tablet)"), shows("899px list")]
const CROWDED = "on a touch screen with a 840px list a running task's crowded row keeps its name and the link"
const READABLE = "on a touch screen with a 840px list an idle task's long name leaves the project readable"
const all = (titles, because) => Object.fromEntries(titles.map((title) => [title, because]))
// The tests that must fail, each with a piece of the reason.
const EXPECTED = {
  // The row still drops the project at 900px and under.
  before: { ...all(NARROW, "taskchute-project-button"), [CROWDED]: "onTop", [READABLE]: ">= 80" },
  after: {},
  // The first fix: the project keeps its width, and the name gets what is left.
  "fault-name": { [CROWDED]: ">= 40" },
  // The second fix: a long name takes all it wants, and the project keeps a letter.
  previous: { [READABLE]: ">= 80" },
  // The unseen "Set project" is back at 760px to 900px: the tap opens its dialog.
  "fault-tap": all(NARROW, ".modal, .menu"),
}
const expected = EXPECTED[piece]
if (!expected) throw new Error(`unknown piece: ${piece}`)

const report = JSON.parse(fs.readFileSync(file, "utf8"))
const tests = []
const walk = (suite) => {
  for (const spec of suite.specs ?? []) {
    const results = spec.tests.flatMap((t) => t.results)
    const errors = results.flatMap((r) => r.errors ?? []).map((e) => (e.message ?? "").replace(/\u001b\[[0-9;]*m/g, ""))
    tests.push({ title: spec.title, ok: spec.ok, ran: results.some((r) => r.status !== "skipped"), errors })
  }
  for (const child of suite.suites ?? []) walk(child)
}
for (const suite of report.suites) walk(suite)

let wrong = 0
for (const t of tests) {
  const shouldFail = t.title in expected
  const reason = t.errors.join("\n")
  const thrown = reason.includes("uncaught exceptions")
  const right = t.ran && !thrown && (shouldFail ? !t.ok && reason.includes(expected[t.title]) : t.ok)
  if (!right) wrong += 1
  console.log(`${right ? "as expected" : "UNEXPECTED "} | ${t.ok ? "pass" : "fail"} | ${t.title}`)
  if (!t.ok) console.log(reason.split("\n").slice(0, 8).map((l) => `    ${l}`).join("\n"))
}
const missing = Object.keys(expected).filter((title) => !tests.some((t) => t.title === title))
if (tests.length !== 10 || missing.length > 0) {
  console.log(`UNEXPECTED: ${tests.length} tests ran, 10 expected; not found: ${missing.join("; ") || "none"}`)
  wrong += 1
}
console.log(`${piece}: ${tests.length} tests, ${wrong} not as expected`)
process.exit(wrong === 0 ? 0 : 1)
