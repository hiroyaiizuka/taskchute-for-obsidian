// Compares each test's result in a Playwright list log with what the version should give.
import fs from "node:fs"

const [logPath, version] = process.argv.slice(2)
const H = "a row let go over a slot header after a day state synced mid-drag moves nothing, and the next drag moves its row"
const C = "closing the view mid-drag leaves no dragged row on the page"
const expected = {
  // 65237af3: the LEV-627 branch, before LEV-634
  before: { [H]: "failed", [C]: "failed" },
  after: { [H]: "passed", [C]: "passed" },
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
