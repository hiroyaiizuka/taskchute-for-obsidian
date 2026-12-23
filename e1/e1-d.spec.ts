import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { test } from "../../fixtures"
import { TASK_FOLDER, openTaskChute } from "../../helpers/aiTask"
import {
  type Day,
  type E1Window,
  type Ev,
  type Month,
  Report,
  type Row,
  TODAY,
  type Verdict,
  addDays,
  centre,
  changedElsewhere,
  dayChanges,
  eventsFrom,
  fileDay,
  finish,
  followUp,
  gone,
  judge,
  mark,
  monthFiles,
  nextArrow,
  press,
  pressOn,
  prevArrow,
  random,
  readMonth,
  seededDay,
  settle,
  showDay,
  sleep,
  start,
  statePath,
  tidy,
  vaultFiles,
} from "../../helpers/e1"

// LEV-665, the same rounds on the product as it is ("before") and with the fix
// ("after"). A round counts only when the overlap was made, which is told from
// what the plugin did and not from how the round came out. Values, no judgement.

const MINUTES = 60_000
const SIDE = process.env.E1_SIDE ?? ""
/** The list of today needs a slot that is over and one still to come: 12:00 to 16:00 by the page's clock. */
const PAST_TIME = "09:00"
const SLOT_NOW = "12:00-16:00"

async function round(page: Page, report: Report, label: string, body: () => Promise<void>): Promise<void> {
  try {
    await body()
  } catch (error) {
    report.error(label, error)
  }
  await tidy(page).catch((error: unknown) => report.error(`${label} tidy`, error))
}

/** Stops the test when the product in Obsidian is not the one the job is named after, or the hour does not fit. */
async function checkSubject(page: Page, report: Report): Promise<void> {
  const seen = await page.evaluate(() => {
    const store = (window as unknown as E1Window).__e1View(0).dayStateManager
    return { fixed: "unread" in store, hour: new Date().getHours(), day: new Date().toDateString() }
  })
  report.line("E1_NOTE", { side: SIDE, ...seen })
  if (SIDE !== "before" && SIDE !== "after") throw new Error(`E1_SIDE is "${SIDE}"`)
  if (seen.fixed !== (SIDE === "after")) throw new Error(`the product is not the one for "${SIDE}"`)
  if (seen.hour < 12 || seen.hour >= 15) throw new Error(`the page's clock says ${seen.hour} o'clock`)
  if (seen.day !== new Date().toDateString()) throw new Error("Obsidian and the test are on different days")
}

/** Two more events: the list is read again for a changed note, and a month held up by a load is taken in after it. */
async function watchOverlap(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as E1Window
    const e1 = w.__e1
    interface Inside {
      dayStateManager: unknown
      pendingReloadAfterBarrier: boolean
      reloadTasksAndRestore: (options?: { runBoundaryCheck?: boolean; clearDayStateCache?: string }) => Promise<void>
      processBarrierPendingExternalChanges: () => Promise<void>
    }
    const proto = Object.getPrototypeOf(w.__e1View(0)) as Inside
    if (typeof proto.processBarrierPendingExternalChanges !== "function") throw new Error("no such method")
    const reload = proto.reloadTasksAndRestore
    proto.reloadTasksAndRestore = function (this: Inside, options) {
      // Only the watcher of task notes asks for both.
      if (options?.runBoundaryCheck === true && options.clearDayStateCache === "none") {
        e1.log({ ev: "note-reload", v: e1.name(this.dayStateManager) })
      }
      return reload.call(this, options)
    }
    const takeIn = proto.processBarrierPendingExternalChanges
    proto.processBarrierPendingExternalChanges = function (this: Inside) {
      if (this.pendingReloadAfterBarrier) e1.log({ ev: "deferred", v: e1.name(this.dayStateManager) })
      return takeIn.call(this)
    }
  })
}

interface Meeting {
  /** The month's wait ran out inside a load, and the day on screen was dropped after that load. */
  overlap: boolean
  /** The dropped day was asked for before it was read again. */
  asked: boolean
  /** The plugin saved the day after it was dropped. */
  autoSave: boolean
}
function meeting(events: Ev[], day: string): Meeting {
  for (const [i, event] of events.entries()) {
    if (event.ev !== "deferred") continue
    const next = events.findIndex((e, k) => k > i && e.ev === "load+")
    const stretch = events.slice(i, next < 0 ? undefined : next)
    const dropped = stretch.findIndex((e) => e.ev === "clear" && (e.day === "all" || e.day === day))
    if (dropped < 0) continue
    const rest = stretch.slice(dropped)
    return {
      overlap: true,
      asked: rest.some((e) => e.ev === "EMPTY-MADE" && e.day === day),
      autoSave: events.slice(i + dropped).some((e) => e.ev === "persist" && e.day === day),
    }
  }
  return { overlap: false, asked: false, autoSave: false }
}

