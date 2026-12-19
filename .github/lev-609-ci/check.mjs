// Compares each test's result in a Playwright list log with what the version should give.
import fs from "node:fs"

const [logPath, version] = process.argv.slice(2)
const R = "a day state file that broke while Obsidian was closed can still be restored from the last backup before it"
const N = "a backup whose day state cannot be read is not restored, and nothing changes"
const U = "a month still in use loses its backups older than the retention, as before"
const L = "a month whose only backup cannot be read keeps it"
const H = "a backup whose execution log cannot be read is not kept over an older one that can be restored"
const V = "opening the view again reads no backups again"
const expected = {
  // d7d5667d: main at 3.1.9, before LEV-609
  before: { [R]: "failed", [N]: "failed", [U]: "passed", [L]: "failed", [H]: "failed", [V]: "failed" },
  // dfe3aae1: LEV-609 before the review fixes
  previous: { [R]: "passed", [N]: "passed", [U]: "passed", [L]: "failed", [H]: "failed", [V]: "failed" },
  after: { [R]: "passed", [N]: "passed", [U]: "passed", [L]: "passed", [H]: "passed", [V]: "passed" },
}[version]
if (!expected) throw new Error(`unknown version ${version}`)

const actual = {}
for (const line of fs.readFileSync(logPath, "utf8").split("\n")) {
  const match = /^\s+([✓✘-])\s+\d+ .* › ([^›]+?) \(\d+(?:\.\d+)?m?s\)\s*$/u.exec(line)
  if (!match) continue
  const title = match[2].trim()
  if (title in actual) throw new Error(`ran twice: ${title}`)
  actual[title] = match[1] === "✓" ? "passed" : match[1] === "✘" ? "failed" : "skipped"
}
let ok = true
for (const [title, result] of Object.entries(expected)) {
  const got = actual[title] ?? "missing"
  console.log(`${got === result ? "ok  " : "BAD "} ${version}: expected ${result}, got ${got}: ${title}`)
  if (got !== result) ok = false
}
const extra = Object.keys(actual).filter((title) => !(title in expected))
if (extra.length > 0) {
  console.log(`BAD  unexpected tests: ${extra.join(" | ")}`)
  ok = false
}
process.exit(ok ? 0 : 1)
