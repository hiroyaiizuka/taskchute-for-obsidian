const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const {safe} = require("./guard.cjs")

function specs(suite) {
  return [...(suite.specs || []), ...(suite.suites || []).flatMap(specs)]
}
function ids(report) {
  assert.equal(report.errors.length, 0)
  const cases = specs(report)
  assert.ok(cases.length && cases.every(s => s.id && s.tests.length === 1))
  return cases.map(s => s.id).sort()
}
function coverage(all, parts, part, actual) {
  const total = ids(all)
  assert.equal(parts.length, 4)
  assert.equal(new Set(total).size, total.length)
  assert.deepEqual(parts.flatMap(ids).sort(), total)
  assert.deepEqual(ids(actual), ids(parts[part-1]))
  return total.length
}
function inspect(s) {
  const [t] = s.tests
  const r = t.results[0]
  const status = r?.status ?? "missing"
  const ok = t.results.length === 1 && r.retry === 0 && !r.errors.length && s.ok &&
    (status === "passed" || (status === "skipped" && t.expectedStatus === "skipped"))
  return {id:s.id, file:safe(s.file) ? s.file : undefined, line:s.line, status, ok,
    errorLine:r?.errorLocation?.line, errorCount:r?.errors.length}
}
if (require.main === module) {
  const read = name => JSON.parse(fs.readFileSync(path.join(process.env.HOME, name + ".json"), "utf8"))
  const part = Number(process.env.PART)
  const all = read("all")
  const parts = [1,2,3,4].map(read)
  if (process.argv[2] === "--list") {
    const total = coverage(all, parts, part, parts[part-1])
    console.log({total, part, selected: ids(parts[part-1]).length})
    process.exit(0)
  }
  const actual = read("actual")
  const dir = process.env.TC_REPORT
  const rows = specs(actual).map((s, index) => {
    const row = inspect(s)
    if (!row.ok) {
      const shot = s.tests[0].results[0]?.attachments?.find(a => a.name === "screenshot" && a.contentType === "image/png")
      if (shot?.body) {
        row.screenshot = `failure-${part}-${index + 1}.png`
        fs.writeFileSync(path.join(dir, row.screenshot), Buffer.from(shot.body, "base64"))
      }
    }
    return row
  })
  fs.writeFileSync(path.join(dir, "events.jsonl"), rows.map(r => JSON.stringify(r)).join("\n") + "\n")
  const total = coverage(all, parts, part, actual)
  const summary = {total, part, count:rows.length, passed:rows.filter(r => r.ok && r.status === "passed").length,
    skipped:rows.filter(r => r.ok && r.status === "skipped").length, failed:rows.filter(r => !r.ok).length}
  fs.writeFileSync(path.join(dir, "results.json"), JSON.stringify(summary))
  console.log(summary)
  // Which tests failed, in words: a rejected picture must not hide their names.
  for (const r of rows) if (!r.ok) console.log(`failed: ${r.file}:${r.line} ${r.status} at line ${r.errorLine ?? "-"}`)
  if (summary.failed || !summary.passed || process.argv[2] !== "0") process.exitCode = 1
}
module.exports = {coverage,inspect}
