// Names of tests, numbers and flags only. No text or picture of the screen.
const fs = require("node:fs")
const path = require("node:path")
const {safe} = require("./guard.cjs")
const specs = suite => [...(suite.specs || []), ...(suite.suites || []).flatMap(specs)]
const report = JSON.parse(fs.readFileSync(path.join(process.env.HOME, "renames.json"), "utf8"))
const rows = specs(report).flatMap(s => s.tests.map(t => {
  const r = t.results[0]
  return {file: safe(s.file) ? s.file : undefined, line: s.line, status: r?.status ?? "missing", errorLine: r?.errorLocation?.line}
}))
const number = v => typeof v === "number" ? v : null
const runs = fs.readFileSync(process.env.TC_RENAMES_OUT, "utf8").split("\n").filter(Boolean).map(JSON.parse).map(r => ({
  when: r.when === "early" ? "early" : "settled", gap: number(r.gap), absent: r.absent === true,
  first: number(r.first), between: number(r.between), last: number(r.last), reopened: number(r.reopened),
}))
const summary = {}
for (const r of runs) {
  const key = r.when + " " + (r.gap === null ? "once" : "twice " + r.gap + " ms")
  const list = summary[key] ??= {tests: 0, allFollowed: 0, left: []}
  list.tests += 1
  if (r.first + r.between === 0 && r.last === r.reopened) list.allFollowed += 1
  else list.left.push([r.first, r.between, r.last, r.reopened, r.absent ? 1 : 0])
}
const statuses = rows.reduce((all, r) => ({...all, [r.status + " " + (r.errorLine ?? "-")]: (all[r.status + " " + (r.errorLine ?? "-")] ?? 0) + 1}), {})
fs.writeFileSync(path.join(process.env.TC_REPORT, "events.jsonl"), [...rows, ...runs].map(r => JSON.stringify(r)).join("\n") + "\n")
fs.writeFileSync(path.join(process.env.TC_REPORT, "results.json"), JSON.stringify({statuses, summary}))
console.log(JSON.stringify({statuses, summary}, null, 1))
if (runs.length !== 36) process.exitCode = 1
