const fs = require("node:fs")
const path = require("node:path")
function position(body) {
  if (typeof body !== "string") return "missing"
  if (body === "First line.\n\nDraft intro unsaved and typed right after.\n\nLast line.\n") return "correct"
  if (body.startsWith("and typed right after.")) return "at-start"
  return "other"
}
function inspect(report, observations) {
  const flatten = s => [...(s.specs || []), ...(s.suites || []).flatMap(flatten)]
  const results = flatten(report).flatMap(s => {
    if (!s.file.endsWith("type-in-note-as-timer-starts.spec.ts") || s.line !== 258) throw Error("wrong test")
    return s.tests.flatMap(t => t.results)
  }).sort((a,b) => a.startTime.localeCompare(b.startTime))
  const final = observations.filter(o => o.name === "op1-final-state-click-then-type")
  const rows = results.map((r,i) => {
    // On success the test has already checked both and subsequently pressed Undo.
    const captured = final.length === 8 ? final[i] : null
    const disk = captured?.disk?.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "")
    return { attempt:i+1, status:r.status, retry:r.retry, line:r.errorLocation?.line,
      editor:r.status === "passed" ? "correct" : position(captured?.editor?.body),
      disk:r.status === "passed" ? "correct" : position(disk),
      ids: captured ? (captured.disk.match(/^taskId:/gm) || []).length : null }
  })
  return {rows, complete: rows.length === 8 && final.length === 8 && !report.errors.length && rows.every(r => r.retry === 0)}
}
if (require.main === module) {
  const [report,observations,code] = process.argv.slice(2)
  const result = inspect(JSON.parse(fs.readFileSync(report,"utf8")),
    fs.existsSync(observations) ? fs.readFileSync(observations,"utf8").trim().split("\n").map(JSON.parse) : [])
  fs.writeFileSync(path.join(process.env.TC_REPORT,"results.json"),JSON.stringify(result))
  console.log(JSON.stringify(result))
  if (!result.complete || code !== "0" || result.rows.some(r => r.status !== "passed")) process.exitCode = 1
}
module.exports = {position,inspect}
