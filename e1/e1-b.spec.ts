import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { test } from "../../fixtures"
import {
  ACTIONS,
  type E1Window,
  FILLER_NOTES,
  Report,
  byHand,
  centre,
  changedElsewhere,
  dayChanges,
  filler,
  fillerNote,
  finish,
  landed,
  mark,
  monthFiles,
  nextArrow,
  press,
  random,
  showDay,
  sleep,
  start,
  statePath,
  tidy,
  vaultFiles,
} from "../../helpers/e1"

// LEV-665, b: one TaskChute screen, and files that change without it, as when
// another device's work arrives. Values, no judgement.

const MINUTES = 60_000

async function round(page: Page, report: Report, label: string, body: () => Promise<void>): Promise<void> {
  try {
    await body()
  } catch (error) {
    report.error(label, error)
  }
  await tidy(page).catch((error: unknown) => report.error(`${label} tidy`, error))
}

/**
 * disk: another program writes the file, and Obsidian finds out by watching.
 * app: the file is written through Obsidian's own adapter, from inside.
 */
type Way = "disk" | "app"
async function write(page: Page, vaultDir: string, file: string, text: string, way: Way): Promise<void> {
  if (way === "disk") {
    fs.writeFileSync(path.join(vaultDir, file), text)
    return
  }
  await page.evaluate(
    async ([name, data]) => {
      const { adapter } = window.app.vault as unknown as { adapter: { write(p: string, d: string): Promise<void> } }
      await adapter.write(name, data)
    },
    [file, text] as const,
  )
}

/** A task note as another device left it: its text differs from the last time. */
let edits = 0
const editedNote = (n: number) => fillerNote(n, `Edited elsewhere ${++edits}.`)

test.describe("b-proof", () => {
  const days = dayChanges(8).map((c) => c.b)
  test.use({ seedVault: vaultFiles(monthFiles(days)) })

  test("b-proof DELAYED: the month arrives while the list is being read", async ({ obsidian }, info) => {
    test.setTimeout(8 * MINUTES)
    const { page, vaultDir } = obsidian
    const report = new Report("b-proof-DELAYED", info)
    await start(page)
    for (const [i, day] of days.entries()) {
      const arrives = i % 2 === 0
      const label = `#${i} ${arrives ? "the month arrives" : "only the note"}`
      await round(page, report, label, async () => {
        await showDay(page, day)
        const text = changedElsewhere(vaultDir, day, `proof-${i}`)
        const from = await mark(page)
        await page.evaluate((file) => {
          ;(window as unknown as E1Window).__e1.slowNote = { path: file, ms: 1_500 }
        }, filler(1))
        await write(page, vaultDir, filler(0), editedNote(0), "disk")
        await page.waitForFunction(
          (n) => (window as unknown as E1Window).__e1.ev.slice(n).some((e) => e.ev === "load+"),
          from,
          { timeout: 10_000 },
        )
        await sleep(300)
        if (arrives) await write(page, vaultDir, statePath(day.slice(0, 7)), text, "disk")
        await sleep(1_500)
        await page.evaluate(() => {
          ;(window as unknown as E1Window).__e1.slowNote = null
        })
        await finish(page, vaultDir, report, { label, day, from, fields: { delayed: true, arrives } })
      })
    }
    report.tally(["delayed", "arrives"])
    await report.close(obsidian.errors)
  })
})

test.describe("b-state", () => {
  const days = dayChanges(20).map((c) => c.b)
  test.use({ seedVault: vaultFiles(monthFiles(days)) })

  test("b-state: only the month arrives", async ({ obsidian }, info) => {
    test.setTimeout(8 * MINUTES)
    const { page, vaultDir } = obsidian
    const report = new Report("b-state", info)
    await start(page)
    for (const [i, day] of days.entries()) {
      const way: Way = i % 2 === 0 ? "disk" : "app"
      const label = `#${i} ${way}`
      await round(page, report, label, async () => {
        await showDay(page, day)
        const text = changedElsewhere(vaultDir, day, `state-${i}`)
        const from = await mark(page)
        await write(page, vaultDir, statePath(day.slice(0, 7)), text, way)
        await sleep(700)
        await finish(page, vaultDir, report, { label, day, from, fields: { way } })
      })
    }
    report.tally(["way"])
    await report.close(obsidian.errors)
  })
})

