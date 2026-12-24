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
const ORDER = ["v3111", "v3112", "beta14", "base", "beside", "hidden", "main", "fix320"]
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
const lines = (list) => list?.map((l) => `${l.text.length} at ${l.line}:${l.column}${l.split ? " in the middle of a line" : ""}${l.oldKept ? "" : " OLD TEXT CHANGED"}`).join(", ") ?? "-"
const sum = (list) => list.join("+") || "-"

console.log("## Typing while the time of an AI task comes\n")
print(
  ["scene", "version", "note hidden ms", "other screens seen", "most tabs", "extra tab ms", "keyboard away ms", "lost / sent", "in order", "end arrived", "caret", "scroll px", "conversions cut", "conversions ended / asked", "right pane ms", "AI starts", "timers", "row shown ms", "saved views", "listeners left", "warnings", "errors", "where it went (typed on line 61)"],
  found.filter((f) => f.during && f.sent !== undefined).map((f) => [
    f.scene, f.where, f.during.noteHiddenMs, sum(f.during.otherFronts), `${f.during.tabsBefore}→${f.during.mostTabs}`, f.during.extraTabMs, f.during.focusAwayMs,
    `${f.lost} / ${f.sent}`, yes(f.inOrder && f.aroundKept), yes(f.endOfTypingArrived), yes(f.cursorAtEnd), f.during.scrollMoved,
    f.conversions.asked ? f.conversions.cut : "-", f.conversions.asked ? `${f.conversions.ended} / ${f.conversions.asked}` : "-", f.during.rightOpenMs, f.aiStarts, f.timers.length, f.rowShownMs ?? "-",
    f.savedTaskChuteViews, JSON.stringify(f.listenersLeft), f.warnings?.length ?? "-", f.errors.length, lines(f.landed),
  ]),
)
console.log("## The background views of those\n")
print(
  ["scene", "version", "made ms", "open ms", "in the page", "stand-in at first", "stand-in when handed over", "listed", "in the layout", "closed well"],
  found.filter((f) => f.background && !["callers", "repeat-575", "repeat-1280"].includes(f.scene)).flatMap((f) => f.background.map((b) => [
    f.scene, f.where, Math.round(b.openedAt - b.askedAt), Math.round(b.closedAt - b.askedAt), yes(b.inPage), b.standIn === undefined ? "-" : yes(b.standIn), yes(b.deferred), b.listed, b.inLayout,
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
console.log("## The background view again and again while typing\n")
print(
  ["version", "width", "rounds", "all in place", "keys went nowhere", "keys went to another line", "arrived / sent in those", "other places", "note hidden ms", "keyboard away ms", "stand-in at first", "closed well", "listeners left", "warnings", "errors"],
  found.filter((f) => f.scene.startsWith("repeat")).map((f) => {
    const bad = f.rounds.filter((r) => r.outcome !== "right")
    return [
      f.where, f.width, f.rounds.length, f.right, f.nowhere, f.elsewhere, bad.map((r) => `${r.arrived}/${r.sent}`).join(" ") || "-",
      [...new Set(f.rounds.filter((r) => r.outcome === "elsewhere").flatMap((r) => r.landed.filter((l) => l.line !== 61).map((l) => `${l.line}:${l.column}${l.split ? " split" : ""}${l.oldKept ? "" : " OLD TEXT CHANGED"}`)))].join(", ") || "-",
      f.during.noteHiddenMs, f.during.focusAwayMs, f.background.filter((b) => b.standIn).length,
      f.background.filter((b) => b.closing === true && !b.stillInPage && !b.stillAttached).length, JSON.stringify(f.listenersLeft), f.warnings.length, f.errors.length,
    ]
  }),
)
console.log("## The window is out of sight when the time comes\n")
print(
  ["version", "window visible", "page", "focused", "by", "starts while away", "timers while away", "starts in all", "open ms", "stand-in at first", "warnings", "errors"],
  found.filter((f) => f.scene === "away").map((f) => [
    f.where, yes(f.windowVisible), f.visibility, yes(f.focused), f.by, f.startsAway, f.timersAway.length, f.startsInAll, f.openToClosedMs,
    yes(f.background[0]?.standIn), f.warnings.join(" / "), f.errors.length,
  ]),
)
console.log("## In the phone layout\n")
print(
  ["version", "phone", "outcomes", "note hidden ms", "other screens seen", "timers left", "errors"],
  found.filter((f) => f.scene === "phone").map((f) => [f.where, yes(f.phone), sum(f.outcomes), f.during.noteHiddenMs, sum(f.during.otherFronts), f.timersLeft.length, f.errors.join(" ")]),
)
