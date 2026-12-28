import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, openTaskChute, todayKey } from "../../helpers/aiTask"
import { createNotes } from "../../helpers/vault"

// One device is updated and another is not: the older one must not write over
// a month whose form it doesn't know.

const TITLE = "Write report"
const TASK_PATH = `${TASK_FOLDER}/${TITLE}.md`
const COPY = `${TASK_PATH}_copy_from_another_device`

const rows = (page: Page) => page.locator(`.taskchute-view-root .task-item[data-task-path="${TASK_PATH}"]`)

async function duplicateFirst(page: Page): Promise<void> {
  await rows(page).first().locator(".settings-task-button").click()
  await page.locator(".task-settings-tooltip .tooltip-item", { hasText: "Duplicate task" }).click()
}

for (const { version, kept } of [
  { version: "2.0", kept: true },
  { version: "1.0", kept: false },
]) {
  test(`a month of version ${version} is shown and ${kept ? "never written over" : "saved as before"}`, async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    const today = await todayKey(page)
    const file = path.join(vaultDir, "TaskChute", "Logs", `${today.slice(0, 7)}-state.json`)
    const content = JSON.stringify({
      days: {
        [today]: {
          hiddenRoutines: [],
          deletedInstances: [],
          duplicatedInstances: [{ instanceId: COPY, originalPath: TASK_PATH, timestamp: 1, createdMillis: 1 }],
          slotOverrides: {},
          orders: {},
        },
      },
      metadata: { version, lastUpdated: `${today}T00:00:00.000Z` },
    })
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
    await page.waitForFunction(
      (p) => !!(window.app.vault as unknown as { getAbstractFileByPath(path: string): unknown }).getAbstractFileByPath(p),
      `TaskChute/Logs/${today.slice(0, 7)}-state.json`,
    )
    await createNotes(page, {
      [TASK_PATH]: ["---", "tags:", "  - task", `target_date: "${today}"`, "---", ""].join("\n"),
    })
    await openTaskChute(page)
    await expect(rows(page)).toHaveCount(2)

    await duplicateFirst(page)

    const notice = page.locator(".notice", { hasText: "written by a newer version" })
    if (kept) {
      await expect(notice).toBeVisible()
      await expect(rows(page)).toHaveCount(2)
      expect(fs.readFileSync(file, "utf8")).toBe(content)
      // The refused copy is logged; nothing else may be.
      await expect.poll(() => obsidian.errors.length).toBe(1)
      expect(obsidian.errors.splice(0)[0]).toContain("DayStateNewerVersionError")
      return
    }
    await expect(rows(page)).toHaveCount(3)
    await expect.poll(() => fs.readFileSync(file, "utf8")).not.toBe(content)
    await expect(notice).toHaveCount(0)
  })
}
