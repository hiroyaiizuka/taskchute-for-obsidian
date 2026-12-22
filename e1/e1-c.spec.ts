import { spawnSync } from "node:child_process"
import type { Page } from "@playwright/test"
import { test } from "../../fixtures"
import {
  ACTIONS,
  BIG,
  type E1Window,
  type Ev,
  HAND,
  Report,
  TODAY,
  addDays,
  byHand,
  centre,
  changedElsewhere,
  dayChanges,
  eventsFrom,
  fileDay,
  finish,
  gone,
  landed,
  mark,
  monthFiles,
  moveByHand,
  nextArrow,
  once,
  onceNote,
  openRecipe,
  press,
  pressOn,
  prevArrow,
  random,
  recipeBox,
  routine,
  rowOf,
  settle,
  showDay,
  sleep,
  start,
  statePath,
  tidy,
  vaultFiles,
} from "../../helpers/e1"
import fs from "node:fs"
import path from "node:path"

// LEV-665, c: one TaskChute screen, no other device. The day is changed with
// the arrow, and something is done around that moment. Values, no judgement.

const MINUTES = 60_000

/** One round: errors are printed, and the next round still runs. */
async function round(page: Page, report: Report, label: string, body: () => Promise<void>): Promise<void> {
  try {
    await body()
  } catch (error) {
    report.error(label, error)
  }
  await tidy(page).catch((error: unknown) => report.error(`${label} tidy`, error))
}

const setSlowState = (page: Page, ms: number) =>
  page.evaluate((value) => {
    ;(window as unknown as E1Window).__e1.slowState = value
  }, ms)

test.describe("c-proof", () => {
  const changes = dayChanges(6)
  test.use({ seedVault: vaultFiles(monthFiles(changes.map((c) => c.b))) })

  test("c-proof DELAYED: the check tells an emptied day from a whole one", async ({ obsidian }, info) => {
    test.setTimeout(8 * MINUTES)
    const { page, vaultDir } = obsidian
    const report = new Report("c-proof-DELAYED", info)
    await start(page)
    for (const [i, { a, b }] of changes.entries()) {
      const act = i % 2 === 0
      await round(page, report, `${i}`, async () => {
        await showDay(page, a)
        const from = await mark(page)
        // The month's file takes 1.5 s to read: the rows of day a stay on screen meanwhile.
        await setSlowState(page, 1_500)
        await pressOn(page, nextArrow(page))
        await sleep(HAND)
        if (act) await byHand(page, "duplicate")
        await sleep(1_500)
        await setSlowState(page, 0)
        await finish(page, vaultDir, report, {
          label: `${i} ${act ? "duplicate while the day is read" : "nothing done"}`,
          day: b,
          from,
          fields: { delayed: true, act },
        })
      })
    }
    report.tally(["delayed", "act"])
    await report.close(obsidian.errors)
  })
})

test.describe("c-time", () => {
  // Each month is opened from the last day of the one before it.
  const months = Array.from({ length: 13 }, (_, i) => `${2016 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`)
  test.use({ seedVault: vaultFiles(monthFiles(months.map((m) => `${m}-01`))) })

  /** From the press of the arrow (the click) to each step, in ms. */
  function times(events: Ev[], day: string): Record<string, number | null> {
    const click = events.find((e) => e.ev === "click" && e.by?.includes("date-nav-arrow"))
    const since = (find: (e: Ev) => boolean) => {
      const hit = click && events.find((e) => e.t >= click.t && find(e))
      return click && hit ? Math.round((hit.t - click.t) * 10) / 10 : null
    }
    const cleared = since((e) => e.ev === "clear" && e.day === day)
    const inHand = since((e) => e.ev === "read-" && e.day === day)
    return {
      cleared,
      inHand,
      readWindow: cleared !== null && inHand !== null ? Math.round((inHand - cleared) * 10) / 10 : null,
      rows: since((e) => e.ev === "render" && e.day === day && (e.n ?? 0) > 0),
      painted: since((e) => e.ev === "paint" && e.day === day),
      loadEnd: since((e) => e.ev === "load-"),
      reloadEnd: since((e) => e.ev === "reload-"),
    }
  }

  test("c-time: from the arrow to the day's record and its rows", async ({ obsidian }, info) => {
    test.setTimeout(14 * MINUTES)
    const { page, vaultDir } = obsidian
    const report = new Report("c-time", info)
    await start(page)
    // Files the runner has just written are in the system's cache; dropping it
    // is as cold as a disk gets here. Linux only, and only where sudo needs no password.
    const drop = () => spawnSync("sudo", ["-n", "sh", "-c", "sync; echo 3 > /proc/sys/vm/drop_caches"]).status === 0
    for (const month of months) {
      const b = `${month}-01`
      const a = addDays(b, -1)
      const size = fs.statSync(path.join(vaultDir, statePath(month))).size
      for (const kind of ["first", "again", "cold"]) {
        await round(page, report, `${b} ${kind}`, async () => {
          if (kind === "first") await showDay(page, a)
          else {
            await pressOn(page, prevArrow(page))
            await settle(page)
          }
          if (kind === "cold" && !drop()) return
          const from = await mark(page)
          await pressOn(page, nextArrow(page))
          await settle(page)
          const events = await eventsFrom(page, from)
          report.add({ kind, day: b, bytes: size, ...times(events, b), verdict: gone(b, fileDay(vaultDir, b)).length })
          report.trace(`${b} ${kind}`, events, false)
        })
      }
    }
    report.numbers(["kind"], ["bytes", "cleared", "inHand", "readWindow", "rows", "painted", "loadEnd", "reloadEnd"])
    await report.close(obsidian.errors)
  })
})

