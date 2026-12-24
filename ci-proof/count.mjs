// Prints passed / failed per cell from the events files given.
import fs from "node:fs"

const cells = {}
const cellOf = (name) => (cells[name] ??= { passed: 0, failed: 0, skipped: 0, dates: new Set(), why: [] })
for (const file of process.argv.slice(2)) {
  for (const line of fs.readFileSync(file, "utf8").split("\n").filter(Boolean)) {
    const e = JSON.parse(line)
    if (e.kind === "start") cellOf(e.cell).dates.add(`${e.sha?.slice(0, 8)} ${e.zone} local ${e.local} utc ${e.utc.slice(0, 10)}`)
    if (e.kind !== "result") continue
    const c = cellOf(e.cell)
    if (e.status === "skipped") c.skipped++
    else if (e.status === "passed") c.passed++
    else {
      c.failed++
      const text = (e.errors[0] ?? "").replace(/\u001b\[\d+m/g, "").replace(/\s+/g, " ")
      c.why.push(`${e.line}#${e.repeat}: ${text.slice(0, 260)}`)
    }
  }
}
for (const [name, c] of Object.entries(cells).sort()) {
  console.log(`${name}: passed ${c.passed} failed ${c.failed} skipped ${c.skipped}`)
  for (const d of c.dates) console.log(`    ${d}`)
  for (const w of c.why) console.log(`    x ${w}`)
}
