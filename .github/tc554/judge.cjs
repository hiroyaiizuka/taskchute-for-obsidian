const fs = require("node:fs")
const path = require("node:path")
const specs = suites => suites.flatMap(s => [...s.specs, ...specs(s.suites || [])])
function judge(report, events, count, code, control) {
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
function judgeTabs(report, events, count, code) {
  const dir = process.env.TC_REPORT
  const part = process.env.PART
  const control = process.env.TC_GROUP === "two-tabs-development"
  const expectLoss = control && part === "day"
  const sha = control ? process.env.DEVELOPMENT_SHA : process.env.PRODUCT_SHA
  const images = fs.readdirSync(dir).filter(file => file.endsWith(".png"))
  const cases = specs(report.suites).map(s => {
    const rows = events.filter(e => e.id === s.id)
    const shots = rows.map(e => e.event === "screenshot" ? e.name : e.png ?? e.screenshot).filter(Boolean)
    const end = rows.filter(e => e.event === "finished")
    const operations = rows.filter(e => e.event === "operations")
    const markers = rows.filter(e => e.event === "regression")
    const comparison = rows.find(e => e.event === "comparison")
    const [t] = s.tests
    const r = t.results[0]
    const complete = s.tests.length === 1 && t.results.length === 1 && t.expectedStatus === "passed" &&
      r.retry === 0 && end.length === 1 && end[0].errors === 0 && end[0].expected === 0 &&
      operations.length === 1 && rows.every(e => e.sha === sha && e.event !== "error")
    const match = part === "navigation" ? comparison?.mismatches === 0 : comparison?.match === true
    const passed = complete && match && s.ok && r.status === "passed" && !r.errors.length && operations[0].ok && !markers.length
    const known = complete && part === "day" && comparison?.lostFirst === true &&
      !s.ok && r.status === "failed" && r.errors.length === 1 && markers.length === 1 &&
      markers[0].tag === s.title && r.errors[0].message?.includes("TC554_REGRESSION_" + s.title + " first post missing after restart")
    const mismatch = complete && comparison && r.status === "failed" && r.errors.length > 0 &&
      (comparison.mismatches === r.errors.length || (comparison.match === false && r.errors.length === 1))
    const outcome = passed ? "passed" : known ? "known-loss" : mismatch ? "mismatch" : "execution-failure"
    return { id: s.id, title: s.title, status: r?.status, outcome, compared: !!comparison, errorCount: r?.errors.length, shots }
  })
  const ids = new Set(cases.map(s => s.id))
  const shots = cases.flatMap(s => s.shots)
  const recorded = new Set(shots)
  const pass = cases.length === count && ids.size === count && !report.errors.length &&
    events.every(e => ids.has(e.id)) && images.every(file => recorded.has(file)) &&
    recorded.size === images.length && recorded.size === shots.length &&
    code === (expectLoss ? 1 : 0) && cases.every(s =>
      s.compared && s.shots.length >= 3 && s.outcome === (expectLoss ? "known-loss" : "passed"))
  const summary = { sha, part, control, code, pass, cases, images }
  fs.writeFileSync(path.join(dir,"results.json"), JSON.stringify(summary, null, 2))
  return pass
}
if (require.main === module) {
  const [report, count, code, mode] = process.argv.slice(2)
  const events = fs.readFileSync(path.join(process.env.TC_REPORT,"events.jsonl"),"utf8").trim().split("\n").map(JSON.parse)
  const evaluate = mode === "tabs" ? judgeTabs : judge
  const pass = evaluate(JSON.parse(fs.readFileSync(report,"utf8")),events,Number(count),Number(code),mode === "control")
  console.log({mode, count, code, pass})
  if (!pass) process.exitCode = 1
}
module.exports = {judge}
