import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { openTaskChute, todayKey } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"
import { reindexVault } from "../../helpers/vault"

// LEV-730: after New Year, last year's heatmap was shown from what its heatmap
// file happened to hold. Days finished on another device, or since the log was
// last opened, were missing or had the wrong color.

const LOGS = "TaskChute/Logs"

const stats = (completedTasks: number, totalTasks: number) => ({
  totalTasks,
  completedTasks,
  procrastinatedTasks: totalTasks - completedTasks,
  completionRate: completedTasks / totalTasks,
})

const runs = (day: string, count: number) =>
  Array.from({ length: count }, (_, n) => ({
    taskTitle: `Sample task ${n + 1}`,
    taskPath: `TaskChute/Tasks/Sample task ${n + 1}.md`,
    instanceId: `sample-${day}-${n + 1}`,
    startTime: `0${n + 1}:00:00`,
    stopTime: `0${n + 1}:30:00`,
    durationSec: 1800,
  }))

test.describe("Look back on a past year", () => {
  test("last year has every day of its month's log in its color, and the log itself is left alone", async ({ obsidian }, testInfo) => {
    const { page, vaultDir } = obsidian
    await openTaskChute(page)
    const year = Number((await todayKey(page)).slice(0, 4)) - 1
    const [stale, missing, right] = [`${year}-06-01`, `${year}-06-02`, `${year}-06-03`]
    const month = `${LOGS}/${year}-06-tasks.json`
    const heatmap = `${LOGS}/heatmap/${year}/yearly-heatmap.json`
    const monthText = JSON.stringify({
      taskExecutions: { [stale]: runs(stale, 2), [missing]: runs(missing, 3), [right]: runs(right, 1) },
      dailySummary: { [stale]: stats(2, 4), [missing]: stats(3, 4), [right]: stats(1, 1) },
    })
    // What finishing tasks left there: the last run of a day not counted, the
    // rows not finished not counted, and nothing for a day worked elsewhere.
    const heatmapText = JSON.stringify({ year, days: { [stale]: stats(1, 1), [right]: stats(1, 1) }, metadata: { version: "1.0" } })
    await reindexVault(page)
    await page.evaluate(async (files) => {
      const vault = window.app.vault as unknown as {
        getAbstractFileByPath(path: string): unknown
        createFolder(path: string): Promise<unknown>
        create(path: string, data: string): Promise<unknown>
      }
      for (const [file, text] of files) {
        const folders = file.split("/").slice(0, -1)
        for (let depth = 1; depth <= folders.length; depth += 1) {
          const folder = folders.slice(0, depth).join("/")
          if (vault.getAbstractFileByPath(folder)) continue
          await vault.createFolder(folder).catch((error: unknown) => {
            if (!/already exists/i.test(String(error))) throw error
          })
        }
        await vault.create(file, text)
      }
    }, [[month, monthText], [heatmap, heatmapText]] as const)

    await page.locator(".taskchute-view-root .drawer-toggle").click()
    await page.locator('.navigation-nav-item[data-section="log"]').click()
    const log = page.locator(".taskchute-log-modal")
    // This year first: a year picked while it is still being read can be drawn over.
    await expect(log.locator(".heatmap-cell[data-selected='true']")).toHaveCount(1)
    await log.locator(".year-selector").selectOption(String(year))

    const cell = (day: string) => log.locator(`.heatmap-cell[data-date="${day}"]`)
    await expect(cell(right)).toHaveAttribute("data-level", "4")
    await expect(cell(stale)).toHaveAttribute("data-level", "2")
    await expect(cell(missing)).toHaveAttribute("data-level", "3")
    await page.screenshot({ path: testInfo.outputPath("past-year.png") })

    const saved = await readJsonFile<{ days: Record<string, unknown> }>(path.join(vaultDir, heatmap))
    expect(saved.days).toEqual({ [stale]: stats(2, 4), [missing]: stats(3, 4), [right]: stats(1, 1) })
    expect(fs.readFileSync(path.join(vaultDir, month), "utf8")).toBe(monthText)
  })
})