/** The first load at or after `t`. */
function loadFrom(events: Ev[], t: number): { from: number; middle: number } | null {
  const begun = events.find((e) => e.ev === "load+" && e.t >= t)
  const ended = begun && events.find((e) => e.ev === "load-" && e.t >= begun.t)
  return begun && ended ? { from: begun.t, middle: (begun.t + ended.t) / 2 } : null
}
/** When the plugin's 500 ms wait for the month runs out. */
function waitEnds(events: Ev[]): number | null {
  const arrived = events.filter((e) => e.ev === "outside-change" && !e.on)
  return arrived.length > 0 ? arrived[0].t + 500 : null
}

/**
 * The delay of a round. Every other one is "spread": drawn from a range, the
 * same draws on both sides. The rest are "aimed": moved after each round by how
 * far the wait's end was from the middle of the load.
 */
class Delay {
  private aimed: number
  constructor(
    private readonly draw: () => number,
    private readonly range: [number, number],
    private readonly limits: [number, number],
  ) {
    this.aimed = (range[0] + range[1]) / 2
  }
  next(i: number): { mode: "spread" | "aimed"; ms: number } {
    const [low, high] = this.range
    if (i % 2 === 0) return { mode: "spread", ms: Math.round(low + this.draw() * (high - low)) }
    return { mode: "aimed", ms: Math.round(this.aimed) }
  }
  learn(used: number, lateBy: number | null): void {
    if (lateBy === null || Math.abs(lateBy) > 400) return
    const better = used - lateBy
    this.aimed = Math.min(this.limits[1], Math.max(this.limits[0], this.aimed + 0.6 * (better - this.aimed)))
  }
}

/** Puts back what an earlier round took from today, on file and on screen; throws when that fails. */
async function wholeToday(page: Page, vaultDir: string): Promise<void> {
  if (gone(TODAY, fileDay(vaultDir, TODAY)).length > 0) {
    const month: Month = readMonth(vaultDir, TODAY.slice(0, 7))
    const seed = seededDay(TODAY)
    const now = month.days[TODAY]
    const known = new Set((now?.duplicatedInstances ?? []).map((x) => x.instanceId))
    month.days[TODAY] = {
      ...now,
      hiddenRoutines: seed.hiddenRoutines.map((x) => ({ ...x, hiddenAt: Date.now() })),
      deletedInstances: seed.deletedInstances.map((x) => ({ ...x, timestamp: Date.now(), deletedAt: Date.now() })),
      duplicatedInstances: [...(now?.duplicatedInstances ?? []), ...seed.duplicatedInstances.filter((x) => !known.has(x.instanceId))],
      slotOverrides: { ...now?.slotOverrides, ...seed.slotOverrides },
      orders: { ...now?.orders, ...seed.orders },
      recipeProgress: { ...now?.recipeProgress, ...seed.recipeProgress },
      comments: seed.comments,
    }
    fs.writeFileSync(path.join(vaultDir, statePath(TODAY.slice(0, 7))), JSON.stringify(month, null, 2))
    await sleep(1_500)
  }
  await showDay(page, TODAY)
  const { verdict, shows } = await judge(page, vaultDir, TODAY)
  if (verdict !== "ok" || shows !== TODAY) throw new Error(`not whole at the start: ${verdict}, shows ${shows}`)
}

const noteText = (id: string, time: string) =>
  [
    "---", `target_date: "${TODAY}"`, `taskId: "${id}"`, "tags:", "  - task", `scheduled_time: "${time}"`, "---",
    "", "# From the other device", "",
  ].join("\n")

