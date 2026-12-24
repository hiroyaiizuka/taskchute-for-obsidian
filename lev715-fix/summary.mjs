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
  ["scene", "same as with the right settings", "started after, ms", "nothing done", "said", "before the press", "to open", "tab after the press", "with the list open"],
  all.filter((one) => one.quiet).map((one) => [
    `${one.piece} ${one.version} ${one.layout} ${one.name.split("-start-").at(-1).replace(".json", "")}`,
    one.sameAsWhole ?? "-", one.startedAfterMs, seen(one.quiet), one.said.join(" / ").slice(0, 80), seen(one.beforeThePress), one.entrances, one.tabAfterThePress, seen(one.list),
  ]),
)
table(
  "(a): the day and the list once it was opened",
  ["scene", "slots of the day", "orders", "slots shown", "tasks shown"],
  all.filter((one) => one.outcome).map((one) => [
    `${one.piece} ${one.version} ${one.name.split("-start-").at(-1).replace(".json", "")}`,
    one.outcome.day.slots, one.outcome.day.orders, one.outcome.shown.slots.join(" "), one.outcome.shown.tasks.join(" "),
  ]),
)
table(
  "(e): what was written while TaskChute had not started (ms from the start of the new page; below zero: the page before)",
  ["scene", "files looked at", "day before the file broke", "day while not started", "when the notice came", "4 s later", "before the press", "by the page before, in 3 idle seconds"],
  all.filter((one) => one.whileHalted).map((one) => [
    `${one.piece} ${one.version} ${one.name.split("-start-").at(-1).replace(".json", "")}`, one.files.length,
    `${one.openedBefore.dayWrittenAt} ${JSON.stringify(one.openedBefore.day.slots)}`, `${one.beforeThePress.dayWrittenAt} ${JSON.stringify(one.beforeThePress.day.slots)}`,
    one.whileHalted.noticeShown, one.whileHalted.quiet, one.whileHalted.beforeThePress, one.byThePageBefore,
  ]),
)
const passing = (seen) => (seen ?? []).map((one) => `${one.name} ${one.event} ${one.afterNewPageMs}`).join(", ") || "-"
table(
  "(e): the control, the same vault opened again with TaskChute turned off (ms from the start of the new page)",
  ["scene", "TaskChute runs", "4 s later", "at the end", "names that came and went in the vault's folder", "the same with TaskChute, not started"],
  all.filter((one) => one.withoutTaskChute).map((one) => [
    `${one.piece} ${one.version} ${one.name.split("-start-").at(-1).replace(".json", "")}`,
    one.withoutTaskChute.taskChuteRuns, one.withoutTaskChute.quiet, one.withoutTaskChute.atTheEnd, passing(one.withoutTaskChute.names), passing(one.namesWhileHalted),
  ]),
)
table(
  "(f): ways to give the configuration folder another name",
  ["version", "way", "worked", "after a reload", "after closing and opening", "storage", "answer", "error"],
  all.filter((one) => one.tried).flatMap((one) => one.tried.map((way) => [
    one.version, way.way, way.worked ?? "no", way.reload, way["close and open"], way.storage, way.answer, way.error,
  ])),
)
table("(a): a file that cannot be written", ["version", "refused", "after"], all.filter((one) => one.refused).map((one) => [one.version, one.refused, one.after]))
const counted = all.filter((one) => one.counts)
table("(b) and (c): ended in the middle", ["scene", ...new Set(counted.flatMap((one) => Object.keys(one.counts)))], counted.map((one) => [
  one.name.replace(".json", ""), ...[...new Set(counted.flatMap((c) => Object.keys(c.counts)))].map((key) => one.counts[key]),
]))
for (const one of all.filter((two) => two.back || two.tried)) out.push(`### ${one.name}`, "", "```json", JSON.stringify(one, null, 1).slice(0, 4000), "```", "")
console.log(out.join("\n"))
