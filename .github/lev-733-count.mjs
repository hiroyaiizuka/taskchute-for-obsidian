// One line for a run of Playwright, from its JSON report, and one for each test that is few or failed.
import fs from "node:fs"

const [file, name] = process.argv.slice(2)
const { stats, suites } = JSON.parse(fs.readFileSync(file, "utf8"))
const by = new Map()
const walk = (suite) => {
  for (const spec of suite.specs ?? []) {
    const counts = by.get(spec.title) ?? {}
    for (const { status } of spec.tests) counts[status] = (counts[status] ?? 0) + 1
    by.set(spec.title, counts)
  }
  for (const inner of suite.suites ?? []) walk(inner)
}
suites.forEach(walk)
console.log(name, JSON.stringify({ passed: stats.expected, failed: stats.unexpected, flaky: stats.flaky, skipped: stats.skipped }))
for (const [title, counts] of by) {
  if (by.size < 20 || counts.unexpected || counts.flaky) console.log("  ", JSON.stringify(counts), title)
}
