import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, aiRunLogStatuses, aiRuns, enableAiTasks, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { readJsonFile } from "../../helpers/readJsonFile"

// The same note can be timed on two days, and its AI belongs to one of them.
const NOTE = `${TASK_FOLDER}/Write plan.md`
const YESTERDAY_ROW = "yesterday-row"

const runningTaskFile = (vaultDir: string) => path.join(vaultDir, "TaskChute", "Logs", "running-task.json")

async function timerIds(vaultDir: string): Promise<string[]> {
  const parsed = await readJsonFile(runningTaskFile(vaultDir))
  return (parsed as Array<{ instanceId: string }>).map((timer) => timer.instanceId)
}

async function createNote(page: Page): Promise<void> {
  const note = [
    "---", "tags:", "  - task", `target_date: "${await todayKey(page)}"`,
    "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Write it.", "",
  ].join("\n")
  await page.evaluate(
    async ([folder, file, data]) => {
      const vault = window.app.vault as unknown as {
        getAbstractFileByPath(path: string): unknown
        createFolder(path: string): Promise<unknown>
        create(path: string, data: string): Promise<unknown>
      }
      if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
      await vault.create(file, data)
    },
    [TASK_FOLDER, NOTE, note] as const,
  )
  await page.waitForFunction((file) => {
    const app = window.app as unknown as {
      metadataCache: { getCache(path: string): { frontmatter?: unknown } | null }
    }
    return !!app.metadataCache.getCache(file)?.frontmatter
  }, NOTE)
}

/** A timer of the note left from yesterday, added beside the ones already saved. */
async function addYesterdayTimer(page: Page, vaultDir: string): Promise<void> {
  // A moment after ▶ the plugin saves the note's new ID with the timer, and would write over this one.
  await expect
    .poll(async () => (await readJsonFile<Array<{ noteId?: string }>>(runningTaskFile(vaultDir))).map((timer) => typeof timer.noteId))
    .toEqual(["string"])
  const start = new Date(Date.now() - 24 * 60 * 60 * 1000)
  const date = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}-${String(start.getDate()).padStart(2, "0")}`
  const timers = await readJsonFile<unknown[]>(runningTaskFile(vaultDir))
  const timer = { date, taskTitle: "Write plan", taskPath: NOTE, startTime: start.toISOString(), slotKey: "none", instanceId: YESTERDAY_ROW }
  const data = JSON.stringify([...timers, timer])
  await page.evaluate((text) => {
    const { vault } = window.app as unknown as { vault: { adapter: { write(path: string, data: string): Promise<void> } } }
    return vault.adapter.write("TaskChute/Logs/running-task.json", text)
  }, data)
}

test.describe("Stop one of two rows of a note", () => {
  test("stopping yesterday's row leaves today's AI running, and today's row stops it", async ({ obsidian, home }) => {
    const { page, vaultDir } = obsidian
    await enableAiTasks(page, writeFakeAgent(home!).cli)
    await createNote(page)
    await openTaskChute(page)
    const row = taskRow(page, NOTE)
    const arrows = page.locator(".taskchute-view-root .date-nav-arrow")

    await row.locator(".play-stop-button").click()
    await expect.poll(() => aiRuns(page)).toEqual([{ taskPath: NOTE, status: "running" }])
    await addYesterdayTimer(page, vaultDir)

    await arrows.first().click()
    const yesterday = page.locator(`.taskchute-view-root .task-item[data-instance-id="${YESTERDAY_ROW}"]`)
    await expect.poll(() => rowState(yesterday)).toBe("running")
    await yesterday.locator(".play-stop-button").click()
    await expect.poll(() => rowState(yesterday)).toBe("done")
    await expect.poll(() => timerIds(vaultDir)).toHaveLength(1)
    expect(await timerIds(vaultDir)).not.toContain(YESTERDAY_ROW)
    expect(await aiRuns(page)).toEqual([{ taskPath: NOTE, status: "running" }])

    await arrows.last().click()
    await expect.poll(() => rowState(row)).toBe("running")
    await row.locator(".play-stop-button").click()
    await expect.poll(() => rowState(row)).toBe("done")
    await expect.poll(() => aiRunLogStatuses(vaultDir)).toEqual({ [NOTE]: "stopped" })
  })
})