test.describe("c-fast", () => {
  const WAITS = [0, 2, 5, 10, 15, 25, 50, 100]
  const REPEATS = 3
  const changes = dayChanges(WAITS.length * ACTIONS.length * REPEATS)
  test.use({ seedVault: vaultFiles(monthFiles(changes.flatMap((c) => [c.a, c.b]))) })

  test("c-fast TOOL: both presses come from a script, 0 to 100 ms apart", async ({ obsidian }, info) => {
    test.setTimeout(18 * MINUTES)
    const { page, vaultDir } = obsidian
    const report = new Report("c-fast-TOOL", info)
    await start(page)
    let i = 0
    for (let repeat = 0; repeat < REPEATS; repeat++) {
      for (const wait of WAITS) {
        for (const action of ACTIONS) {
          const { a, b } = changes[i++]
          const label = `${action} +${wait}ms #${repeat}`
          await round(page, report, label, async () => {
            await showDay(page, a)
            // The second press is made ready first: its menu, question or window is open on day a.
            if (action === "duplicate" || action === "delete") {
              await pressOn(page, rowOf(page, routine(1)).locator(".settings-task-button"))
              await page.locator(".task-settings-tooltip .delete-item").waitFor()
            }
            if (action === "delete") {
              await pressOn(page, page.locator(".task-settings-tooltip .delete-item"))
              await page.locator(".modal-container .mod-warning").waitFor()
            }
            if (action === "recipe") await openRecipe(page)
            const from = await mark(page)
            await page.evaluate(
              async ([what, ms, notePath]) => {
                const view = (window as unknown as E1Window).__e1View()
                const instance = view.taskInstances.find((x) => x.task.path === notePath)
                const pick: Record<string, () => HTMLElement | null | undefined> = {
                  duplicate: () =>
                    Array.from(document.querySelectorAll<HTMLElement>(".task-settings-tooltip .tooltip-item")).find(
                      (el) => el.textContent?.includes("Duplicate"),
                    ),
                  delete: () => document.querySelector<HTMLElement>(".modal-container .mod-warning"),
                  recipe: () =>
                    document.querySelectorAll<HTMLElement>(".recipe-run-popover .recipe-run-step-check input")[2],
                }
                const target = pick[what]?.()
                if (what !== "move" && !target) throw new Error(`nothing to press for ${what}`)
                const arrows = view.containerEl.querySelectorAll<HTMLElement>(".date-nav-arrow")
                arrows[arrows.length - 1].click()
                if (ms > 0) {
                  await new Promise<void>((resolve) => {
                    window.setTimeout(resolve, ms)
                  })
                }
                if (what === "move") await view.taskMutationService.moveInstanceToSlot(instance, "8:00-12:00")
                else target?.click()
              },
              [action, wait, routine(1)] as const,
            )
            await settle(page)
            const landedOn = await landed(page, vaultDir, action, [a, b])
            await finish(page, vaultDir, report, {
              label,
              day: b,
              from,
              other: [a],
              fields: { action, wait, landedOn: landedOn.map((d) => (d === a ? "a" : "b")) },
            })
          })
        }
      }
    }
    report.tally(["action", "wait"])
    report.tally(["action"])
    await report.close(obsidian.errors)
  })
})

