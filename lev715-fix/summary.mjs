// Turns what the scenes wrote into tables. node summary.mjs <folder>
import fs from "node:fs"
import path from "node:path"

const dir = process.argv[2]
const names = fs.readdirSync(dir).filter((name) => name.endsWith(".json") && name !== "report.json").sort()
const all = names.map((name) => ({ name, ...JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) }))
const out = []
const cell = (value) => (typeof value === "string" ? value : JSON.stringify(value) ?? "-").replaceAll("|", "\\|").replaceAll("\n", " ")
function table(title, head, rows) {
  if (rows.length === 0) return
  out.push(`### ${title}`, "", `| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`)
  for (const row of rows) out.push(`| ${row.map(cell).join(" | ")} |`)
  out.push("")
}

const seen = (look) => look && `file ${look.file}, copy ${look.copy}, lost ${look.lost === null ? "?" : look.lost.length}, slots ${look.slotsKept}, order ${look.ordersKept}, old backups ${look.oldBackups.join("/")}, set aside ${look.setAside}`
table(
  "(a) and (e): starts",
  ["scene", "started after, ms", "nothing done", "said", "before the press", "to open", "tab after the press", "with the list open"],
  all.filter((one) => one.quiet).map((one) => [
    `${one.piece} ${one.version} ${one.layout} ${one.name.split("-start-").at(-1).replace(".json", "")}`,
    one.startedAfterMs, seen(one.quiet), one.said.join(" / ").slice(0, 80), seen(one.beforeThePress), one.entrances, one.tabAfterThePress, seen(one.list),
  ]),
)
table("(a): a file that cannot be written", ["version", "refused", "after"], all.filter((one) => one.refused).map((one) => [one.version, one.refused, one.after]))
const counted = all.filter((one) => one.counts)
table("(b) and (c): ended in the middle", ["scene", ...new Set(counted.flatMap((one) => Object.keys(one.counts)))], counted.map((one) => [
  one.name.replace(".json", ""), ...[...new Set(counted.flatMap((c) => Object.keys(c.counts)))].map((key) => one.counts[key]),
]))
for (const one of all.filter((two) => two.back || two.used)) out.push(`### ${one.name}`, "", "```json", JSON.stringify(one, null, 1).slice(0, 4000), "```", "")
console.log(out.join("\n"))
