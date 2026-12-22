import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, aiRuns, enableAiTasks, openTaskChute, writeFakeClaude, writeNodeCli } from "../../helpers/aiTask"
import {
  ACTIONS,
  type E1Window,
  type Ev,
  type Month,
  Report,
  type Row,
  TODAY,
  type Verdict,
  addDays,
  byHand,
  changedElsewhere,
  dayChanges,
  eventsFrom,
  fileDay,
  followUp,
  gone,
  judge,
  landed,
  mark,
  monthFiles,
  pressOn,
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

// LEV-665, a: two TaskChute screens, opened by the person or made for a moment
// by the plugin. Values, no judgement.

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
  detach(): void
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

async function closeAllButOne(page: Page, keep = 0): Promise<void> {
  await page.evaluate((index) => {
    const leaves = (window.app.workspace as unknown as Workspace).getLeavesOfType("taskchute-view")
    leaves.forEach((leaf, i) => {
      if (i !== index) leaf.detach()
    })
  }, keep)
}
async function backToOneScreen(page: Page): Promise<void> {
  await closeAllButOne(page, -1)
  await openTaskChute(page)
  await page.locator(".taskchute-view-root .task-item").first().waitFor()
  await sleep(500)
}

const tabHeader = (page: Page) => page.locator('.workspace-tab-header[data-type="taskchute-view"]').first()

/** Right-click on TaskChute's tab, then the entry. False when the menu has none. */
async function fromTabMenu(page: Page, entry: RegExp): Promise<boolean> {
  await tabHeader(page).click({ button: "right" })
  const item = page.locator(".menu .menu-item", { hasText: entry }).first()
  await page.locator(".menu .menu-item").first().waitFor({ timeout: 3_000 })
  if ((await item.count()) === 0) {
    await page.keyboard.press("Escape")
    return false
  }
  await item.click()
  return true
}

test.describe("a-open", () => {
  test.use({ seedVault: vaultFiles(monthFiles([TODAY])) })

  test("a-open: which ordinary ways open a second screen", async ({ obsidian }, info) => {
    test.setTimeout(8 * MINUTES)
    const { page } = obsidian
    const report = new Report("a-open", info)
    await start(page)

    await round(page, report, "menu entries", async () => {
      await tabHeader(page).click({ button: "right" })
      await page.locator(".menu .menu-item").first().waitFor({ timeout: 3_000 })
      report.line("E1_NOTE", { tabMenu: await page.locator(".menu .menu-item").allInnerTexts() })
      await page.keyboard.press("Escape")
    })

    const measure = async (way: string, open: () => Promise<boolean>) => {
      await round(page, report, way, async () => {
        const before = await screens(page)
        const offered = await open()
        await sleep(1_500)
        report.add({ way, offered, before: before.screens, ...(await screens(page)) })
      })
      await round(page, report, `${way}: back to one`, () => backToOneScreen(page))
    }
    const ribbon = async () => {
      await page.locator('.side-dock-ribbon-action[aria-label*="TaskChute" i]').first().click()
      return true
    }

    for (const entry of [/split right/i, /split down/i, /duplicate/i, /new window/i]) {
      await measure(`tab menu ${entry.source}`, () => fromTabMenu(page, entry))
    }
    for (const words of ["Split right", "Split down", "Duplicate tab", "new window"]) {
      await measure(`command palette "${words}"`, async () => {
        await tabHeader(page).click()
        await page.keyboard.press("Control+P")
        const input = page.locator(".prompt .prompt-input")
        await input.waitFor({ timeout: 3_000 })
        await input.fill(words)
        await sleep(300)
        const offers = await page.locator(".prompt .suggestion-item").allInnerTexts()
        report.line("E1_NOTE", { palette: words, offers: offers.slice(0, 6) })
        const index = offers.findIndex((text) => text.toLowerCase().includes(words.toLowerCase()))
        if (index < 0) {
          await page.keyboard.press("Escape")
          return false
        }
        await page.locator(".prompt .suggestion-item").nth(index).click()
        return true
      })
    }
    await measure("ribbon, TaskChute on screen", ribbon)
    await measure("ribbon, from a new tab", async () => {
      await page.keyboard.press("Control+T")
      await sleep(500)
      return ribbon()
    })
    await measure("ribbon, TaskChute in another window", async () => {
      if (!(await fromTabMenu(page, /new window/i))) return false
      await sleep(1_500)
      return ribbon()
    })
    await measure("TaskChute's own open command", async () => {
      await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-taskchute-view`)
      return true
    })
    await round(page, report, "opened again", async () => {
      if (!(await fromTabMenu(page, /split right/i))) return
      await sleep(1_500)
      const before = await screens(page)
      await page.evaluate(async () => {
        const save = (window.app.workspace as unknown as Workspace).requestSaveLayout
        save()
        await save.run()
      })
      await page.reload()
      await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 })
      await sleep(3_000)
      report.add({ way: "two screens, then Obsidian opened again", offered: true, before: before.screens, ...(await screens(page)) })
    })
    await report.close(obsidian.errors)
  })
})

/** Opens the second screen as a person does; by the workspace's own call only if that fails, which is printed. */
async function openSecond(page: Page, report: Report): Promise<void> {
  try {
    if (await fromTabMenu(page, /split right/i)) await sleep(1_000)
  } catch (error) {
    report.error("split right", error)
    await tidy(page)
  }
  if ((await screens(page)).screens < 2) {
    report.line("E1_NOTE", { secondScreen: "opened by script, the tab menu did not" })
    await page.evaluate(async () => {
      const workspace = window.app.workspace as unknown as {
        getLeaf(kind: string): { setViewState(state: { type: string; active: boolean }): Promise<void> }
      }
      await workspace.getLeaf("split").setViewState({ type: "taskchute-view", active: false })
    })
    await sleep(1_000)
  }
  await settle(page)
}

const WORST: Array<Verdict["verdict"]> = ["EMPTY", "LOSS", "FILE-LOSS", "unread", "ok"]

/** Ends a round with two screens, `days[n]` on screen n. After an empty one the whole screen is closed, and the rest goes on in the emptied one. */
async function finishTwo(
  page: Page,
  vaultDir: string,
  report: Report,
  label: string,
  days: [string, string],
  from: number,
  fields: Row,
): Promise<void> {
  await settle(page)
  const events = await eventsFrom(page, from)
  const verdicts = [await judge(page, vaultDir, days[0], 0), await judge(page, vaultDir, days[1], 1)]
  const verdict = WORST.find((kind) => verdicts.some((v) => v.verdict === kind)) ?? "ok"
  report.add({
    ...fields,
    label,
    days,
    verdict,
    first: verdicts[0],
    second: verdicts[1],
    emptyMade: events
      .filter((e) => e.ev === "EMPTY-MADE")
      .map((e) => `${e.v ?? ""} ${e.day ?? ""} loading=${String(e.on)} ${e.by ?? ""}`)
      .slice(0, 6),
    outside: events.filter((e) => e.ev === "outside-change").map((e) => `${e.v ?? ""} ${e.on ? "while loading" : "idle"}`),
    notices: events.filter((e) => e.ev === "NOTICE").map((e) => e.by),
  })
  report.trace(label, events, verdict !== "ok")
  const emptied = verdicts.findIndex((v) => v.verdict === "EMPTY")
  if (emptied < 0 || looked.count >= 6) return
  looked.count += 1
  await closeAllButOne(page, emptied)
  await sleep(300)
  await followUp(page, vaultDir, days[emptied], report, label)
  await openSecond(page, report)
}
const looked = { count: 0 }

test.describe("a-two", () => {
  const KINDS = ["month arrives", "month arrives, screens on two days", "change by hand", "change by hand, screens on two days"] as const
  const REPEATS = 14
  const changes = dayChanges(KINDS.length * REPEATS)
  test.use({ seedVault: vaultFiles(monthFiles(changes.flatMap((c) => [c.a, c.b]))) })

  test("a-two: two screens side by side, and the month changes", async ({ obsidian }, info) => {
    test.setTimeout(20 * MINUTES)
    const { page, vaultDir } = obsidian
    const report = new Report("a-two", info)
    looked.count = 0
    await start(page)
    await openSecond(page, report)
    let i = 0
    for (let repeat = 0; repeat < REPEATS; repeat++) {
      for (const kind of KINDS) {
        const { a, b } = changes[i++]
        const way = repeat % 2 === 0 ? "disk" : "app"
        const label = `${kind} #${repeat}`
        await round(page, report, label, async () => {
          const days: [string, string] = [b, kind.endsWith("two days") ? a : b]
          await showDay(page, days[0], 0)
          await showDay(page, days[1], 1)
          const action = ACTIONS[repeat % ACTIONS.length]
          const from = await mark(page)
          const fields: Row = { kind }
          if (kind.startsWith("month")) {
            const text = changedElsewhere(vaultDir, b, `two-${i}`)
            fields.way = way
            if (way === "disk") fs.writeFileSync(path.join(vaultDir, statePath(b.slice(0, 7))), text)
            else {
              await page.evaluate(
                async ([name, data]) => {
                  const { adapter } = window.app.vault as unknown as {
                    adapter: { write(p: string, d: string): Promise<void> }
                  }
                  await adapter.write(name, data)
                },
                [statePath(b.slice(0, 7)), text] as const,
              )
            }
          } else {
            fields.action = action
            await byHand(page, action)
          }
          await sleep(700)
          await settle(page)
          if (!kind.startsWith("month")) fields.changeKept = (await landed(page, vaultDir, action, [b])).length > 0
          await finishTwo(page, vaultDir, report, label, days, from, fields)
        })
      }
    }
    report.tally(["kind"])
    report.tally(["kind", "way"], (row) => row.way !== undefined)
    report.tally(["kind", "action"], (row) => row.action !== undefined)
    await report.close(obsidian.errors)
  })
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

test.describe("a-ambient", () => {
  test.use({ seedVault: vaultFiles(monthFiles([TODAY])) })

  test("a-ambient: an AI task starts by itself in a screen the plugin makes for it", async ({ obsidian }, info) => {
    test.setTimeout(20 * MINUTES)
    const { page, vaultDir } = obsidian
    const report = new Report("a-ambient", info)
    const next = random(31337)
    await enableAiTasks(page, writeFakeClaude(info.outputPath("bin"), "finishes-on-its-own"))
    await start(page)
    await watchBackground(page)
    for (let i = 0; i < 30; i++) {
      // Two of three rounds have the month arrive, 0.7 s before to 0.5 s after the check that starts the task.
      const arrives = i % 3 !== 0
      const offset = Math.round(-700 + next() * 1_200)
      const label = `#${i} ${arrives ? `month ${offset}ms from the check` : "no other device"}`
      await round(page, report, label, async () => {
        const startGone = await wholeToday(page, vaultDir)
        const time = new Date().toTimeString().slice(0, 5)
        const name = `${TASK_FOLDER}/AI ${i}.md`
        await createNotes(page, {
          [name]: [
            "---", "tags:", "  - task", `target_date: "${TODAY}"`, `scheduled_time: "${time}"`, "ai_task: true", "ai_task_host: claude", "---",
            "", "## Prompt", "", "Summarize the notes.", "",
          ].join("\n"),
        })
        await settle(page)
        const text = changedElsewhere(vaultDir, TODAY, `ambient-${i}`)
        const from = await mark(page)
        const check = () => page.evaluate(() => void window.dispatchEvent(new Event("focus")))
        const month = () => fs.writeFileSync(path.join(vaultDir, statePath(TODAY.slice(0, 7))), text)
        if (arrives && offset < 0) {
          month()
          await sleep(-offset)
          await check()
        } else {
          await check()
          if (arrives) {
            await sleep(offset)
            month()
          }
        }
        await sleep(1_500)
        await finishToday(page, vaultDir, report, label, from, { arrives, offset: arrives ? offset : null, startGone, step: "start" })
        await expect
          .poll(async () => (await aiRuns(page)).filter((run) => run.status === "running").length, { timeout: 20_000 })
          .toBe(0)
        await settle(page)
      })
    }
    report.tally(["arrives"])
    report.numbers(["step"], ["lifeMs", "readyMs"])
    await report.close(obsidian.errors)
  })
})

test.describe("a-goal", () => {
  const GOAL = "Goals/Launch the course.md"
  test.use({
    seedVault: vaultFiles({ ...monthFiles([TODAY, addDays(TODAY, 1)]), [GOAL]: "---\nstatus: in-progress\n---\n\n## Success line\n\n30 sign-ups\n" }),
  })

  test("a-goal: work on a goal with AI starts and ends", async ({ obsidian, home }, info) => {
    test.setTimeout(20 * MINUTES)
    const { page, vaultDir } = obsidian
    const report = new Report("a-goal", info)
    const next = random(1618)
    // A quiet login shell: the terminal goes on as one when the stand-in CLI has ended.
    for (const rc of [".bashrc", ".bash_profile"]) fs.writeFileSync(path.join(home!, rc), "PS1='e2e$ '\n")
    const stop = info.outputPath("stop")
    const cli = writeNodeCli(
      info.outputPath("fake"),
      "claude",
      [
        `const fs = require("node:fs")`,
        `console.log("fake claude ready")`,
        `const timer = setInterval(() => {`,
        `  if (!fs.existsSync(${JSON.stringify(stop)})) return`,
        `  fs.rmSync(${JSON.stringify(stop)}, { force: true })`,
        `  clearInterval(timer)`,
        `  process.exit(0)`,
        `}, 100)`,
      ].join("\n"),
    )
    await enableAiTasks(page, cli, "terminal")
    await page.evaluate((id) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.goalFeatureEnabled = true
      plugin.settings.goalsFolder = "Goals"
      plugin.settings.goalTreeFilter = { states: ["todo", "in-progress", "done"], due: [], kind: [] }
    }, PLUGIN_ID)
    await start(page)
    await watchBackground(page)

    const month = async (id: string, wait: number) => {
      const text = changedElsewhere(vaultDir, TODAY, id)
      await sleep(wait)
      fs.writeFileSync(path.join(vaultDir, statePath(TODAY.slice(0, 7))), text)
    }
    for (let i = 0; i < 12; i++) {
      const arrives = i % 3 !== 0
      const wait = Math.round(next() * 900)
      const label = `#${i} ${arrives ? `month ${wait}ms after` : "no other device"}`
      await round(page, report, label, async () => {
        await openTaskChute(page)
        const startGone = await wholeToday(page, vaultDir)
        const root = page.locator(".taskchute-view-root").first()
        await root.locator(".drawer-toggle").click()
        await root.locator('.navigation-nav-item[data-section="tree"]').click()
        const row = page.locator(`.goal-tree__item[data-goal-path="${GOAL}"] > .goal-tree__row`).first()
        await row.hover()
        await row.locator(".goal-tree__ai").click()
        const picker = page.locator(".ai-launch-picker")
        await picker.locator('[data-mode="brainstorm"]').click()
        await settle(page)
        const from = await mark(page)
        await pressOn(page, picker.locator('[data-ai-start="claude"]'))
        if (arrives) await month(`goal-start-${i}`, wait)
        await page.waitForFunction(
          (n) => (window as unknown as E1Window).__e1.ev.slice(n).some((e) => e.ev === "background-"),
          from,
          { timeout: 30_000 },
        )
        await sleep(1_500)
        await openTaskChute(page)
        await finishToday(page, vaultDir, report, `${label} start`, from, { step: "start", arrives, wait, startGone })

        // The end needs a screen of its own only when no TaskChute screen shows the running row.
        await openTaskChute(page)
        await showDay(page, addDays(TODAY, 1))
        const text = changedElsewhere(vaultDir, TODAY, `goal-end-${i}`)
        const endFrom = await mark(page)
        fs.writeFileSync(stop, "")
        await page.waitForFunction(
          (n) => (window as unknown as E1Window).__e1.ev.slice(n).some((e) => e.ev === "background+"),
          endFrom,
          { timeout: 40_000, polling: 10 },
        )
        if (arrives) fs.writeFileSync(path.join(vaultDir, statePath(TODAY.slice(0, 7))), text)
        await sleep(1_500)
        await settle(page)
        const ended = await eventsFrom(page, endFrom)
        await showDay(page, TODAY)
        await finishToday(page, vaultDir, report, `${label} end`, endFrom, { step: "end", arrives, ...background(ended) })
      })
    }
    report.tally(["step", "arrives"])
    report.numbers(["step"], ["lifeMs", "readyMs"])
    await report.close(obsidian.errors)
  })
})
