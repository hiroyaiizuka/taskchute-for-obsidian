// Compares each test's result in a Playwright list log with what the version should give.
import fs from "node:fs"

const [logPath, version] = process.argv.slice(2)
const W = "a task note written into the vault folder from outside Obsidian appears in the open list, and is still there after reopening it"
const S = "a task note made through the vault, as a sync makes it, appears in the open list"
const E = "a task note's name and time edited outside Obsidian change its row in the open list"
const R = "a task note removed outside Obsidian leaves the open list"
const FR = "a folder of task notes removed outside Obsidian takes its rows out of the open list"
const FD = "a folder of task notes deleted in Obsidian takes its rows out of the open list"
const FX = "a folder of task notes renamed outside Obsidian keeps its rows in the open list, at their new place"
const FN = "a folder of task notes renamed in Obsidian keeps its rows in the open list, at their new place"
const RB = "a task note renamed in Obsidian, edited, and renamed back shows its name edited back in the open list"
const expected = {
  // d7d5667d: main at 3.1.9, before LEV-627
  // A rename made in Obsidian already redrew the list through its rename listener.
  before: { [W]: "failed", [S]: "failed", [E]: "failed", [R]: "failed", [FR]: "failed", [FD]: "failed", [FX]: "failed", [FN]: "passed", [RB]: "failed" },
  // 65237af3: before the watcher forgot renamed paths. RB is recorded, not judged.
  mid: { [W]: "passed", [S]: "passed", [E]: "passed", [R]: "passed", [FR]: "passed", [FD]: "passed", [FX]: "passed", [FN]: "passed", [RB]: "recorded" },
  after: { [W]: "passed", [S]: "passed", [E]: "passed", [R]: "passed", [FR]: "passed", [FD]: "passed", [FX]: "passed", [FN]: "passed", [RB]: "passed" },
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
  const fine = result === "recorded" ? got === "passed" || got === "failed" : got === result
  console.log(`${fine ? "ok  " : "BAD "} ${version}: expected ${result}, got ${got}: ${title}`)
  if (!fine) ok = false
}
const extra = Object.keys(actual).filter((title) => !(title in expected))
if (extra.length > 0) {
  console.log(`BAD  unexpected tests: ${extra.join(" | ")}`)
  ok = false
}
process.exit(ok ? 0 : 1)
