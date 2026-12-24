// Turns what the scenes wrote into tables. node summary.mjs <folder>
import fs from "node:fs"
import path from "node:path"

const dir = process.argv[2]
const files = fs.readdirSync(dir).filter((name) => name.endsWith(".json") && name !== "report.json").sort()
const load = (name) => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"))
const out = []
const cell = (value) => String(value ?? "-").replaceAll("|", "\\|")
function table(head, rows) {
  out.push(`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`)
  for (const row of rows) out.push(`| ${row.map(cell).join(" | ")} |`)
  out.push("")
}

for (const name of files.filter((n) => n.endsWith("-read.json"))) {
  const { answers, loadDataWhileSaving, onExternalSettingsChange } = load(name)
  out.push(`### ${name}`, "")
  table(
    ["file", "loadData", "exists", "adapter.read", "console", "file after"],
    Object.entries(answers).map(([k, v]) => [k, v.loadData, v.exists, v.read, v.console.join(" / ").slice(0, 160), v.after]),
  )
  out.push(`loadData during saveData: ${JSON.stringify(loadDataWhileSaving)}`)
  out.push(`onExternalSettingsChange: ${JSON.stringify(onExternalSettingsChange)}`, "")
}

const starts = files.filter((n) => n.includes("-start-")).map((name) => ({ name, ...load(name) }))
if (starts.length > 0) {
  const lost = (stage) => (stage === undefined ? "-" : stage.lost === null ? `(${stage.file})` : stage.lost.length)
  const last = (s) => s.changed ?? s.quiet
  table(
    ["scene", "lost: nothing done", "lost: list open", "lost: one setting changed", "the file, ms after the reload", "slotOverrides", "orders", "old backups (days)", "task folders"],
    starts.map((s) => [
      s.name.replace(".json", ""),
      lost(s.quiet),
      lost(s.list),
      lost(s.changed),
      s.changes?.map((c) => `${c.at}: ${c.kind}`).join(" → "),
      JSON.stringify(last(s).slotOverrides),
      JSON.stringify(last(s).orders),
      last(s).oldBackups.join(", "),
      last(s).folders.filter((folder) => folder.endsWith("Tasks")).join(", "),
    ]),
  )
}

for (const name of files.filter((n) => n.endsWith("-write-time.json"))) {
  out.push(`### ${name}`, "")
  table(
    ["bytes", "saves", "busy ms", "same inode", "seen not whole", "not whole, ms", "smallest", "saveData, ms", "longest between looks, ms"],
    load(name).results.map((r) => [
      r.bytes, r.times, r.busyMs, r.sameInode, r.savesSeenNotWhole, JSON.stringify(r.notWholeMs), r.smallestSeen.join(", "),
      JSON.stringify(r.saveDataMs), r.longestBetweenLooksMs,
    ]),
  )
}
for (const name of files.filter((n) => n.includes("-write-reload-"))) out.push(`${name}: ${JSON.stringify(load(name))}`, "")

fs.writeFileSync(path.join(dir, "summary.md"), `${out.join("\n")}\n`)
console.log(out.join("\n"))
