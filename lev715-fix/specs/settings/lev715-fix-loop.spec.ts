import fs from "node:fs"
import { expect, test } from "@playwright/test"
import { type OnDisk, type Place, withPlace } from "./lev715-fix-place"
import { FILE, FIXED, readIfThere, save, sleep } from "./lev715-fix-shared"

// Scene (b): the real plugin saves its settings without a rest, and Obsidian is killed or loaded again in the middle.
// Scene (c): it is killed right after the settings came back from the copy.

const SECTIONS = [{ hour: 0, minute: 0 }, { hour: 9, minute: 0 }, { hour: 13, minute: 0 }]
// About 20 KB.
const SETTINGS = {
  projectTitlePrefix: "0",
  customSections: SECTIONS,
  folderNames: { task: "Tasks", log: "Logs", review: "Reviews" },
  slotKeys: Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`tc-task-example-${i}`, "9:00-13:00"])),
}

/** Saves one change after the other, and notes each outside the vault with a call that has reached the kernel when it returns. */
function saveOnAndOn(place: Place, from: number, busyMs: number): Promise<void> {
  return place.page.evaluate(({ notes, from, busyMs }) => {
    const files = (window as unknown as { require(name: string): typeof import("node:fs") }).require("fs")
    const plugin = window.app.plugins.plugins["taskchute-plus"] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
    const out = files.openSync(notes, "a")
    if (busyMs > 0) {
      const channel = new MessageChannel()
      channel.port1.onmessage = () => {
        const end = performance.now() + busyMs
        while (performance.now() < end) { /* the screen is busy */ }
        channel.port2.postMessage(0)
      }
      channel.port2.postMessage(0)
    }
    void (async () => {
      for (let n = from; ; n += 1) {
        files.writeSync(out, `S ${n}\n`)
        plugin.settings.projectTitlePrefix = String(n)
        await plugin.saveSettings()
        files.writeSync(out, `D ${n}\n`)
      }
    })()
  }, { notes: `${place.vaultDir}.notes`, from, busyMs })
}

function newest(place: Place, word: "S" | "D", from: number): number | null {
  const numbers = (readIfThere(`${place.vaultDir}.notes`) ?? "").split("\n").map((line) => line.split(" "))
    .filter(([w, n]) => w === word && Number(n) >= from).map(([, n]) => Number(n))
  return numbers.at(-1) ?? null
}

interface Row {
  round: number
  /** The newest change whose save was started, and whose save was done. */
  started: number | null
  done: number | null
  /** Not known for a reload: the next start has put them right by the time one can look. */
  atTheEnd: OnDisk | null
  next: Awaited<ReturnType<Place["running"]>>
  /** The files a while after the next start. */
  after: OnDisk
}

const right = ({ started, done, next }: Row, before: number) =>
  Number(next.is) >= (done ?? before) && Number(next.is) <= (started ?? before) && next.sections === SECTIONS.length

function group(): { how: "kill" | "reload"; busyMs: number; rounds: number }[] {
  switch (process.env.GROUP) {
    case "kill-0": return [{ how: "kill", busyMs: 0, rounds: 30 }]
    case "kill-30": return [{ how: "kill", busyMs: 30, rounds: 30 }]
    case "reload": return [{ how: "reload", busyMs: 0, rounds: 30 }, { how: "reload", busyMs: 30, rounds: 30 }]
    default: return []
  }
}

/** A busy screen lengthens the time the file is empty, and still 30 rounds can all miss it: then it goes on up to this. */
const MOST = 90
const hit = (rows: Row[]) => rows.some((one) => (one.atTheEnd ? one.atTheEnd.file !== "readable" : one.next.restored))

