const fs = require("node:fs")
const path = require("node:path")
function judge(report, events, count, code, control) {
  const specs = suites => suites.flatMap(s => [...s.specs, ...specs(s.suites || [])])
  const cases = specs(report.suites)
  if (cases.length !== count || report.errors.length || code !== (control ? 1 : 0)) return false
  const ids = new Set(cases.map(s => s.id))
  if (ids.size !== count) return false
  const rejection = "[CommentsController] Failed to save the log folder Error: tc554-injected-save-failure"
  for (const e of events.filter(e => e.event === "error")) {
    if (!ids.has(e.id) || !e.injected || e.phase !== "reject-save" || e.role !== "main" ||
        e.kind !== "console.error" || e.message !== rejection) return false
  }
  return cases.every(s => {
    const rows = events.filter(e => e.id === s.id)
    const end = rows.filter(e => e.event === "finished")
    const injected = s.title.startsWith("C3 ") && !control ? 1 : 0
    if (end.length !== 1 || end[0].errors !== injected || end[0].expected !== injected ||
        rows.filter(e => e.event === "error").length !== injected || s.tests.length !== 1) return false
    const [t] = s.tests
    if (t.results.length !== 1 || t.expectedStatus !== "passed") return false
    const [r] = t.results
    if (!control) return s.ok && r.status === "passed" && rows.some(e => e.event === "operations" && e.ok)
    const tag = s.title.split(" ")[0]
    return !s.ok && r.status === "failed" && r.errors.length === 1 &&
      r.errors[0].message.includes("TC554_REGRESSION_" + tag) && rows.some(e => e.event === "regression" && e.tag === tag)
  })
}
if (require.main === module) {
  const [report, count, code, mode] = process.argv.slice(2)
  const events = fs.readFileSync(path.join(process.env.TC_REPORT,"events.jsonl"),"utf8").trim().split("\n").map(JSON.parse)
  const comparison = mode === "comparison"
  const product = comparison ? events.filter(e => e.sha === process.env.PRODUCT_SHA) : events
  const baseline = events.filter(e => e.sha !== process.env.PRODUCT_SHA)
  const pass = judge(JSON.parse(fs.readFileSync(report,"utf8")),product,Number(count),Number(code),mode === "control") &&
    (!comparison || (!baseline.some(e => e.event === "error") &&
      baseline.filter(e => e.event === "finished" && e.errors === 0).length === Number(count)))
  console.log({mode, count, code, pass})
  if (!pass) process.exitCode = 1
}
module.exports = {judge}
