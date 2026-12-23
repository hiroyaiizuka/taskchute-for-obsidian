import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, aiRuns, enableAiTasks, writeFakeClaude } from "../../helpers/aiTask"
import {
  type E1Window,
  type Ev,
  type Month,
  Report,
  type Row,
  TODAY,
  changedElsewhere,
  eventsFrom,
  fileDay,
  followUp,
  gone,
  judge,
  mark,
  monthFiles,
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
import { createNotes } from "../../helpers/vault"

// LEV-665, a again. In e1-a.spec.ts one way to open a window took the rest of
// the ways down with it, and the month arrived while the list was still being
// read for the AI task's new note. Here every way has an Obsidian of its own,
// and the note is read in before the month arrives. Values, no judgement.

const MINUTES = 60_000

async function round(page: Page, report: Report, label: string, body: () => Promise<void>): Promise<void> {
  try {
    await body()
  } catch (error) {
    report.error(label, error)
  }
  await tidy(page).catch((error: unknown) => report.error(`${label} tidy`, error))
}

interface Leaf {
  isDeferred?: boolean
  view: { containerEl: HTMLElement }
}
interface Workspace {
  getLeavesOfType(type: string): Leaf[]
  requestSaveLayout: { (): void; run(): Promise<void> | void }
}

/** The TaskChute tabs there are: how many, how many in another window, and how many Obsidian has not loaded. */
const screens = (page: Page): Promise<{ screens: number; inOtherWindow: number; notLoaded: number }> =>
  page.evaluate(() => {
    const leaves = (window.app.workspace as unknown as Workspace).getLeavesOfType("taskchute-view")
    return {
      screens: leaves.length,
      inOtherWindow: leaves.filter((leaf) => leaf.view.containerEl.ownerDocument !== document).length,
      notLoaded: leaves.filter((leaf) => leaf.isDeferred).length,
    }
  })

const tabHeader = (page: Page) => page.locator('.workspace-tab-header[data-type="taskchute-view"]').first()

async function fromTabMenu(page: Page, entry: string): Promise<void> {
  await tabHeader(page).click({ button: "right", timeout: 5_000 })
  await page.locator(".menu .menu-item", { hasText: entry }).first().click({ timeout: 5_000 })
  await sleep(1_500)
}
async function fromPalette(page: Page, entry: string): Promise<void> {
  await tabHeader(page).click({ timeout: 5_000 })
  await page.keyboard.press("Control+P")
  await page.locator(".prompt .prompt-input").fill(entry, { timeout: 5_000 })
  await sleep(500)
  const offers = (await page.locator(".prompt .suggestion-item").allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim())
  const whole = offers.findIndex((text) => text.endsWith(entry))
  const index = whole >= 0 ? whole : offers.findIndex((text) => text.includes(entry))
  if (index < 0) throw new Error(`the palette does not offer "${entry}"`)
  await page.locator(".prompt .suggestion-item").nth(index).click({ timeout: 5_000 })
  await sleep(1_500)
}
const ribbon = async (page: Page): Promise<void> => {
  await page.locator('.side-dock-ribbon-action[aria-label*="TaskChute" i]').first().click({ timeout: 5_000 })
  await sleep(1_500)
}

/** Obsidian opened again on the layout it saved. */
async function openedAgain(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const save = (window.app.workspace as unknown as Workspace).requestSaveLayout
    save()
    await save.run()
  })
  await page.reload()
  await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 })
  await sleep(3_000)
}

/** Each way: what is done first, then what is measured. */
const WAYS: Array<{ way: string; first?: (page: Page) => Promise<void>; open: (page: Page) => Promise<void> }> = [
  { way: "palette Open current tab in new window", open: (page) => fromPalette(page, "Open current tab in new window") },
  { way: "palette Move current tab to new window", open: (page) => fromPalette(page, "Move current tab to new window") },
  { way: "ribbon, TaskChute on screen", open: ribbon },
  {
    way: "ribbon, from a new tab",
    first: async (page) => {
      await page.keyboard.press("Control+T")
      await sleep(500)
    },
    open: ribbon,
  },
  { way: "ribbon, TaskChute in another window", first: (page) => fromTabMenu(page, "Move to new window"), open: ribbon },
  { way: "palette Open TaskChute", open: (page) => fromPalette(page, "Open TaskChute") },
  { way: "two screens, then Obsidian opened again", first: (page) => fromTabMenu(page, "Split right"), open: openedAgain },
]

test.describe("a2-open", () => {
  test.use({ seedVault: vaultFiles(monthFiles([TODAY])) })

  for (const { way, first, open } of WAYS) {
    test(`a2-open: ${way}`, async ({ obsidian }, info) => {
      test.setTimeout(3 * MINUTES)
      const { page } = obsidian
      const report = new Report("a2-open", info)
      await start(page)
      await round(page, report, way, async () => {
        await first?.(page)
        const before = await screens(page)
        try {
          await open(page)
        } catch (error) {
          const offers = await page.locator(".prompt .suggestion-item").allInnerTexts()
          report.line("E1_NOTE", { way, offers: offers.slice(0, 8) })
          throw error
        }
        report.add({ way, before, after: await screens(page) })
      })
      await report.close(obsidian.errors)
    })
  }
})

