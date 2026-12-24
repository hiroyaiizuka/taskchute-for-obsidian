// Turns what the scenes wrote into tables. node summary.mjs <folder>
import fs from "node:fs"
import path from "node:path"

const dir = process.argv[2]
const files = fs.readdirSync(dir).filter((name) => name.endsWith(".json") && name !== "report.json").sort()
const load = (part) =>
  files.filter((name) => name.includes(part)).map((name) => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")))
const out = []
const cell = (value) => String(value ?? "-").replaceAll("|", "\\|").replaceAll("\n", " ")
function table(head, rows) {
  out.push("", `| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`)
  for (const row of rows) out.push(`| ${row.map(cell).join(" | ")} |`)
  out.push("")
}
const isNumber = (held) => typeof held === "number"
const range = (values) => (values.length === 0 ? "-" : `${Math.min(...values)}–${Math.max(...values)}`)
const notes = (scene) => {
  if (scene.startedOver) out.push(`${scene.version}: started over ${scene.startedOver} times, as the first window was replaced.`, "")
  if (scene.console?.length) out.push(`${scene.version} console: ${cell(JSON.stringify(scene.console))}`, "")
}

const after = load("-after-").sort((a, b) => a.how.localeCompare(b.how) || a.waitMs - b.waitMs || (a.earlierMs ?? 0) - (b.earlierMs ?? 0))
if (after.length > 0) {
  out.push("## 1, 2: which settings are there when Obsidian is opened again", "")
  out.push("Rounds in which the store holds the settings that were saved last / an older one / cannot be read / has nothing.")
  const counts = (rows, store) => {
    const as = { last: 0, older: 0, broken: 0, nothing: 0 }
    for (const row of rows) {
      const held = row[store]
      if (held === row.n) as.last += 1
      else if (isNumber(held)) as.older += 1
      else if (held === "missing") as.nothing += 1
      else as.broken += 1
    }
    return `${as.last} / ${as.older} / ${as.broken} / ${as.nothing}`
  }
  table(
    ["Obsidian", "end", "copy", "wait, ms", "really, ms", "rounds", "L", "F", "data.json", "trust flag kept", "ended by itself, ms"],
    after.map(({ version, how, use, waitMs, earlierMs, rows }) => [
      version,
      how,
      use,
      earlierMs === undefined ? waitMs : `${waitMs}, with another save ${earlierMs} before`,
      range(rows.map((row) => row.elapsedMs)),
      rows.length,
      use.includes("L") ? counts(rows, "L") : "not used",
      use.includes("F") ? counts(rows, "F") : "not used",
      counts(rows, "data"),
      how === "reload" ? "-" : `${rows.filter((row) => row.trusted).length}`,
      how === "close" ? `${range(rows.map((row) => row.quitMs).filter(isNumber))}, not at all: ${rows.filter((row) => row.quitMs === null).length}` : "-",
    ]),
  )
  after.forEach(notes)
  out.push("<details><summary>Each round</summary>", "")
  table(
    ["Obsidian", "end", "copy", "wait, ms", "round", "saved last", "L", "F", "data.json", "loadData()", "really, ms", "since Obsidian opened, ms", "last step"],
    after.flatMap(({ version, how, use, waitMs, earlierMs, rows }) =>
      rows.map((row) => [
        version, how, use, earlierMs === undefined ? waitMs : `${waitMs} (later save)`, row.round, row.n,
        use.includes("L") ? row.L : "not used", use.includes("F") ? row.F : "not used", row.data,
        row.loadData, row.elapsedMs, row.sinceOpenMs, row.lastStep,
      ]),
    ),
  )
  out.push("</details>", "")
}

const loops = load("-loop-")
if (loops.length > 0) {
  // At least as new as the settings whose save was done last: what data.json held before it was cut. "The one being
  // written" is stricter: the settings whose save had started.
  const readable = (row, store) => isNumber(row[store])
  const newEnough = (row, store) => readable(row, store) && row[store] >= (row.done ?? 0)
  const newest = (row, store) => readable(row, store) && row[store] >= (row.started ?? 0)
  const count = (rows, test) => rows.filter(test).length
  out.push("## 3: copy and save without a rest, ended in the middle", "")
  table(
    [
      "Obsidian", "end", "busy, ms", "rounds", "data.json cannot be read",
      "of those: L as new as the last finished save", "L as new as the one being written",
      "of those: F as new as the last finished save", "F as new as the one being written",
      "data.json and F both cannot be read", "F cannot be read", "all rounds: L as new as the last finished save", "still not readable a second later",
    ],
    loops.map(({ version, how, busyMs, rows }) => {
      const broken = rows.filter((row) => !readable(row, "data"))
      return [
        version, how, busyMs, rows.length, broken.length,
        count(broken, (row) => newEnough(row, "L")), count(broken, (row) => newest(row, "L")),
        count(broken, (row) => newEnough(row, "F")), count(broken, (row) => newest(row, "F")),
        count(broken, (row) => !readable(row, "F")), count(rows, (row) => !readable(row, "F")),
        count(rows, (row) => newEnough(row, "L")),
        count(rows, (row) => row.later && (!isNumber(row.later.data) || !isNumber(row.later.F))),
      ]
    }),
  )
  loops.forEach(notes)
  out.push("<details><summary>Each round</summary>", "")
  table(
    ["Obsidian", "end", "busy, ms", "round", "lasted, ms", "last finished save", "last started save", "last step", "L", "F", "data.json", "loadData()"],
    loops.flatMap(({ version, how, busyMs, rows }) =>
      rows.map((row) => [version, how, busyMs, row.round, row.lastedMs, row.done, row.started, row.lastStep, row.L, row.F, row.data, row.loadData]),
    ),
  )
  out.push("</details>", "")
}

for (const scene of load("-vaults")) {
  out.push(`## 4: two vaults on one user-data-dir (${scene.version})`, "")
  table(
    ["when", "L in the first", "L in the second", "names in the storage"],
    scene.seen.map(({ when, one, two, keys }) => [when, one, two, keys.join(", ")]),
  )
  notes(scene)
}

for (const scene of load("-sizes")) {
  out.push(`## 5: how much L takes (${scene.version})`, "")
  table(
    ["settings", "bytes of JSON", "saveLocalStorage", "ms", "console", "there at once", "after a reload", "after closing and opening"],
    scene.rows.map((r) => [r.name, r.bytes, r.threw ?? "returned", r.ms, r.console.join(" / "), r.atOnce, r.afterReload, r.afterClose]),
  )
}

if (out.length === 0) out.push("The scenes wrote nothing. See run.log.")
fs.writeFileSync(path.join(dir, "summary.md"), `${out.join("\n")}\n`)
console.log(out.join("\n"))
