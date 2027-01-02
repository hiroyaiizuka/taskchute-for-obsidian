import path from "node:path"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, openTaskChute, todayKey } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"

// LEV-868: each note's new path was put into the month's file on its own, from
// a copy read before the others were written, so of a whole folder only one was.

test.use({ isolatedHome: true })

const ROUTINES = ["Water plants", "Morning review"]
const TASK = "Write report"
const TITLES = [...ROUTINES, TASK]
const FROM = `${TASK_FOLDER}/Home`
const TO = `${TASK_FOLDER}/Work`

const rows = (page: Page, title: string) =>
  page.locator(`.taskchute-view-root .task-item[data-task-path$="/${title}.md"]`)

async function menuItem(page: Page, row: Locator, label: string): Promise<void> {
  await row.locator(".settings-task-button").click()
  await page.locator(".task-settings-tooltip .tooltip-item", { hasText: label }).click()
}

/** The notes the file names as taken off the day, and as copied. */
async function savedPaths(vaultDir: string, dateKey: string): Promise<{ off: string[]; copied: string[] }> {
  type Day = { hiddenRoutines?: (string | { path?: string })[]; duplicatedInstances?: { originalPath?: string }[] }
  const { days } = await readJsonFile<{ days?: Record<string, Day> }>(
    path.join(vaultDir, "TaskChute", "Logs", `${dateKey.slice(0, 7)}-state.json`),
  )
  const day = days?.[dateKey]
  return {
    off: (day?.hiddenRoutines ?? []).map((entry) => (typeof entry === "string" ? entry : (entry.path ?? ""))).sort(),
    copied: (day?.duplicatedInstances ?? []).map((copy) => copy.originalPath ?? "").sort(),
  }
}

const inFolder = (folder: string) => ({
  off: ROUTINES.map((title) => `${folder}/${title}.md`).sort(),
  copied: [`${folder}/${TASK}.md`],
})

test.describe("Move a folder of tasks", () => {
  test("routines taken off today stay off and a copy stays after the folder with their notes is moved", async ({ obsidian }, testInfo) => {
    const { page, vaultDir } = obsidian
    const today = await todayKey(page)
    const note = (title: string, lines: string[]) =>
      ["---", "tags:", "  - task", `taskId: tc-${title.toLowerCase().replace(/ /g, "-")}`, ...lines, "---", ""].join("\n")
    const daily = ["isRoutine: true", "routine_type: daily", "routine_interval: 1", "routine_enabled: true", `routine_start: "${today}"`]
    await createNotes(page, {
      ...Object.fromEntries(ROUTINES.map((title) => [`${FROM}/${title}.md`, note(title, daily)])),
      [`${FROM}/${TASK}.md`]: note(TASK, [`target_date: "${today}"`]),
    })
    await openTaskChute(page)
    for (const title of TITLES) await expect(rows(page, title)).toHaveCount(1)

    for (const title of ROUTINES) {
      await menuItem(page, rows(page, title), "Delete task")
      await page.locator(".modal-container .mod-warning").click()
      await expect(rows(page, title)).toHaveCount(0)
    }
    await menuItem(page, rows(page, TASK), "Duplicate task")
    await expect(rows(page, TASK)).toHaveCount(2)
    await expect.poll(() => savedPaths(vaultDir, today)).toEqual(inFolder(FROM))

    await page.evaluate(
      async ([from, to]) => {
        const app = window.app as unknown as {
          vault: { getAbstractFileByPath(path: string): unknown }
          fileManager: { renameFile(file: unknown, path: string): Promise<void> }
        }
        await app.fileManager.renameFile(app.vault.getAbstractFileByPath(from), to)
      },
      [FROM, TO] as const,
    )
    await page.waitForFunction((paths) => {
      const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: unknown } | null } }
      return paths.every((file) => !!app.metadataCache.getCache(file)?.frontmatter)
    }, TITLES.map((title) => `${TO}/${title}.md`))
    // Long after every note's new path is saved and the list has read the day again.
    await page.waitForTimeout(3_500)
    // Soft, so a build without the fix also shows what the screen has.
    expect.soft(await savedPaths(vaultDir, today), "the notes named in the file").toEqual(inFolder(TO))

    await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
    await openTaskChute(page)
    await expect(rows(page, TASK).first()).toBeVisible()
    await testInfo.attach("opened-again", {
      body: await page.locator(".taskchute-view-root").screenshot(),
      contentType: "image/png",
    })
    for (const title of ROUTINES) await expect.soft(rows(page, title), title).toHaveCount(0)
    await expect.soft(rows(page, TASK), TASK).toHaveCount(2)
    await expect(page.locator(`.taskchute-view-root .task-item[data-task-path^="${FROM}/"]`), "rows of the old folder").toHaveCount(0)
  })
})