interface Arrival {
  note: string
  id: string
  comment: string
  from: number
  events: Ev[]
}
/** A new task note, and `gap` ms later (below 0: earlier) the month another device saved. Nobody touches Obsidian. */
async function arrive(
  page: Page,
  vaultDir: string,
  what: { name: string; time: string; gap: number; noteBy: "app" | "disk"; carried: boolean },
): Promise<Arrival> {
  const note = `${TASK_FOLDER}/${what.name}.md`
  const id = `tc-task-${what.name.toLowerCase().replace(/\W+/g, "-")}`
  const comment = `theirs-${what.name}`
  const month = JSON.parse(changedElsewhere(vaultDir, TODAY, comment)) as Month
  if (what.carried) {
    // The other device has carried the task into the slot of now, and saved that.
    const day = month.days[TODAY]
    day.slotOverrides[id] = SLOT_NOW
    day.slotOverridesMeta = { ...day.slotOverridesMeta, [id]: { slotKey: SLOT_NOW, updatedAt: Date.now() } }
  }
  const text = JSON.stringify(month, null, 2)
  const file = path.join(vaultDir, statePath(TODAY.slice(0, 7)))
  const body = noteText(id, what.time)
  const from = await mark(page)
  const makeNote = async () => {
    if (what.noteBy === "disk") {
      fs.writeFileSync(path.join(vaultDir, note), body)
      return
    }
    await page.evaluate(
      async ([name, data]) => {
        await (window.app.vault as unknown as { create(p: string, d: string): Promise<unknown> }).create(name, data)
      },
      [note, body] as const,
    )
  }
  if (what.gap < 0) {
    fs.writeFileSync(file, text)
    await sleep(-what.gap)
    await makeNote()
  } else {
    await makeNote()
    if (what.gap > 0) await sleep(what.gap)
    fs.writeFileSync(file, text)
  }
  await sleep(1_300)
  await settle(page)
  return { note, id, comment, from, events: await eventsFrom(page, from) }
}
/** How late the wait's end came, against the middle of the load for the new note. */
function lateForNote(events: Ev[]): number | null {
  const asked = events.find((e) => e.ev === "note-reload")
  const load = asked && loadFrom(events, asked.t)
  const end = waitEnds(events)
  return load && end !== null ? end - load.middle : null
}
async function takeAway(page: Page, vaultDir: string, note: string): Promise<void> {
  fs.rmSync(path.join(vaultDir, note), { force: true })
  await sleep(1_000)
  await settle(page)
}

const unreadable = (events: Ev[]) => events.some((e) => e.ev === "NOTICE" && /could not read/i.test(e.by ?? ""))

test.describe("d3-carry", () => {
  test.use({ seedVault: vaultFiles(monthFiles([TODAY])) })

  test("d3-carry: a task for a slot that is over arrives with the month, nobody touches anything", async ({ obsidian }, info) => {
    test.setTimeout(38 * MINUTES)
    const { page, vaultDir } = obsidian
    const report = new Report(`d3-carry-${SIDE}`, info)
    await start(page)
    await checkSubject(page, report)
    await watchOverlap(page)
    const delay = new Delay(random(30303), [0, 80], [-150, 300])
    const looked = { wiped: 0 }
    for (let i = 0; i < 80; i++) {
      const { mode, ms } = delay.next(i)
      const label = `#${i} ${mode}, month ${ms}ms after the note`
      await round(page, report, label, async () => {
        await wholeToday(page, vaultDir)
        const before = readMonth(vaultDir, TODAY.slice(0, 7))
        const came = await arrive(page, vaultDir, { name: `Carry ${i}`, time: PAST_TIME, gap: ms, noteBy: "disk", carried: true })
        const { events } = came
        const late = lateForNote(events)
        if (mode === "aimed") delay.learn(ms, late)
        const met = meeting(events, TODAY)
        const verdict = await judge(page, vaultDir, TODAY)
        const hands = events.filter((e) => e.ev === "pointerdown" || e.ev === "click" || e.ev === "change").length
        const outcome = outcomeOf(verdict)
        report.add({
          mode, gap: ms, label, ...met, saves: events.filter((e) => e.ev === "persist" && e.day === TODAY).length, hands, outcome, ...verdict,
          theirs: seenIn(vaultDir, came.comment, came.id),
          lateMs: late === null ? null : Math.round(late),
          unreadable: unreadable(events),
          notices: events.filter((e) => e.ev === "NOTICE").map((e) => e.by),
          emptyMade: events.filter((e) => e.ev === "EMPTY-MADE").map((e) => e.by?.slice(0, 80)).slice(0, 4),
        })
        report.trace(label, events, outcome !== "kept" || (SIDE === "after" && met.autoSave))
        if (outcome === "FILE-WIPED") await afterWipe(page, vaultDir, report, label, before, came.comment, ++looked.wiped)
        else if (verdict.verdict === "EMPTY") await followUp(page, vaultDir, TODAY, report, label)
      })
      await takeAway(page, vaultDir, `${TASK_FOLDER}/Carry ${i}.md`).catch((error: unknown) => report.error(`${label} away`, error))
    }
    const usable = (row: Row) => row.outcome !== undefined && row.unreadable === false
    report.tally(["overlap", "autoSave", "outcome"], usable)
    report.tally(["mode", "overlap", "outcome"], usable)
    report.tally(["unreadable"], (row) => row.outcome !== undefined)
    report.numbers(["mode", "overlap"], ["gap", "lateMs"])
    await report.close(obsidian.errors)
  })
})