test.describe("c-hand", () => {
  // 100 ms is faster than a hand that goes from one button to another; it is
  // here for the rows of day a that may still be on screen.
  const WAITS = [100, 250, 400, 700]
  const KINDS = [...ACTIONS, "recipe left open"] as const
  const REPEATS = 4
  const changes = dayChanges(WAITS.length * KINDS.length * REPEATS)
  test.use({ seedVault: vaultFiles(monthFiles(changes.flatMap((c) => [c.a, c.b]))) })

  test("c-hand: the mouse presses the arrow, then a row", async ({ obsidian }, info) => {
    test.setTimeout(20 * MINUTES)
    const { page, vaultDir } = obsidian
    const report = new Report("c-hand", info)
    await start(page)
    let i = 0
    for (let repeat = 0; repeat < REPEATS; repeat++) {
      for (const wait of WAITS) {
        for (const kind of KINDS) {
          const { a, b } = changes[i++]
          const label = `${kind} +${wait}ms #${repeat}`
          await round(page, report, label, async () => {
            const action = kind === "recipe left open" ? "recipe" : kind
            await showDay(page, a)
            if (kind === "recipe left open") await openRecipe(page)
            // Where the hand goes next is known before the arrow is pressed; the rows of a and b stand alike.
            const gear = await centre(rowOf(page, routine(1)).locator(".settings-task-button"))
            const arrow = await centre(nextArrow(page))
            const from = await mark(page)
            await press(page, arrow)
            await sleep(wait)
            if (kind === "duplicate" || kind === "delete") {
              await press(page, gear)
              await sleep(HAND)
              if (kind === "duplicate") {
                await pressOn(page, page.locator(".task-settings-tooltip .tooltip-item", { hasText: "Duplicate" }))
              } else {
                await pressOn(page, page.locator(".task-settings-tooltip .delete-item"))
                const confirm = page.locator(".modal-container .mod-warning")
                await confirm.waitFor({ timeout: 3_000 })
                await sleep(HAND)
                await pressOn(page, confirm)
              }
            } else if (kind === "recipe left open") {
              await pressOn(page, recipeBox(page, 2))
            } else {
              await byHand(page, action)
            }
            await settle(page)
            const events = await eventsFrom(page, from)
            const clicks = events.filter((e) => e.ev === "click" || e.ev === "pointerdown")
            const arrowAt = clicks.find((e) => e.ev === "click" && e.by?.includes("date-nav-arrow"))
            const next = arrowAt && clicks.find((e) => e.ev === "pointerdown" && e.t > arrowAt.t)
            const landedOn = await landed(page, vaultDir, action, [a, b])
            await finish(page, vaultDir, report, {
              label,
              day: b,
              from,
              other: [a],
              fields: {
                kind,
                wait,
                gap: next && arrowAt ? Math.round(next.t - arrowAt.t) : null,
                rowOf: next?.day === a ? "a" : next?.day === b ? "b" : null,
                landedOn: landedOn.map((d) => (d === a ? "a" : "b")),
              },
            })
          })
        }
      }
    }
    report.tally(["kind", "wait"])
    report.tally(["rowOf"])
    report.numbers(["wait"], ["gap"])
    await report.close(obsidian.errors)
  })
})

test.describe("c-own", () => {
  const ROUNDS = 48
  const changes = dayChanges(ROUNDS)
  const notes = Object.fromEntries(changes.map((c) => [once(c.a), onceNote(c.a)]))
  test.use({ seedVault: vaultFiles({ ...monthFiles(changes.flatMap((c) => [c.a, c.b])), ...notes }) })

  test("c-own: a change by hand, then the next day 0.2 to 1.5 s later", async ({ obsidian }, info) => {
    test.setTimeout(18 * MINUTES)
    const { page, vaultDir } = obsidian
    const report = new Report("c-own", info)
    const next = random(665)
    await start(page)
    const kinds = ["move", "move once", "duplicate", "recipe"] as const
    for (const [i, { a, b }] of changes.entries()) {
      const kind = kinds[i % kinds.length]
      const wait = Math.round(200 + next() * 1_300)
      const label = `#${i} ${kind}, ${wait}ms, next day`
      await round(page, report, label, async () => {
        await showDay(page, a)
        const arrow = await centre(nextArrow(page))
        const from = await mark(page)
        if (kind === "move once") await moveByHand(page, once(a))
        else await byHand(page, kind)
        await sleep(wait)
        await press(page, arrow)
        await finish(page, vaultDir, report, { label, day: b, from, other: [a], fields: { kind, wait } })
      })
    }
    report.tally(["kind"])
    await report.close(obsidian.errors)
  })
})

