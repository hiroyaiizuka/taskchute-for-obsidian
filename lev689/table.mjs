// Puts the scenes of every version side by side, as markdown.
// usage: node table.mjs <folder with the artifacts of the run>
import fs from "node:fs"
import path from "node:path"

const root = process.argv[2]
const found = []
for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !entry.name.endsWith(".json") || entry.name === "report.json") continue
  const file = path.join(entry.parentPath, entry.name)
  const data = JSON.parse(fs.readFileSync(file, "utf8"))
  if (!data.scene) continue
  const artifact = path.relative(root, file).split(path.sep)[0]
  found.push({ ...data, where: `${data.piece}${artifact.includes("macos") ? " macOS" : ""} ${/\d+\.\d+\.\d+/.exec(artifact)?.[0] ?? ""}`.trim() })
}
const ORDER = ["v3111", "beta14", "base", "beside", "hidden"]
found.sort((a, b) => a.scene.localeCompare(b.scene) || ORDER.indexOf(a.piece) - ORDER.indexOf(b.piece) || a.where.localeCompare(b.where))
const row = (cells) => `| ${cells.map((cell) => String(cell ?? "").replaceAll("|", "/")).join(" | ")} |`
const print = (head, rows) => {
  if (!rows.length) return
  console.log(row(head))
  console.log(row(head.map(() => "---")))
  for (const cells of rows) console.log(row(cells))
  console.log("")
}
const yes = (value) => (value ? "yes" : "NO")
const sum = (list) => list.join("+") || "-"

console.log("## Typing while the time of an AI task comes\n")
print(
  ["scene", "version", "note hidden ms", "other screens seen", "most tabs", "extra tab ms", "keyboard away ms", "lost / sent", "in order", "end arrived", "caret", "scroll px", "conversions cut", "conversions ended / asked", "right pane ms", "AI starts", "timers", "row shown ms", "saved views", "listeners left", "errors"],
  found.filter((f) => f.during && f.sent !== undefined).map((f) => [
    f.scene, f.where, f.during.noteHiddenMs, sum(f.during.otherFronts), `${f.during.tabsBefore}→${f.during.mostTabs}`, f.during.extraTabMs, f.during.focusAwayMs,
    `${f.lost} / ${f.sent}`, yes(f.inOrder && f.aroundKept), yes(f.endOfTypingArrived), yes(f.cursorAtEnd), f.during.scrollMoved,
    f.conversions.asked ? f.conversions.cut : "-", f.conversions.asked ? `${f.conversions.ended} / ${f.conversions.asked}` : "-", f.during.rightOpenMs, f.aiStarts, f.timers.length, f.rowShownMs ?? "-",
    f.savedTaskChuteViews, JSON.stringify(f.listenersLeft), f.errors.length,
  ]),
)
console.log("## The background views of those\n")
print(
  ["scene", "version", "made ms", "open ms", "in the page", "stand-in", "listed", "in the layout", "closed well"],
  found.filter((f) => f.background && f.scene !== "callers").flatMap((f) => f.background.map((b) => [
    f.scene, f.where, Math.round(b.openedAt - b.askedAt), Math.round(b.closedAt - b.askedAt), yes(b.inPage), yes(b.deferred), b.listed, b.inLayout,
    yes(b.closing === true && !b.stillInPage && !b.stillAttached),
  ])),
)
console.log("## Every start and stop from elsewhere\n")
print(
  ["step", "version", "answer", "background views", "note hidden ms", "other screens seen", "tabs", "keyboard away ms", "lost / sent", "right pane ms"],
  found.filter((f) => f.scene === "callers").flatMap((f) => f.steps.map((s) => [
    s.name, f.where, JSON.stringify(s.answer), s.views, s.during.noteHiddenMs, sum(s.during.otherFronts), `${s.during.tabsBefore}→${s.during.mostTabs}`,
    s.during.focusAwayMs, s.sent === undefined ? "-" : `${s.lost} / ${s.sent}`, s.during.rightOpenMs,
  ])),
)
console.log("## In the phone layout\n")
print(
  ["version", "phone", "outcomes", "note hidden ms", "other screens seen", "timers left", "errors"],
  found.filter((f) => f.scene === "phone").map((f) => [f.where, yes(f.phone), sum(f.outcomes), f.during.noteHiddenMs, sum(f.during.otherFronts), f.timersLeft.length, f.errors.join(" ")]),
)