/** FILE-WIPED: all 8 records are gone from the file too. EMPTY-ONLY: from the screen alone. */
function outcomeOf({ verdict, fileGone }: Verdict): string {
  if (fileGone.length === 8) return "FILE-WIPED"
  if (verdict === "EMPTY") return "EMPTY-ONLY"
  if (verdict === "ok") return "kept"
  return verdict
}

/** On file: the other device's comment, and the slot of the task it added. */
function seenIn(vaultDir: string, comment: string, id: string): { comment: boolean; slot: string | null } {
  const day: Day | undefined = fileDay(vaultDir, TODAY)
  return { comment: day?.comments?.some((x) => x.id === comment) ?? false, slot: day?.slotOverrides[id] ?? null }
}

interface BackupLook {
  set: string
  /** null: the set has no copy of the day records. */
  gone: string[] | null
  theirs: boolean
}
/** The sets of backups of every month, newest first, as the restore window lists them. */
function backups(vaultDir: string, comment: string): BackupLook[] {
  const root = path.join(vaultDir, "TaskChute", "Logs", "backups")
  if (!fs.existsSync(root)) return []
  const sets = new Set<string>()
  for (const month of fs.readdirSync(root)) {
    for (const name of fs.readdirSync(path.join(root, month))) sets.add(`${month}/${name.replace(/(\.state)?\.json$/, "")}`)
  }
  return Array.from(sets)
    .sort((a, b) => b.split("/")[1].localeCompare(a.split("/")[1]))
    .map((set) => {
      const file = path.join(root, `${set}.state.json`)
      if (!set.startsWith(TODAY.slice(0, 7)) || !fs.existsSync(file)) return { set, gone: null, theirs: false }
      const day = (JSON.parse(fs.readFileSync(file, "utf8")) as Month).days[TODAY]
      return { set, gone: gone(TODAY, day), theirs: day?.comments?.some((x) => x.id === comment) ?? false }
    })
}

/** After the file lost the day: other days, the backups, a reread (the first 3 times), and a restore (the first 4). */
async function afterWipe(
  page: Page,
  vaultDir: string,
  report: Report,
  label: string,
  before: Month,
  comment: string,
  nth: number,
): Promise<void> {
  const now = readMonth(vaultDir, TODAY.slice(0, 7))
  const held = backups(vaultDir, comment)
  report.add({
    after: "wiped",
    label,
    commentsBefore: before.days[TODAY]?.comments?.length ?? 0,
    commentsNow: now.days[TODAY]?.comments?.length ?? 0,
    otherDays: Object.keys(before.days).length - 1,
    otherDaysHurt: Object.keys(before.days).filter(
      (key) => key !== TODAY && gone(key, before.days[key]).length < gone(key, now.days[key]).length,
    ),
    backups: held.slice(0, 8),
  })
  if (nth <= 3) {
    await pressOn(page, nextArrow(page))
    await settle(page)
    await pressOn(page, prevArrow(page))
    await settle(page)
    report.add({ after: "reread", label, ...(await judge(page, vaultDir, TODAY)) })
  }
  if (nth > 4) return
  const index = held.findIndex((backup) => backup.gone?.length === 0)
  if (index < 0) {
    report.add({ after: "restore", label, verdict: "no backup holds the day", sets: held.length })
    return
  }
  await page.locator(".taskchute-view-root .drawer-toggle").click({ timeout: 5_000 })
  await page.locator('.navigation-nav-item[data-section="log"]').click({ timeout: 5_000 })
  await page.locator(".taskchute-log-modal .restore-button").click({ timeout: 5_000 })
  await page.locator(".backup-entry").nth(index).click({ timeout: 5_000 })
  await page.locator(".backup-restore-button").click({ timeout: 5_000 })
  await page.locator(".backup-confirm-button").click({ timeout: 5_000 })
  await page.locator(".notice", { hasText: "restored" }).waitFor({ timeout: 10_000 })
  await tidy(page)
  await openTaskChute(page)
  await showDay(page, TODAY)
  report.add({
    after: "restore",
    label,
    index,
    sets: held.length,
    ...(await judge(page, vaultDir, TODAY)),
    theirsBack: fileDay(vaultDir, TODAY)?.comments?.some((x) => x.id === comment) ?? false,
  })
}