test.describe("b-pair", () => {
  /** How long after the note the month arrives, in ms; below 0 the month is first. */
  const GAPS = [-150, -50, -20, 0, 20, 50, 100, 200, 400]
  const REPEATS = 5
  const days = dayChanges(GAPS.length * REPEATS * 2).map((c) => c.b)
  test.use({ seedVault: vaultFiles(monthFiles(days)) })

  test("b-pair: a task note and the month arrive close together", async ({ obsidian }, info) => {
    test.setTimeout(18 * MINUTES)
    const { page, vaultDir } = obsidian
    const report = new Report("b-pair", info)
    await start(page)
    let i = 0
    for (let repeat = 0; repeat < REPEATS; repeat++) {
      for (const gap of GAPS) {
        for (const way of ["disk", "app"] as const) {
          const day = days[i]
          const label = `month ${gap}ms after the note, ${way} #${repeat}`
          const noteIndex = i % FILLER_NOTES
          i += 1
          await round(page, report, label, async () => {
            await showDay(page, day)
            const text = changedElsewhere(vaultDir, day, `pair-${i}`)
            const from = await mark(page)
            const month = () => write(page, vaultDir, statePath(day.slice(0, 7)), text, way)
            const aNote = () => write(page, vaultDir, filler(noteIndex), editedNote(noteIndex), way)
            await (gap < 0 ? month() : aNote())
            if (gap !== 0) await sleep(Math.abs(gap))
            await (gap < 0 ? aNote() : month())
            await sleep(700)
            await finish(page, vaultDir, report, { label, day, from, fields: { gap, way } })
          })
        }
      }
    }
    report.tally(["way", "gap"])
    report.tally(["way"])
    await report.close(obsidian.errors)
  })
})

test.describe("b-open", () => {
  const changes = dayChanges(44)
  test.use({ seedVault: vaultFiles(monthFiles(changes.flatMap((c) => [c.a, c.b]))) })

  test("b-open: the month arrives, and 0 to 1.2 s later the next day is opened", async ({ obsidian }, info) => {
    test.setTimeout(15 * MINUTES)
    const { page, vaultDir } = obsidian
    const report = new Report("b-open", info)
    const next = random(4242)
    await start(page)
    for (const [i, { a, b }] of changes.entries()) {
      const wait = Math.round(next() * 1_200)
      const way: Way = i % 2 === 0 ? "disk" : "app"
      const label = `#${i} opened ${wait}ms after, ${way}`
      await round(page, report, label, async () => {
        await showDay(page, a)
        const arrow = await centre(nextArrow(page))
        const text = changedElsewhere(vaultDir, b, `open-${i}`)
        const from = await mark(page)
        await write(page, vaultDir, statePath(b.slice(0, 7)), text, way)
        await sleep(wait)
        await press(page, arrow)
        await sleep(700)
        await finish(page, vaultDir, report, {
          label,
          day: b,
          from,
          other: [a],
          fields: { wait, way, half: wait < 400 ? "0-400" : wait < 700 ? "400-700" : "700-1200" },
        })
      })
    }
    report.tally(["half"])
    report.tally(["way"])
    await report.close(obsidian.errors)
  })
})

test.describe("b-burst", () => {
  const days = dayChanges(32).map((c) => c.b)
  test.use({ seedVault: vaultFiles(monthFiles(days)) })

  test("b-burst: three notes and the month arrive in turn, 20 to 250 ms apart", async ({ obsidian }, info) => {
    test.setTimeout(12 * MINUTES)
    const { page, vaultDir } = obsidian
    const report = new Report("b-burst", info)
    const next = random(90210)
    await start(page)
    for (const [i, day] of days.entries()) {
      const way: Way = i % 2 === 0 ? "disk" : "app"
      const place = Math.floor(next() * 4)
      const waits = [0, 1, 2].map(() => Math.round(20 + next() * 230))
      const label = `#${i} month ${place + 1} of 4, waits ${waits.join("/")}, ${way}`
      await round(page, report, label, async () => {
        await showDay(page, day)
        const text = changedElsewhere(vaultDir, day, `burst-${i}`)
        const from = await mark(page)
        for (let n = 0; n < 4; n++) {
          if (n === place) await write(page, vaultDir, statePath(day.slice(0, 7)), text, way)
          else {
            const index = (i * 4 + n) % FILLER_NOTES
            await write(page, vaultDir, filler(index), editedNote(index), way)
          }
          if (n < 3) await sleep(waits[n])
        }
        await sleep(700)
        await finish(page, vaultDir, report, { label, day, from, fields: { way, place: place + 1 } })
      })
    }
    report.tally(["place"])
    report.tally(["way"])
    await report.close(obsidian.errors)
  })
})

test.describe("b-work", () => {
  const days = dayChanges(32).map((c) => c.b)
  test.use({ seedVault: vaultFiles(monthFiles(days)) })

  test("b-work: the month arrives while the mouse changes a row", async ({ obsidian }, info) => {
    test.setTimeout(12 * MINUTES)
    const { page, vaultDir } = obsidian
    const report = new Report("b-work", info)
    const next = random(777)
    await start(page)
    for (const [i, day] of days.entries()) {
      const action = ACTIONS[i % ACTIONS.length]
      const wait = Math.round(next() * 800)
      const label = `#${i} ${action} from ${wait}ms after`
      await round(page, report, label, async () => {
        await showDay(page, day)
        const text = changedElsewhere(vaultDir, day, `work-${i}`)
        const from = await mark(page)
        await write(page, vaultDir, statePath(day.slice(0, 7)), text, "disk")
        await sleep(wait)
        await byHand(page, action)
        await sleep(700)
        const kept = await landed(page, vaultDir, action, [day])
        await finish(page, vaultDir, report, {
          label,
          day,
          from,
          fields: { action, wait, changeKept: kept.length > 0 },
        })
      })
    }
    report.tally(["action"])
    await report.close(obsidian.errors)
  })
})
