import type { Page, TestInfo } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { createNotes } from "../../helpers/vault"

// LEV-727. The reminders come by the real clock, so these tests wait for a whole minute.

const REPORT = `${TASK_FOLDER}/Write report.md`
const PLANTS = `${TASK_FOLDER}/Water the plants.md`
const CHAPTER = `${TASK_FOLDER}/Read chapter.md`
const WALK = `${TASK_FOLDER}/Morning walk.md`
const DIARY = "Notes/Diary.md"
const START = 'scheduled_time: "23:30"'

type Win = Window & { systemReminders?: string[] }

/** Writes down the system notifications, which Playwright cannot see. */
async function recordSystemReminders(page: Page): Promise<void> {
  await page.evaluate(() => {
    const seen: string[] = []
    ;(window as Win).systemReminders = seen
    window.Notification = class {
      static permission = "granted"
      constructor(_title: string, options?: NotificationOptions) {
        seen.push(options?.body ?? "")
      }
      close(): void {}
    } as unknown as typeof Notification
  })
}

const systemReminders = (page: Page) => page.evaluate(() => [...((window as Win).systemReminders ?? [])].sort())

/** The first whole minute at least `lead` seconds from now, by the clock Obsidian has. */
async function minuteAhead(page: Page, lead: number): Promise<{ time: string; at: number }> {
  const at = Math.ceil((Date.now() + lead * 1000) / 60_000) * 60_000
  const { time, sameDay } = await page.evaluate((ms) => {
    const due = new Date(ms)
    const pad = (n: number) => String(n).padStart(2, "0")
    return {
      time: `${pad(due.getHours())}:${pad(due.getMinutes())}`,
      sameDay: new Date().toDateString() === new Date(ms + 180_000).toDateString(),
    }
  }, at)
  test.skip(!sameDay, "a reminder is not kept past midnight")
  return { at, time }
}

const dialogs = (page: Page) => page.locator(".taskchute-reminder-modal")

/** Presses Close on each reminder in turn and says what they were. */
async function closeReminders(page: Page): Promise<string[]> {
  const shown: string[] = []
  while ((await dialogs(page).count()) > 0 && shown.length < 6) {
    const dialog = dialogs(page).last()
    shown.push(`${await dialog.locator(".modal-message").innerText()}: ${await dialog.locator(".modal-description").innerText()}`)
    await dialog.getByRole("button", { name: "Close" }).click()
    await page.waitForTimeout(500)
  }
  return shown.sort()
}

async function attachPicture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const file = testInfo.outputPath(`${name}.png`)
  await page.screenshot({ path: file })
  await testInfo.attach(name, { path: file, contentType: "image/png" })
}

async function reopenList(page: Page): Promise<void> {
  await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
  await openTaskChute(page)
}

async function start(page: Page, task: string): Promise<void> {
  await taskRow(page, task).locator(".play-stop-button").click()
  await expect.poll(() => rowState(taskRow(page, task)), { timeout: 20_000 }).toBe("running")
}

async function notes(page: Page, tasks: Record<string, string[]>): Promise<Record<string, string>> {
  const today = await todayKey(page)
  return Object.fromEntries(Object.entries(tasks).map(([file, lines]) => {
    const day = file === WALK
      ? ["isRoutine: true", "routine_type: daily", "routine_interval: 1", "routine_enabled: true", `routine_start: "${today}"`]
      : [`target_date: "${today}"`]
    return [file, ["---", "tags:", "  - task", ...day, ...lines, "---", ""].join("\n")]
  }))
}

/** Saves a timer of the task started at noon yesterday, and says what day that was. */
async function leaveRunningYesterday(page: Page, task: string): Promise<string> {
  return page.evaluate(async (taskPath) => {
    const now = new Date()
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12)
    const pad = (n: number) => String(n).padStart(2, "0")
    const date = `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`
    const { adapter } = window.app.vault as unknown as {
      adapter: { exists(p: string): Promise<boolean>; mkdir(p: string): Promise<void>; write(p: string, data: string): Promise<void> }
    }
    if (!(await adapter.exists("TaskChute/Logs"))) await adapter.mkdir("TaskChute/Logs")
    await adapter.write("TaskChute/Logs/running-task.json", JSON.stringify([{
      date, taskTitle: "Morning walk", taskPath, startTime: start.toISOString(), slotKey: "none", instanceId: "yesterday-row", isRoutine: true,
    }]))
    return date
  }, task)
}

