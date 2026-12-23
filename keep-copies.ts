import path from "node:path"
import type { Locator, Page, TestInfo } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, openTaskChute, todayKey } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"

// LEV-665: deleting the original row used to drop the saved records of its
// copies, so they were gone the next time the list was read.

const TITLE = "Write report"
const TASK_PATH = `${TASK_FOLDER}/${TITLE}.md`

const rows = (page: Page) => page.locator(`.taskchute-view-root .task-item[data-task-path="${TASK_PATH}"]`)
const rowOf = (page: Page, id: string) => page.locator(`.taskchute-view-root .task-item[data-instance-id="${id}"]`)

async function rowIds(page: Page): Promise<string[]> {
  const ids = await rows(page).evaluateAll((items) => items.map((item) => item.getAttribute("data-instance-id") ?? ""))
  return ids.sort()
}

async function menuItem(page: Page, row: Locator, label: string): Promise<void> {
  await row.locator(".settings-task-button").click()
  await page.locator(".task-settings-tooltip .tooltip-item", { hasText: label }).click()
}

async function savedDay(vaultDir: string, dateKey: string): Promise<{ copies: string[]; deleted: string[] }> {
  type Entry = { instanceId?: string; deletionType?: string }
  const { days } = await readJsonFile<{
    days?: Record<string, { duplicatedInstances?: Entry[]; deletedInstances?: Entry[] }>
  }>(path.join(vaultDir, "TaskChute", "Logs", `${dateKey.slice(0, 7)}-state.json`))
  const day = days?.[dateKey]
  return {
    copies: (day?.duplicatedInstances ?? []).map((entry) => entry.instanceId ?? "").sort(),
    deleted: (day?.deletedInstances ?? []).map((entry) => `${entry.deletionType} ${entry.instanceId}`),
  }
}

async function attachList(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.locator(".taskchute-view-root").screenshot({ path: testInfo.outputPath(`${name}.png`) })
}

test.describe("Duplicate a task and delete the original", () => {
  test("the copies stay after the original is deleted, TaskChute opens again and Obsidian reloads", async ({ obsidian }, testInfo) => {
    const { page, vaultDir } = obsidian
    const today = await todayKey(page)
    await createNotes(page, {
      [TASK_PATH]: ["---", "tags:", "  - task", `target_date: "${today}"`, "---", ""].join("\n"),
    })
    await openTaskChute(page)
    await expect(rows(page)).toHaveCount(1)
    const [original] = await rowIds(page)

    await menuItem(page, rowOf(page, original), "Duplicate task")
    await expect(rows(page)).toHaveCount(2)
    await menuItem(page, rowOf(page, original), "Duplicate task")
    await expect(rows(page)).toHaveCount(3)
    const copies = (await rowIds(page)).filter((id) => id !== original)
    expect(copies).toHaveLength(2)
    await expect.poll(async () => (await savedDay(vaultDir, today)).copies).toEqual(copies)

    await attachList(page, testInfo, "0-duplicated")
    await menuItem(page, rowOf(page, original), "Delete task")
    await page.locator(".modal-container .mod-warning").click()
    await expect(rowOf(page, original)).toHaveCount(0)
    await expect.poll(async () => (await savedDay(vaultDir, today)).deleted).toEqual([`temporary ${original}`])
    expect(await rowIds(page)).toEqual(copies)
    await attachList(page, testInfo, "1-original-deleted")

    await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
    await openTaskChute(page)
    // Soft, so a build without the fix also gets its picture and its file read.
    await expect.soft(rows(page)).toHaveCount(2)
    await attachList(page, testInfo, "2-opened-again")
    expect.soft(await rowIds(page)).toEqual(copies)
    expect.soft((await savedDay(vaultDir, today)).copies).toEqual(copies)

    await page.reload()
    await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 })
    await page.waitForFunction((id) => !!window.app.plugins.plugins[id], PLUGIN_ID, { timeout: 60_000 })
    await openTaskChute(page)
    await expect.soft(rows(page)).toHaveCount(2)
    await attachList(page, testInfo, "3-obsidian-reloaded")
    expect(await rowIds(page)).toEqual(copies)
    expect((await savedDay(vaultDir, today)).copies).toEqual(copies)
  })
})
