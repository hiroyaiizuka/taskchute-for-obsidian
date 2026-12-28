// node check-results.mjs <results.json>
//
// Playwright counts a test marked test.fail() as passed whatever made it fail,
// a crash at the start too. So this looks at the report: every test ran, and
// the one control failed once, at the comparison it is there to try.
import fs from "node:fs"
import { stripVTControlCharacters } from "node:util"

const TESTS = 19
const COMPARISON = "LEV-756 the notes on disk, character for character"

const testsOf = (suite) => [
  ...(suite.specs ?? []).flatMap((spec) => spec.tests.map((test) => ({ ...test, title: spec.title }))),
  ...(suite.suites ?? []).flatMap(testsOf),
]
const tests = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).suites.flatMap(testsOf)
const problems = []

if (tests.length !== TESTS) problems.push(`${tests.length} tests ran, not ${TESTS}`)
for (const { title, status, results } of tests) {
  if (status !== "expected" || results.length !== 1) problems.push(`${title}: ${status}, ${results.length} runs`)
}

const controls = tests.filter((test) => test.expectedStatus === "failed")
if (controls.length !== 1) problems.push(`${controls.length} controls, not 1`)
for (const { title, results } of controls) {
  const messages = results.flatMap((result) => result.errors ?? []).map((error) => stripVTControlCharacters(error.message ?? ""))
  const atComparison = messages.length === 1 && [COMPARISON, "終わりの30秒", "終わりの31秒"].every((part) => messages[0].includes(part))
  if (!atComparison) problems.push(`${title}: failed for another reason:\n${messages.join("\n") || "(no message)"}`)
}

if (problems.length > 0) {
  console.error(problems.join("\n"))
  process.exit(1)
}
console.log(`${tests.length - 1} checks passed; the control failed at the comparison, as it has to.`)
