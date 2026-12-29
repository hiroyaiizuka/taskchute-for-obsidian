// Says whether the error record is whole. It only reports: the verdict on the
// test stays with tc263.rename.sh. Usage: node tc263.errors.check.cjs <evidence dir>
const fs = require("node:fs")
const path = require("node:path")

const dir = process.argv[2]
const text = (name) => fs.existsSync(path.join(dir, name)) ? fs.readFileSync(path.join(dir, name), "utf8") : null
const rows = (name) => (text(name) ?? "").split("\n").filter(Boolean).map((line) => JSON.parse(line))

const errors = rows("errors.jsonl")
const steps = rows("steps.jsonl")
const counted = text("session-errors.txt")
const problems = []
if (!steps.length) problems.push("操作の記録なし")
if (steps.filter((s) => s.event === "start").length !== steps.filter((s) => s.event === "end").length) problems.push("終わっていない操作あり")
if (counted === null) problems.push("session.errors の件数なし")
else if (Number(counted) !== errors.length) problems.push(`session.errors ${counted}件、errors.jsonl ${errors.length}行`)

const verdict = problems.length ? `記録不備: ${problems.join("、")}` : `記録一致: ${errors.length}件`
fs.writeFileSync(path.join(dir, "record.txt"), verdict + "\n")
console.log(verdict)
for (const e of errors) console.log(JSON.stringify(e))
