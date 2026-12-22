import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { test } from "../../fixtures"
import {
  type E1Window,
  type Ev,
  FILLER_NOTES,
  HAND,
  Report,
  centre,
  changedElsewhere,
  dayChanges,
  eventsFrom,
  filler,
  fillerNote,
  finish,
  mark,
  monthFiles,
  moveByHand,
  nextArrow,
  press,
  pressOn,
  random,
  routine,
  settle,
  showDay,
  sleep,
  start,
  statePath,
  tidy,
  vaultFiles,
} from "../../helpers/e1"

// LEV-665, b again. In e1-b.spec.ts the notes changed only in their text, which
// the list does not read again for, so a note and the month never met there.
// Here a property of the note changes. Values, no judgement.

const MINUTES = 60_000

async function round(page: Page, report: Report, label: string, body: () => Promise<void>): Promise<void> {
  try {
    await body()
  } catch (error) {
    report.error(label, error)
  }
  await tidy(page).catch((error: unknown) => report.error(`${label} tidy`, error))
}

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

let edits = 0
/** The note with one more property changed, as another device saved it. */
const editedNote = (n: number) =>
  fillerNote(n).replace("routine_enabled: true", `routine_enabled: true\nedited_elsewhere: ${++edits}`)

/**
 * Whether the plugin's 500 ms wait after the month's arrival ran out while the
 * list was being read, which is the meeting this looks for.
 */
function met(events: Ev[]): boolean {
  const arrivals = events.filter((e) => e.ev === "outside-change")
  let from: number | null = null
  for (const event of events) {
    if (event.ev === "load+") from = event.t
    else if (event.ev === "load-" && from !== null) {
      const begun = from
      if (arrivals.some((a) => a.on === true || (a.t + 500 >= begun && a.t + 500 <= event.t))) return true
      from = null
    }
  }
  return false
}

async function end(
  page: Page,
  vaultDir: string,
  report: Report,
  at: { label: string; day: string; from: number; fields: Record<string, unknown> },
): Promise<void> {
  await settle(page)
  const events = await eventsFrom(page, at.from)
  await finish(page, vaultDir, report, {
    ...at,
    fields: { ...at.fields, met: met(events), loads: events.filter((e) => e.ev === "load+").length },
  })
}

test.describe("b2-proof", () => {
  const changes = dayChanges(12)
  test.use({ seedVault: vaultFiles(monthFiles(changes.flatMap((c) => [c.a, c.b]))) })

  test("b2-proof DELAYED: a held-back read shows the emptied day, and the same without the change does not", async ({ obsidian }, info) => {
    test.setTimeout(10 * MINUTES)
    const { page, vaultDir } = obsidian
    const report = new Report("b2-proof-DELAYED", info)
    await start(page)
    for (const [i, { a, b }] of changes.entries()) {
      const kind = i < 6 ? "b" : "c"
      const act = i % 2 === 0
      const label = `#${i} ${kind} ${act ? "with the change" : "without it"}`
      await round(page, report, label, async () => {
        if (kind === "b") {
          await showDay(page, b)
          const text = changedElsewhere(vaultDir, b, `proof-${i}`)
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
          if (act) await write(page, vaultDir, statePath(b.slice(0, 7)), text, "disk")
          await sleep(1_500)
          await page.evaluate(() => {
            ;(window as unknown as E1Window).__e1.slowNote = null
          })
          await end(page, vaultDir, report, { label, day: b, from, fields: { delayed: true, kind, act } })
          return
        }
        await showDay(page, a)
        const from = await mark(page)
        await page.evaluate(() => {
          ;(window as unknown as E1Window).__e1.slowState = 1_500
        })
        await pressOn(page, nextArrow(page))
        await sleep(HAND)
        if (act) await moveByHand(page, routine(1))
        await sleep(1_500)
        await page.evaluate(() => {
          ;(window as unknown as E1Window).__e1.slowState = 0
        })
        await end(page, vaultDir, report, { label, day: b, from, fields: { delayed: true, kind, act } })
      })
    }
    report.tally(["kind", "act"])
    await report.close(obsidian.errors)
  })
})

test.describe("b2-pair", () => {
  /** How long after the note the month arrives, in ms; below 0 the month is first. */
  const GAPS = [-200, -100, -50, -20, 0, 20, 50, 100, 200, 400]
  const REPEATS = 5
  const days = dayChanges(GAPS.length * REPEATS * 2).map((c) => c.b)
  test.use({ seedVault: vaultFiles(monthFiles(days)) })

  test("b2-pair: a task note's property and the month arrive close together, nobody touches anything", async ({ obsidian }, info) => {
    test.setTimeout(20 * MINUTES)
    const { page, vaultDir } = obsidian
    const report = new Report("b2-pair", info)
    await start(page)
    let i = 0
    for (let repeat = 0; repeat < REPEATS; repeat++) {
      for (const gap of GAPS) {
        for (const way of ["disk", "app"] as const) {
          const day = days[i]
          const index = i % FILLER_NOTES
          const label = `month ${gap}ms after the note, ${way} #${repeat}`
          i += 1
          await round(page, report, label, async () => {
            await showDay(page, day)
            const text = changedElsewhere(vaultDir, day, `pair-${i}`)
            const from = await mark(page)
            const month = () => write(page, vaultDir, statePath(day.slice(0, 7)), text, way)
            const aNote = () => write(page, vaultDir, filler(index), editedNote(index), way)
            await (gap < 0 ? month() : aNote())
            if (gap !== 0) await sleep(Math.abs(gap))
            await (gap < 0 ? aNote() : month())
            await sleep(700)
            await end(page, vaultDir, report, { label, day, from, fields: { gap, way } })
          })
        }
      }
    }
    report.tally(["gap"])
    report.tally(["way"])
    report.tally(["met"])
    await report.close(obsidian.errors)
  })
})

test.describe("b2-burst", () => {
  const days = dayChanges(60).map((c) => c.b)
  test.use({ seedVault: vaultFiles(monthFiles(days)) })

  test("b2-burst: three notes and the month arrive in turn, 20 to 250 ms apart, nobody touches anything", async ({ obsidian }, info) => {
    test.setTimeout(15 * MINUTES)
    const { page, vaultDir } = obsidian
    const report = new Report("b2-burst", info)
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
        await end(page, vaultDir, report, { label, day, from, fields: { way, place: place + 1 } })
      })
    }
    report.tally(["place"])
    report.tally(["way"])
    report.tally(["met"])
    await report.close(obsidian.errors)
  })
})

test.describe("b2-open", () => {
  const changes = dayChanges(80)
  test.use({ seedVault: vaultFiles(monthFiles(changes.flatMap((c) => [c.a, c.b]))) })

  test("b2-open: the month arrives, and 0.25 to 0.55 s later the mouse opens the next day", async ({ obsidian }, info) => {
    test.setTimeout(20 * MINUTES)
    const { page, vaultDir } = obsidian
    const report = new Report("b2-open", info)
    const next = random(5151)
    await start(page)
    for (const [i, { a, b }] of changes.entries()) {
      const wait = Math.round(250 + next() * 300)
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
        await settle(page)
        const events = await eventsFrom(page, from)
        const arrived = events.find((e) => e.ev === "outside-change")
        const click = events.find((e) => e.ev === "click")
        await end(page, vaultDir, report, {
          label,
          day: b,
          from,
          fields: { wait, way, clickAfter: arrived && click ? Math.round(click.t - arrived.t) : null },
        })
      })
    }
    report.tally(["way"])
    report.tally(["met"])
    report.numbers(["verdict"], ["clickAfter"])
    await report.close(obsidian.errors)
  })
})
