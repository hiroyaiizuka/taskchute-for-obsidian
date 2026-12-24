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
const ORDER = ["v3111", "v3112", "beta14", "base", "beside", "hidden", "main", "main-guard", "fix320"]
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
console.log("## Typing in a file open beside the AI terminals\n")
print(
  ["version", "arrived / sent", "all there", "typed to an AI", "keyboard still there", "runs", "errors"],
  found.filter((f) => f.scene === "pane-file").map((f) => [f.where, `${f.arrived} / ${f.sent}`, yes(f.same), f.typedToAi, yes(f.focused), f.runs.join("+"), f.errors.length]),
)
const reloads = new Map()
for (const f of found.filter((f) => f.scene === "reload")) {
  const key = `${f.where} ${f.after}`
  reloads.set(key, [...(reloads.get(key) ?? []), f])
}
console.log("## The plugin turned off and on after the check that starts the AI\n")
print(
  ["version", "off after ms", "AI working / rounds", "AI starts", "runs 6 s later", "runs after two more checks", "timers left", "first start ms", "lease changed", "notices", "errors"],
  [...reloads.values()]
    .sort((a, b) => a[0].where.localeCompare(b[0].where) || (a[0].after ?? -1) - (b[0].after ?? -1))
    .map((rounds) => {
      const each = (of) => rounds.map(of).join(" ")
      const runs = (list) => list.map((run) => run.status).join("+") || "none"
      return [
        rounds[0].where, rounds[0].after ?? "not at all",
        `${rounds.filter((f) => f.later.aiStarts === 1 && f.later.runs.some((run) => run.status === "running")).length} / ${rounds.length}`,
        each((f) => f.later.aiStarts), each((f) => runs(f.soon.runs)), each((f) => runs(f.later.runs)), each((f) => f.later.timers), each((f) => f.firstStartMs ?? "-"),
        each((f) => (f.leaseChanged ? "yes" : "no")), [...new Set(rounds.flatMap((f) => f.notices))].join(" / "), rounds.reduce((sum, f) => sum + f.errors.length, 0),
      ]
    }),
)