test.describe("c-flip", () => {
  const ROUNDS = 16
  const FLIPS = 5
  const runs = Array.from({ length: ROUNDS }, (_, i) => {
    const first = `${2018 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}-03`
    return Array.from({ length: FLIPS + 1 }, (_day, n) => addDays(first, n))
  })
  test.use({ seedVault: vaultFiles(monthFiles(runs.flat())) })

  test("c-flip: a change by hand, then five days on, a press every 0.25 to 0.45 s", async ({ obsidian }, info) => {
    test.setTimeout(12 * MINUTES)
    const { page, vaultDir } = obsidian
    const report = new Report("c-flip", info)
    const next = random(1331)
    await start(page)
    for (const [i, days] of runs.entries()) {
      const kind = ACTIONS[i % 2 === 0 ? 0 : 1]
      const label = `#${i} ${kind}, five days on`
      await round(page, report, label, async () => {
        await showDay(page, days[0])
        const arrow = await centre(nextArrow(page))
        const from = await mark(page)
        await byHand(page, kind)
        for (let n = 0; n < FLIPS; n++) {
          await sleep(250 + next() * 200)
          await press(page, arrow)
        }
        await finish(page, vaultDir, report, {
          label,
          day: days[FLIPS],
          from,
          other: days.slice(0, FLIPS),
          fields: { kind },
        })
      })
    }
    report.tally(["kind"])
    await report.close(obsidian.errors)
  })
})

test.describe("c-today", () => {
  const yesterday = addDays(TODAY, -1)
  const tomorrow = addDays(TODAY, 1)
  test.use({ seedVault: vaultFiles(monthFiles([yesterday, TODAY, tomorrow])) })

  /** Puts routine 2 back into the morning's first slot, as another device would, so opening today moves it. */
  function backToEarlySlot(vaultDir: string, id: string): void {
    const month = JSON.parse(changedElsewhere(vaultDir, TODAY, id)) as {
      days: Record<string, { slotOverrides: Record<string, string>; slotOverridesMeta?: Record<string, unknown> }>
    }
    const state = month.days[TODAY]
    state.slotOverrides["tc-task-e1-2"] = "0:00-8:00"
    state.slotOverridesMeta = {
      ...state.slotOverridesMeta,
      "tc-task-e1-2": { slotKey: "0:00-8:00", updatedAt: Date.now() },
    }
    fs.writeFileSync(path.join(vaultDir, statePath(TODAY.slice(0, 7))), JSON.stringify(month, null, 2))
  }

  test("c-today: today, on to tomorrow and back at once", async ({ obsidian }, info) => {
    test.setTimeout(12 * MINUTES)
    const { page, vaultDir } = obsidian
    const report = new Report("c-today", info)
    const next = random(2718)
    await start(page)
    for (let i = 0; i < 16; i++) {
      const stay = Math.round(300 + next() * 900)
      const label = `#${i} today for ${stay}ms, tomorrow, today`
      await round(page, report, label, async () => {
        await showDay(page, yesterday)
        backToEarlySlot(vaultDir, `reset-${i}`)
        await settle(page, 1_200)
        const startGone = gone(TODAY, fileDay(vaultDir, TODAY))
        const from = await mark(page)
        await pressOn(page, nextArrow(page))
        await sleep(stay)
        await pressOn(page, nextArrow(page))
        await sleep(400)
        await pressOn(page, prevArrow(page))
        await settle(page)
        const events = await eventsFrom(page, from)
        await finish(page, vaultDir, report, {
          label,
          day: TODAY,
          from,
          other: [yesterday],
          fields: { stay, startGone, ownWrites: events.filter((e) => e.ev === "write+").length },
        })
      })
    }
    report.tally([])
    if (BIG) report.line("E1_NOTE", "c-today: the months of today are large")
    await report.close(obsidian.errors)
  })
})
