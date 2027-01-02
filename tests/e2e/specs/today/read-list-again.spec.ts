import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"
import { NoonClock } from "../../helpers/noonClock"
import { readJsonFile } from "../../helpers/readJsonFile"
import { letIn, makeSlow } from "../../helpers/slowFiles"
import { createNotes } from "../../helpers/taskRows"
import { reindexVault } from "../../helpers/vault"

// LEV-863: "Read again" gave up the load that was to move the tasks of a past
// slot, and copies made while notes were read could be missing from the file.
// It is noon here, so the slot of the morning is over. All names are made up.

const MAIL = `${TASK_FOLDER}/Answer the morning mail.md`
const REPORT = `${TASK_FOLDER}/Draft the weekly report.md`
const SLOW = `${TASK_FOLDER}/Put the estimate together.md`
const TIMES = { [MAIL]: "08:30", [REPORT]: "09:00", [SLOW]: "09:30" }
const NOW = "12:00-16:00"

/** Each row that has been read, as its note and its slot. */
const rows = (page: Page) =>
  page.locator(".taskchute-view-root .task-item[data-task-path]").evaluateAll((items) =>
    items.map((item) => `${item.getAttribute("data-task-path")} ${item.getAttribute("data-slot")}`).sort(),
  )

async function savedCopies(vaultDir: string, dateKey: string): Promise<string[]> {
  const { days } = await readJsonFile<{ days?: Record<string, { duplicatedInstances?: { originalPath?: string }[] }> }>(
    path.join(vaultDir, "TaskChute", "Logs", `${dateKey.slice(0, 7)}-state.json`),
  )
  return (days?.[dateKey]?.duplicatedInstances ?? []).map(({ originalPath }) => originalPath ?? "").sort()
}

async function duplicate(page: Page, taskPath: string): Promise<void> {
  const all = page.locator(`.taskchute-view-root .task-item[data-task-path="${taskPath}"]`)
  await expect(all).toHaveCount(1)
  await taskRow(page, taskPath).locator(".settings-task-button").click()
  await page.locator(".task-settings-tooltip .tooltip-item", { hasText: "Duplicate task" }).click()
  await expect(all).toHaveCount(2)
}

test.describe("Read today's list again while a note is slow", () => {
  test.use({ isolatedHome: true })

  test("every task is there, in the slot it is now, with the copies made meanwhile", async ({ obsidian }, testInfo) => {
    test.setTimeout(120_000)
    const { page, vaultDir } = obsidian
    const bar = page.locator(".taskchute-view-root .tc-reading")
    await new NoonClock().set(page)
    await reindexVault(page)
    const today = await todayKey(page)
    await createNotes(page, Object.fromEntries(Object.entries(TIMES).map(([file, time], i) => [file, [
      "---", "tags:", "  - task", `taskId: tc-e2e-again-${i}`, `target_date: "${today}"`, `scheduled_time: "${time}"`, "---", "",
    ]])))
    await makeSlow(page, [SLOW])
    await openTaskChute(page)

    await expect(bar).toContainText("1 not read yet", { timeout: 20_000 })
    await duplicate(page, MAIL)
    await duplicate(page, REPORT)
    await page.screenshot({ path: testInfo.outputPath("1-copies-made.png"), animations: "disabled" })

    await bar.getByRole("button", { name: "Read again" }).click()
    await expect(bar).toHaveText("Reading 1 more")
    await letIn(page, SLOW)
    await expect(bar).toHaveCount(0)

    const expected = [MAIL, MAIL, REPORT, REPORT, SLOW].map((file) => `${file} ${NOW}`).sort()
    await expect.poll(() => rows(page)).toEqual(expected)
    await expect.poll(() => savedCopies(vaultDir, today)).toEqual([MAIL, REPORT].sort())
    await page.screenshot({ path: testInfo.outputPath("2-all-there.png"), animations: "disabled" })

    await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
    await openTaskChute(page)
    await expect.poll(() => rows(page)).toEqual(expected)
  })
})