/** Notes when the plugin makes a screen for a moment and when it closes it. */
async function watchBackground(page: Page): Promise<void> {
  await page.evaluate((id) => {
    interface Session {
      close(): void
    }
    const { __e1: e1 } = window as unknown as E1Window
    const plugin = window.app.plugins.plugins[id] as {
      taskChuteViews: { createBackgroundView(methods?: string[]): Promise<Session | null> }
    }
    const views = plugin.taskChuteViews
    const make = views.createBackgroundView.bind(views)
    views.createBackgroundView = async (methods) => {
      e1.log({ ev: "background+", by: (methods ?? []).join(",").slice(0, 80) })
      e1.open += 1
      let open = true
      const closed = () => {
        if (!open) return
        open = false
        e1.open -= 1
        e1.log({ ev: "background-" })
      }
      const session = await make(methods).catch((error: unknown) => {
        closed()
        throw error
      })
      if (!session) {
        closed()
        return session
      }
      e1.log({ ev: "background-ready" })
      const close = session.close.bind(session)
      session.close = () => {
        close()
        closed()
      }
      return session
    }
  }, PLUGIN_ID)
}

/** Life of each background screen in `events`, and whether a changed month reached a screen or was merged within one. */
function background(events: Ev[]): Row {
  const spans: Array<{ from: number; ready: number | null; to: number }> = []
  for (const event of events) {
    const last = spans[spans.length - 1]
    if (event.ev === "background+") spans.push({ from: event.t, ready: null, to: Infinity })
    else if (event.ev === "background-ready" && last) last.ready = event.t
    else if (event.ev === "background-" && last) last.to = event.t
  }
  const within = (name: string) =>
    events.filter((e) => e.ev === name && spans.some((span) => e.t >= span.from && e.t <= span.to)).length
  return {
    backgrounds: spans.length,
    lifeMs: spans[0] ? Math.round(spans[0].to - spans[0].from) : null,
    readyMs: spans[0]?.ready ? Math.round(spans[0].ready - spans[0].from) : null,
    outsideWithin: within("outside-change"),
    mergeWithin: within("merge+"),
  }
}

/** Puts back on file what an earlier round lost of today, so that every round starts whole. */
async function wholeToday(page: Page, vaultDir: string): Promise<string[]> {
  const lost = gone(TODAY, fileDay(vaultDir, TODAY))
  if (lost.length > 0) {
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
  return gone(TODAY, fileDay(vaultDir, TODAY))
}

async function finishToday(
  page: Page,
  vaultDir: string,
  report: Report,
  label: string,
  from: number,
  fields: Row,
): Promise<void> {
  await settle(page)
  const events = await eventsFrom(page, from)
  const verdict = await judge(page, vaultDir, TODAY)
  report.add({
    ...fields,
    label,
    ...verdict,
    ...background(events),
    emptyMade: events
      .filter((e) => e.ev === "EMPTY-MADE")
      .map((e) => `${e.v ?? ""} ${e.day ?? ""} loading=${String(e.on)} ${e.by ?? ""}`)
      .slice(0, 6),
    outside: events.filter((e) => e.ev === "outside-change").map((e) => `${e.v ?? ""} ${e.on ? "while loading" : "idle"}`),
    notices: events.filter((e) => e.ev === "NOTICE").map((e) => e.by),
  })
  report.trace(label, events, verdict.verdict !== "ok")
  if (verdict.verdict === "EMPTY") await followUp(page, vaultDir, TODAY, report, label)
}

test.describe("a2-ambient", () => {
  test.use({ seedVault: vaultFiles(monthFiles([TODAY])) })

  test("a2-ambient: an AI task starts by itself, its note read in before the month arrives", async ({ obsidian }, info) => {
    test.setTimeout(20 * MINUTES)
    const { page, vaultDir } = obsidian
    const report = new Report("a2-ambient", info)
    const next = random(27182)
    await enableAiTasks(page, writeFakeClaude(info.outputPath("bin"), "finishes-on-its-own"))
    await start(page)
    await watchBackground(page)
    for (let i = 0; i < 40; i++) {
      // From 0.7 s before to 0.5 s after the check that starts the task.
      const offset = Math.round(-700 + next() * 1_200)
      const label = `#${i} month ${offset}ms from the check`
      await round(page, report, label, async () => {
        const startGone = await wholeToday(page, vaultDir)
        const time = new Date().toTimeString().slice(0, 5)
        const before = await mark(page)
        await createNotes(page, {
          [`${TASK_FOLDER}/AI ${i}.md`]: [
            "---", "tags:", "  - task", `target_date: "${TODAY}"`, `scheduled_time: "${time}"`, "ai_task: true", "ai_task_host: claude", "---",
            "", "## Prompt", "", "Summarize the notes.", "",
          ].join("\n"),
        })
        // The new note's own read of the list has to be over: it is what met the month in e1-a.spec.ts.
        await page.waitForFunction(
          (n) => (window as unknown as E1Window).__e1.ev.slice(n).some((e) => e.ev === "reload-"),
          before,
          { timeout: 10_000 },
        )
        await settle(page)
        const text = changedElsewhere(vaultDir, TODAY, `ambient-${i}`)
        const from = await mark(page)
        const check = () => page.evaluate(() => void window.dispatchEvent(new Event("focus")))
        const month = () => fs.writeFileSync(path.join(vaultDir, statePath(TODAY.slice(0, 7))), text)
        if (offset < 0) {
          month()
          await sleep(-offset)
          await check()
        } else {
          await check()
          await sleep(offset)
          month()
        }
        await sleep(1_500)
        await finishToday(page, vaultDir, report, label, from, { offset, startGone })
        await expect
          .poll(async () => (await aiRuns(page)).filter((run) => run.status === "running").length, { timeout: 20_000 })
          .toBe(0)
        await settle(page)
      })
    }
    report.tally(["backgrounds"])
    report.numbers(["verdict"], ["lifeMs", "readyMs"])
    await report.close(obsidian.errors)
  })
})