test.describe("Be reminded of a task at its time", () => {
  test.beforeEach(() => test.setTimeout(240_000))

  test("only the tasks still waiting get a reminder, each once and without empty brackets", async ({ obsidian }, testInfo) => {
    const { page } = obsidian
    await recordSystemReminders(page)
    const { time, at } = await minuteAhead(page, 45)
    const reminder = `reminder_time: "${time}"`
    await createNotes(page, await notes(page, {
      [REPORT]: [START, reminder],
      [PLANTS]: [reminder],
      [CHAPTER]: [START, reminder],
      [WALK]: [START, reminder],
    }))
    await openTaskChute(page)
    await start(page, CHAPTER)
    await taskRow(page, CHAPTER).locator(".play-stop-button").click()
    await expect.poll(() => rowState(taskRow(page, CHAPTER)), { timeout: 20_000 }).toBe("done")
    await reopenList(page)
    await expect.poll(() => rowState(taskRow(page, CHAPTER)), { timeout: 20_000 }).toBe("done")
    await taskRow(page, WALK).locator(".settings-task-button").click()
    await page.locator(".task-settings-tooltip .tooltip-item", { hasText: "Delete task" }).click()
    await page.locator(".modal-container .mod-warning").click()
    await expect(taskRow(page, WALK)).toHaveCount(0)
    expect(Date.now(), "the steps before the reminder took too long").toBeLessThan(at)

    await expect(dialogs(page)).toHaveCount(1, { timeout: at - Date.now() + 20_000 })
    expect(Date.now()).toBeGreaterThanOrEqual(at)
    await attachPicture(page, testInfo, "1-reminder")
    expect.soft(await closeReminders(page)).toEqual(["Water the plants: Starting soon", "Write report: Starting soon (23:30)"])

    // Within the minute a reminder forgotten by the list would come once more.
    await reopenList(page)
    await page.waitForTimeout(7_000)
    await expect.soft(dialogs(page)).toHaveCount(0)
    expect(await systemReminders(page)).toEqual(["Water the plants - starting soon", "Write report - starting soon (23:30)"])
  })

  test("a reminder that came due while typing shows once the typing ends, for the task not started", async ({ obsidian }, testInfo) => {
    const { page } = obsidian
    await recordSystemReminders(page)
    const { time, at } = await minuteAhead(page, 25)
    const lines = [START, `reminder_time: "${time}"`]
    await createNotes(page, {
      ...(await notes(page, { [REPORT]: lines, [CHAPTER]: lines })),
      [DIARY]: ["---", "kind: diary", "---", "", "Today", ""].join("\n"),
    })
    await openTaskChute(page)
    await start(page, CHAPTER)
    await page.evaluate(async (file) => {
      const { workspace, vault } = window.app as unknown as {
        workspace: { getLeaf(kind: string): { openFile(file: unknown, state: unknown): Promise<void> } }
        vault: { getAbstractFileByPath(path: string): unknown }
      }
      await workspace.getLeaf("tab").openFile(vault.getAbstractFileByPath(file), { active: true, state: { mode: "source" } })
    }, DIARY)
    const editor = page.locator(".workspace-leaf.mod-active .cm-content")
    await editor.click()
    expect(Date.now(), "the steps before the reminder took too long").toBeLessThan(at)
    let keys = 0
    while (Date.now() < at + 75_000) {
      await page.keyboard.type("a")
      keys += 1
      await page.waitForTimeout(3_000)
    }
    expect(await editor.innerText()).toContain("a".repeat(keys))
    await expect(dialogs(page)).toHaveCount(0)

    await expect(dialogs(page)).toHaveCount(1, { timeout: 20_000 })
    await attachPicture(page, testInfo, "after-typing")
    expect.soft(await closeReminders(page)).toEqual(["Write report: Starting soon (23:30)"])
    await page.waitForTimeout(7_000)
    await expect.soft(dialogs(page)).toHaveCount(0)
    expect(await systemReminders(page)).toEqual(["Write report - starting soon (23:30)"])
  })

  test("a routine left running yesterday and finished in yesterday's list still reminds today", async ({ obsidian }, testInfo) => {
    const { page } = obsidian
    await recordSystemReminders(page)
    const { time, at } = await minuteAhead(page, 45)
    const walk = (await notes(page, { [WALK]: [START, `reminder_time: "${time}"`] }))[WALK]
    const yesterday = await leaveRunningYesterday(page, WALK)
    await createNotes(page, { [WALK]: walk.replace(await todayKey(page), yesterday) })
    await openTaskChute(page)
    const row = taskRow(page, WALK)
    const arrows = page.locator(".taskchute-view-root .date-nav-arrow")
    await expect.poll(() => rowState(row), { timeout: 20_000 }).toBe("idle")
    await arrows.first().click()
    await expect.poll(() => rowState(row), { timeout: 20_000 }).toBe("running")
    await row.locator(".play-stop-button").click()
    await expect.poll(() => rowState(row), { timeout: 20_000 }).toBe("done")
    expect(Date.now(), "the steps before the reminder took too long").toBeLessThan(at)

    await expect(dialogs(page)).toHaveCount(1, { timeout: at - Date.now() + 20_000 })
    await attachPicture(page, testInfo, "after-yesterday")
    expect.soft(await closeReminders(page)).toEqual(["Morning walk: Starting soon (23:30)"])
    await arrows.last().click()
    await expect.poll(() => rowState(row), { timeout: 20_000 }).toBe("idle")
    await page.waitForTimeout(7_000)
    await expect.soft(dialogs(page)).toHaveCount(0)
    expect(await systemReminders(page)).toEqual(["Morning walk - starting soon (23:30)"])
  })

  test("a copy made in the open list reminds as well as the first row, each once", async ({ obsidian }, testInfo) => {
    const { page } = obsidian
    await recordSystemReminders(page)
    const { time, at } = await minuteAhead(page, 30)
    await createNotes(page, await notes(page, { [REPORT]: [START, `reminder_time: "${time}"`] }))
    await openTaskChute(page)
    await taskRow(page, REPORT).locator(".settings-task-button").click()
    await page.locator(".task-settings-tooltip .tooltip-item", { hasText: "Duplicate task" }).click()
    await expect(page.locator(`.taskchute-view-root .task-item[data-task-path="${REPORT}"]`)).toHaveCount(2)
    expect(Date.now(), "the steps before the reminder took too long").toBeLessThan(at)

    await expect(dialogs(page)).toHaveCount(1, { timeout: at - Date.now() + 20_000 })
    await attachPicture(page, testInfo, "copy")
    expect.soft(await closeReminders(page)).toEqual(Array(2).fill("Write report: Starting soon (23:30)"))
    await reopenList(page)
    await page.waitForTimeout(7_000)
    await expect.soft(dialogs(page)).toHaveCount(0)
    expect(await systemReminders(page)).toEqual(Array(2).fill("Write report - starting soon (23:30)"))
  })
})