for (const { how, busyMs, rounds } of group()) {
  test(`${how}-busy-${busyMs}`, async ({}, info) => {
    test.setTimeout(420_000)
    await withPlace(info, [SETTINGS], ".obsidian", async (place) => {
      await place.open()
      await sleep(1_500)
      const rows: Row[] = []
      let before = 0
      const wrong: number[] = []
      for (let round = 1; round <= rounds || (busyMs > 0 && round <= MOST && !hit(rows)); round += 1) {
        const from = round * 100_000
        await saveOnAndOn(place, from, busyMs)
        // Spread over the time of a save, or two, so that the rounds do not all end in the same part of one.
        await sleep(400 + ((round * 37) % 300))
        if (how === "kill") await place.end()
        const atTheEnd = how === "kill" ? place.onDisk() : null
        if (how === "kill") await place.open()
        else {
          await place.page.reload()
          await place.loaded()
        }
        const next = await place.running()
        const row: Row = { round, started: newest(place, "S", from), done: newest(place, "D", from), atTheEnd, next, after: FIXED ? await place.settled() : place.onDisk() }
        rows.push(row)
        if (!right(row, before)) wrong.push(round)
        before = Number(next.is)
        save(`loop-${how}-busy-${busyMs}`, {
          how, busyMs, wrong, startedOver: place.startedOver, rows, console: [...new Set(place.console)].slice(0, 5),
          counts: {
            rounds: rows.length,
            fileUnreadable: how === "reload" ? "not seen" : rows.filter((one) => one.atTheEnd?.file !== "readable").length,
            bothUnreadable: how === "reload" ? "not seen" : rows.filter((one) => one.atTheEnd?.file !== "readable" && one.atTheEnd?.copy !== "readable").length,
            restored: rows.filter((one) => one.next.restored).length,
            halted: rows.filter((one) => one.next.halted).length,
            wrong: wrong.length,
          },
        })
        if (next.halted) break
      }
      // The control: every round had come to saving.
      expect(rows.filter(({ started }) => started === null).map(({ round }) => round)).toEqual([])
      if (!FIXED) return
      expect(wrong).toEqual([])
      expect(rows.length).toBeGreaterThanOrEqual(rounds)
      expect(rows.filter(({ after }) => after.file !== "readable" || after.copy !== "readable").map(({ round }) => round)).toEqual([])
      // The control: some of them were what this is about. On an idle screen the file is empty too briefly to count on it.
      if (busyMs > 0) expect(hit(rows)).toBe(true)
      expect(rows.filter(({ atTheEnd, next }) => atTheEnd && atTheEnd.file !== "readable" && !next.restored).map(({ round }) => round)).toEqual([])
    })
  })
}

if (process.env.GROUP === "again") {
  test("killed right after the settings came back", async ({}, info) => {
    test.setTimeout(420_000)
    await withPlace(info, [SETTINGS], ".obsidian", async (place) => {
      await place.open()
      await sleep(1_500)
      // Long enough for the vault's trust to be on the disk: later starts have nobody connected to give it.
      await place.close()
      const file = place.pathOf(FILE)
      const rows: { round: number; repairSeenMs: number | null; killedAfterMs: number; atTheEnd: OnDisk; next: Awaited<ReturnType<Place["running"]>> }[] = []
      for (let round = 1; round <= 24; round += 1) {
        fs.writeFileSync(file, "")
        const { mtimeMs } = fs.statSync(file)
        const from = Date.now()
        await place.startAlone()
        // The first write of the start is the one that puts data.json right.
        let repairSeenMs: number | null = null
        while (repairSeenMs === null && Date.now() - from < 20_000) {
          if (fs.statSync(file).mtimeMs !== mtimeMs) repairSeenMs = Date.now() - from
          else await new Promise((resolve) => setImmediate(resolve))
        }
        // From in the middle of that write to well after the copy was written behind it.
        const killedAfterMs = [0, 0, 1, 2, 5, 10, 20, 50][round % 8]
        const until = performance.now() + killedAfterMs
        while (performance.now() < until) { /* sleep() is too coarse here */ }
        await place.end()
        const atTheEnd = place.onDisk()
        await place.open()
        const next = await place.running()
        await place.settled()
        await place.end()
        rows.push({ round, repairSeenMs, killedAfterMs, atTheEnd, next })
        save("again", {
          rows, console: [...new Set(place.console)].slice(0, 5),
          counts: {
            rounds: rows.length,
            repairSeen: rows.filter((row) => row.repairSeenMs !== null).length,
            fileUnreadable: rows.filter((row) => row.atTheEnd.file !== "readable").length,
            copyUnreadable: rows.filter((row) => row.atTheEnd.copy !== "readable").length,
            bothUnreadable: rows.filter((row) => row.atTheEnd.file !== "readable" && row.atTheEnd.copy !== "readable").length,
            restoredAgain: rows.filter((row) => row.next.restored).length,
            wrong: rows.filter((row) => row.next.is !== "0" || row.next.sections !== SECTIONS.length).length,
          },
        })
      }
      expect(rows.filter(({ repairSeenMs }) => repairSeenMs === null).map(({ round }) => round)).toEqual([])
      expect(rows.filter(({ next }) => next.is !== "0" || next.sections !== SECTIONS.length).map(({ round }) => round)).toEqual([])
      expect(rows.filter(({ atTheEnd }) => atTheEnd.file !== "readable" && atTheEnd.copy !== "readable").map(({ round }) => round)).toEqual([])
    })
  })
}
