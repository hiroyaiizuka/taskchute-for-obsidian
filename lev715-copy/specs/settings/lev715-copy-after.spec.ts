import { expect, test } from "@playwright/test"
import { type Place, copyThenSave, firstLoadData, heldInDevice, reload, sleep, withPlace } from "./lev715-copy-obsidian"
import { type Held, type Use, onDisk, save, stepsSince } from "./lev715-copy-probe"

// Scenes 1 and 2: numbered settings are copied and saved, Obsidian ends (or its window is loaded again) a set time after
// the copy was kept, and Obsidian is opened again on the same folders. Which number does each store hold?

type How = "kill" | "reload" | "close"
interface Case {
  how: How
  use: Use
  waitMs: number
  rounds: number
  /** Another copy and save this long before the one that counts, in the same session. */
  earlierMs?: number
}

const CASES: Record<string, Case[]> = {
  "kill-short": [
    { how: "kill", use: "L", waitMs: 0, rounds: 10 },
    { how: "kill", use: "F", waitMs: 0, rounds: 10 },
    { how: "kill", use: "LF", waitMs: 100, rounds: 8 },
    { how: "kill", use: "LF", waitMs: 500, rounds: 8 },
    { how: "kill", use: "LF", waitMs: 1_000, rounds: 8 },
  ],
  "kill-long": [
    { how: "kill", use: "LF", waitMs: 3_000, rounds: 6 },
    { how: "kill", use: "LF", waitMs: 6_000, rounds: 6 },
    { how: "kill", use: "LF", waitMs: 10_000, rounds: 6 },
    // Not asked for: whether L is as quick for a later save as for the first one after Obsidian opened.
    { how: "kill", use: "LF", waitMs: 10_000, rounds: 5, earlierMs: 12_000 },
  ],
  leave: [
    { how: "reload", use: "L", waitMs: 0, rounds: 10 },
    { how: "reload", use: "F", waitMs: 0, rounds: 10 },
    { how: "close", use: "L", waitMs: 0, rounds: 8 },
    { how: "close", use: "F", waitMs: 0, rounds: 8 },
  ],
}

const BYTES = 20_000

interface Row {
  round: number
  /** The number of the settings that were copied and saved last. */
  n: number
  /** From the return of the call that keeps the copy to the end of Obsidian. */
  elapsedMs: number
  sinceOpenMs: number
  lastStep: string | null
  L: Held
  F: Held
  data: Held
  loadData: string
  trusted?: boolean
  quitMs?: number | null
}

async function leave(place: Place, how: How, at: number, waitMs: number): Promise<{ endedAt: number; quitMs?: number | null }> {
  if (waitMs > 0) await sleep(at + waitMs - Date.now())
  if (how === "reload") {
    const endedAt = Date.now()
    await reload(place.page)
    return { endedAt }
  }
  if (how === "close") {
    const { askedAt, quitMs } = await place.close()
    return { endedAt: askedAt, quitMs }
  }
  const endedAt = place.kill()
  await place.end()
  return { endedAt }
}

for (const { how, use, waitMs, rounds, earlierMs } of CASES[process.env.GROUP ?? ""] ?? []) {
  const name = `${how}-${use}-${waitMs}${earlierMs === undefined ? "" : "-later-save"}`
  test(name, async ({}, info) => {
    test.setTimeout(240_000)
    await withPlace(info, ["vault"], async (place) => {
      const rows: Row[] = []
      let n = 0
      for (let round = 1; round <= rounds; round += 1) {
        if (earlierMs !== undefined) {
          n += 1
          const earlier = await copyThenSave(place.page, n, BYTES, use)
          await sleep(earlier + earlierMs - Date.now())
        }
        n += 1
        const { openedAt } = place
        const at = await copyThenSave(place.page, n, BYTES, use)
        const { endedAt, quitMs } = await leave(place, how, at, waitMs)
        // The files before anything opens them again.
        const disk = onDisk(place.vaultDir)
        const lastStep = stepsSince(place.vaultDir, n).last
        if (how !== "reload") await place.open()
        rows.push({
          round,
          n,
          elapsedMs: endedAt - at,
          sinceOpenMs: at - openedAt,
          lastStep,
          L: await heldInDevice(place.page),
          ...disk,
          loadData: await firstLoadData(place.page),
          trusted: how === "reload" ? undefined : place.windows[0].trusted,
          quitMs,
        })
        save(`after-${name}`, {
          how, use, waitMs, earlierMs, rows,
          startedOver: place.startedOver,
          console: [...new Set(place.console)].slice(0, 5),
        })
      }
      expect(rows.length).toBe(rounds)
    })
  })
}
