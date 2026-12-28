// Throwaway: node judge.mjs <scene> <exit code of the test> <folder>. Exits 1 when the scene did not go as expected.
import fs from "node:fs"
const [scene, exit, dir] = process.argv.slice(2)
const lines = fs.readFileSync(`${dir}/browser.txt`, "utf8").trim().split("\n")
const processes = lines.filter((l) => / process \d+ parent /.test(l))
const windows = lines.filter((l) => / window /.test(l))
const sent = processes.filter((l) => /https:\/\/example\.com\/(\s|$)/.test(l))
const { stats, suites } = JSON.parse(fs.readFileSync(`${dir}/results.json`, "utf8"))
const results = []
const walk = (s) => {
  for (const spec of s.specs ?? []) for (const t of spec.tests) results.push(...t.results)
  for (const inner of s.suites ?? []) walk(inner)
}
suites.forEach(walk)
const plain = (s) => s.replace(/\u001b\[[0-9;]*m/g, "")
const errors = results.flatMap((r) => r.errors.map((e) => plain(e.message ?? "").split("\n")[0]))
const passed = stats.expected === 1 && stats.unexpected === 0 && stats.flaky === 0 && stats.skipped === 0 && exit === "0"
const watched = / watching$/.test(lines[0])
console.log(JSON.stringify({ scene, exit, stats, browserProcesses: processes.length, sentToExample: sent.length, browserWindows: windows.length, errors }, null, 1))
const want = {
  before: () => sent.length > 0 && windows.length > 0 && results.length === 1,
  after: () => passed && processes.length === 0 && windows.length === 0,
  // Two rows are pointed at in the one list of that width, and nothing else fails.
  "no-grip": () => exit !== "0" && processes.length === 0 && errors.length === 2 && errors.every((e) => e.includes("the grip under the mouse in a 900.5px list")),
  "put-back": () => passed && sent.length === 0 && ["elsewhere", "put-back", "put-back-after-a-failure"].every((p) => processes.some((l) => l.includes(`https://example.com/${p}`))),
}[scene.replace(/-\d$/, "")]
const ok = watched && want()
console.log(ok ? "AS EXPECTED" : "NOT AS EXPECTED")
process.exit(ok ? 0 : 1)
