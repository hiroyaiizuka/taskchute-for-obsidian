import { expect, test } from "@playwright/test"
import { firstLoadData, heldInDevice, reload, sleep, withPlace } from "./lev715-copy-obsidian"
import { type Held, type OnDisk, PROBE, type Probe, onDisk, save, stepsSince } from "./lev715-copy-probe"

// Scene 3: copy and save without a rest, and end it in the middle.

const BYTES = 20_000
// How long it goes on before the end. A copy that reaches the disk late has its chance in the longest one.
const LASTS_MS = [500, 1_500, 7_000]

interface Row extends OnDisk {
  round: number
  lastedMs: number
  lastStep: string | null
  /** The newest settings whose save was started, and whose save was done. */
  started: number | null
  done: number | null
  L: Held
  loadData: string
  /** The files a second later, when one of them could not be read. */
  later?: OnDisk
}

function group(): { how: "kill" | "reload"; busyMs: number; rounds: number }[] {
  switch (process.env.GROUP) {
    case "loop-kill-0": return [{ how: "kill", busyMs: 0, rounds: 36 }]
    case "loop-kill-30": return [{ how: "kill", busyMs: 30, rounds: 36 }]
    case "loop-reload": return [{ how: "reload", busyMs: 0, rounds: 40 }, { how: "reload", busyMs: 30, rounds: 40 }]
    default: return []
  }
}

for (const { how, busyMs, rounds } of group()) {
  const name = `loop-${how}-busy-${busyMs}`
  test(name, async ({}, info) => {
    test.setTimeout(420_000)
    await withPlace(info, ["vault"], async (place) => {
      const rows: Row[] = []
      for (let round = 1; round <= rounds; round += 1) {
        const from = round * 1_000_000
        const startedAt = await place.page.evaluate(
          ({ id, from, bytes, busyMs }) => {
            void (window.app.plugins.plugins[id] as Probe).loop(from, bytes, "LF", busyMs)
            return Date.now()
          },
          { id: PROBE, from, bytes: BYTES, busyMs },
        )
        // A reload does not depend on what has reached the disk, so it need not go on for long. Long enough for the first
        // save to be done, though: data.json may still be cut from the round before, as nothing here puts it right.
        const lasts = how === "reload" ? 500 : LASTS_MS[round % LASTS_MS.length]
        await sleep(lasts + round * 7)
        let endedAt: number
        if (how === "kill") {
          endedAt = place.kill()
          await place.end()
        } else {
          endedAt = Date.now()
          await reload(place.page)
        }
        const disk = onDisk(place.vaultDir)
        const { last, started, done } = stepsSince(place.vaultDir, from)
        if (how === "kill") await place.open()
        const row: Row = {
          round,
          lastedMs: endedAt - startedAt,
          lastStep: last,
          started,
          done,
          L: await heldInDevice(place.page),
          ...disk,
          loadData: await firstLoadData(place.page),
        }
        if (typeof disk.data !== "number" || typeof disk.F !== "number") {
          await sleep(1_000)
          row.later = onDisk(place.vaultDir)
        }
        rows.push(row)
        save(name, {
          how, busyMs, rows,
          startedOver: place.startedOver,
          console: [...new Set(place.console)].slice(0, 5),
        })
      }
      expect(rows.length).toBe(rounds)
      // The control: every round had come to saving.
      expect(rows.filter((row) => row.started === null).length).toBe(0)
    })
  })
}
