// Names of tests, line numbers, flags and times only. No text or picture of the screen.
const fs = require("node:fs")
const path = require("node:path")
const {safe} = require("./guard.cjs")
const specs = suite => [...(suite.specs || []), ...(suite.suites || []).flatMap(specs)]
const report = JSON.parse(fs.readFileSync(path.join(process.env.HOME, "popover.json"), "utf8"))
const rows = specs(report).flatMap(s => s.tests.map(t => {
  const r = t.results[0]
  return {file: safe(s.file) ? s.file : undefined, line: s.line, status: r?.status ?? "missing",
    errorLine: r?.errorLocation?.line, seconds: Math.round((r?.duration ?? 0) / 1000)}
}))
const flag = v => v === null ? null : v === true
const seen = fs.readFileSync(process.env.TC_POPOVER_OUT, "utf8").split("\n").filter(Boolean).map(JSON.parse).map(r => ({
  wrote: flag(r.wrote), closed: flag(r.closed), kept: flag(r.kept),
  seen: r.seen.map(c => [Number(c.at), ["missing", "idle", "running", "done"].indexOf(c.row), Number(c.rows), c.popover ? 1 : 0, Number(c.text)]),
}))
const count = (list, of) => list.reduce((all, x) => ({...all, [of(x)]: (all[of(x)] ?? 0) + 1}), {})
const summary = {
  tests: count(rows, r => [r.file, r.line, r.status, r.errorLine ?? "-"].join(" ")),
  watched: seen.length,
  closed: seen.filter(r => r.closed).length,
  notWritten: seen.filter(r => !r.wrote).length,
  lostText: seen.filter(r => r.kept === false).length,
}
fs.writeFileSync(path.join(process.env.TC_REPORT, "events.jsonl"), [...rows, ...seen].map(r => JSON.stringify(r)).join("\n") + "\n")
fs.writeFileSync(path.join(process.env.TC_REPORT, "results.json"), JSON.stringify(summary))
console.log(JSON.stringify(summary, null, 1))
if (rows.length !== 40) process.exitCode = 1
