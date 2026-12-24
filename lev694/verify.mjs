// Compares which tests failed, and why, with what this piece is meant to show.
// usage: node verify.mjs <piece> <playwright json report>
import fs from "node:fs"

const [piece, file] = process.argv.slice(2)
const every = (input) => `with a ${input} every row starts its columns at the same place, however wide the list`
const MOUSE = every("mouse")
const FINGER = every("finger")
const shows = (list) => `on a touch screen with a ${list} the project shows and its note opens`
const NARROW = [shows("760px list"), shows("840px list (is-phone)"), shows("840px list (is-tablet)"), shows("899px list")]
// The tests that must fail, each with pieces of the reason.
const EXPECTED = {
  after: {},
  // The version before: no shared columns, and no project at 900px and under.
  before: {
    [MOUSE]: ["columns in a 1100px list", "columns in a 575px list"],
    [FINGER]: ["columns in a 1100px list", "columns in a 575px list"],
    ...Object.fromEntries(NARROW.map((title) => [title, ["taskchute-project-button"]])),
  },
  // The new rows, each a line of its own again.
  "fault-columns": { [MOUSE]: ["columns in a 1100px list"], [FINGER]: ["columns in a 1100px list"] },
  // The badges follow the name instead of sitting at the end of its column.
  "fault-badges": {
    [MOUSE]: ["columns in a 840px list", "columns in a 575px list", "badgesEnd"],
    [FINGER]: ["columns in a 840px list", "columns in a 575px list", "badgesEnd"],
  },
  // The badges that do not fit are drawn over the clock.
  "fault-clip": { [MOUSE]: ["overlaps in a 480px list", "time over badge"], [FINGER]: ["overlaps in a 521px list", "time over badge"] },
  // A finger gets one line at 480px, where the badges do not fit.
  "fault-finger": { [FINGER]: ["cut badges in a 480px list"] },
  // The estimates keep their place while they are off.
  "fault-estimate": Object.fromEntries(
    [MOUSE, FINGER].map((title) => [title, [1100, 840, 760, 575].map((width) => `room the names gained in a ${width}px list`)]),
  ),
  // The grip has no place until the mouse is on its row.
  "fault-grip": { [MOUSE]: ["pointing at a grip in a 1100px list", "pointing at a grip in a 575px list"] },
  // The project's box is as wide in a 901px list as in a 1100px one.
  // Between two whole widths no rule applies.
  "fault-edges": {
    [MOUSE]: ["names gone in a 440.5px list", "tall rows in a 640.5px list", "columns in a 900.5px list"],
    [FINGER]: ["names gone in a 440.5px list", "columns in a 900.5px list"],
  },
  "fault-project": { [FINGER]: ["short names cut in a 901px list"] },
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
  const because = expected[t.title]
  const reason = t.errors.join("\n")
  const thrown = reason.includes("uncaught exceptions")
  const right = t.ran && !thrown && (because ? !t.ok && because.every((part) => reason.includes(part)) : t.ok)
  if (!right) wrong += 1
  console.log(`${right ? "as expected" : "UNEXPECTED "} | ${t.ok ? "pass" : "fail"} | ${t.title}`)
  if (!t.ok) for (const e of t.errors) console.log(e.split("\n").slice(0, 12).map((l) => `    ${l}`).join("\n"))
}
const missing = Object.keys(expected).filter((title) => !tests.some((t) => t.title === title))
if (tests.length !== 10 || missing.length > 0) {
  console.log(`UNEXPECTED: ${tests.length} tests ran, 10 expected; not found: ${missing.join("; ") || "none"}`)
  wrong += 1
}
console.log(`${piece}: ${tests.length} tests, ${wrong} not as expected`)
process.exit(wrong === 0 ? 0 : 1)