test.describe("d1-note", () => {
  test.use({ seedVault: vaultFiles(monthFiles([TODAY])) })

  test("d1-note: a new task note, and the month 0 to 40 ms later, nobody touches anything", async ({ obsidian }, info) => {
    test.setTimeout(38 * MINUTES)
    const { page, vaultDir } = obsidian
    const report = new Report(`d1-note-${SIDE}`, info)
    await start(page)
    await checkSubject(page, report)
    await watchOverlap(page)
    const delay = new Delay(random(10101), [0, 40], [-150, 300])
    for (let i = 0; i < 60; i++) {
      const { mode, ms } = delay.next(i)
      const label = `#${i} ${mode}, month ${ms}ms after the note`
      await round(page, report, label, async () => {
        await wholeToday(page, vaultDir)
        const time = new Date().toTimeString().slice(0, 5)
        const came = await arrive(page, vaultDir, { name: `Note ${i}`, time, gap: ms, noteBy: "app", carried: false })
        const late = lateForNote(came.events)
        if (mode === "aimed") delay.learn(ms, late)
        await finish(page, vaultDir, report, {
          label,
          day: TODAY,
          from: came.from,
          fields: {
            mode, gap: ms, ...meeting(came.events, TODAY), unreadable: unreadable(came.events),
            lateMs: late === null ? null : Math.round(late),
          },
        })
      })
      await takeAway(page, vaultDir, `${TASK_FOLDER}/Note ${i}.md`).catch((error: unknown) => report.error(`${label} away`, error))
    }
    closing(report)
    await report.close(obsidian.errors)
  })
})

test.describe("d2-open", () => {
  const changes = dayChanges(120)
  test.use({ seedVault: vaultFiles(monthFiles(changes.flatMap((c) => [c.a, c.b]))) })

  test("d2-open: the month arrives, and about half a second later the mouse opens the next day", async ({ obsidian }, info) => {
    test.setTimeout(38 * MINUTES)
    const { page, vaultDir } = obsidian
    const report = new Report(`d2-open-${SIDE}`, info)
    await start(page)
    await checkSubject(page, report)
    await watchOverlap(page)
    // From the write of the month to the start of the press; the button comes up some 70 ms after it.
    const delay = new Delay(random(20202), [360, 450], [200, 600])
    for (const [i, { a, b }] of changes.entries()) {
      const { mode, ms } = delay.next(i)
      const way = Math.floor(i / 2) % 2 === 0 ? "disk" : "app"
      const label = `#${i} ${mode}, pressed ${ms}ms after, ${way}`
      await round(page, report, label, async () => {
        await showDay(page, a)
        const arrow = await centre(nextArrow(page))
        const text = changedElsewhere(vaultDir, b, `open-${i}`)
        const file = statePath(b.slice(0, 7))
        const from = await mark(page)
        if (way === "disk") fs.writeFileSync(path.join(vaultDir, file), text)
        else {
          await page.evaluate(
            async ([name, data]) => {
              const { adapter } = window.app.vault as unknown as { adapter: { write(p: string, d: string): Promise<void> } }
              await adapter.write(name, data)
            },
            [file, text] as const,
          )
        }
        await sleep(ms)
        await press(page, arrow)
        await sleep(800)
        await settle(page)
        const events = await eventsFrom(page, from)
        const click = events.find((e) => e.ev === "click")
        const load = click ? loadFrom(events, click.t) : null
        const end = waitEnds(events)
        // Pressed later, the load comes later: the other way round than for a note.
        const late = load && end !== null ? load.middle - end : null
        if (mode === "aimed") delay.learn(ms, late)
        await finish(page, vaultDir, report, {
          label,
          day: b,
          from,
          other: [a, addDays(b, 1)].filter((day) => fileDay(vaultDir, day) !== undefined),
          fields: {
            mode, way, wait: ms, ...meeting(events, b), unreadable: unreadable(events),
            clickAfter: click && end !== null ? Math.round(click.t - end + 500) : null,
            lateMs: late === null ? null : Math.round(late),
          },
        })
      })
    }
    closing(report)
    await report.close(obsidian.errors)
  })
})

function closing(report: Report): void {
  const usable = (row: Row) => row.after === undefined && row.unreadable === false
  report.tally(["overlap", "asked"], usable)
  report.tally(["mode", "overlap"], usable)
  report.tally(["unreadable"])
  report.numbers(["mode", "overlap"], ["gap", "wait", "clickAfter", "lateMs"])
}
