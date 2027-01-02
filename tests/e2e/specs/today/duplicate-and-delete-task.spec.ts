import path from "node:path"
import { readFile } from "node:fs/promises"
import type { Locator, Page, TestInfo } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"
import { reloadWindow } from "../../helpers/reloadWindow"
import { createNotes } from "../../helpers/vault"

// LEV-665: deleting the original row used to drop the saved records of its
// copies, so they were gone the next time the list was read.

const TITLE = "Write report"
const TASK_PATH = `${TASK_FOLDER}/${TITLE}.md`
const OWN_PATH = `${TASK_FOLDER}/Keep own actions.md`
const REFUSAL_NOTICE = "Could not confirm that this note belongs to the task. The original record was kept."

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
  await testInfo.attach(name, {
    body: await page.locator(".taskchute-view-root").screenshot(),
    contentType: "image/png",
  })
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

    await reloadWindow(page)
    await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 })
    await page.waitForFunction((id) => !!window.app.plugins.plugins[id], PLUGIN_ID, { timeout: 60_000 })
    await openTaskChute(page)
    await expect.soft(rows(page)).toHaveCount(2)
    await attachList(page, testInfo, "3-obsidian-reloaded")
    expect(await rowIds(page)).toEqual(copies)
    expect((await savedDay(vaultDir, today)).copies).toEqual(copies)
  })
})

async function replaceNoteInVault(page: Page, file: string, content: string): Promise<void> {
  await page.evaluate(async ({ target, data }) => {
    const vault = window.app.vault as unknown as {
      getFileByPath(notePath: string): unknown
      delete(note: unknown): Promise<void>
      create(notePath: string, body: string): Promise<unknown>
    }
    const original = vault.getFileByPath(target)
    if (!original) throw new Error("Missing original note")
    await vault.delete(original)
    if (await vault.create(target, data) === original) throw new Error("File object was reused")
  }, { target: file, data: content })
}

for (const mode of ["default", "none"]) {
  test(`a delete dialog cannot remove a replacement note (trash option ${mode})`, async ({ obsidian }, testInfo) => {
    const { page, vaultDir } = obsidian
    const today = await todayKey(page)
    await createNotes(page, {
      [TASK_PATH]: `---\ntags: [task]\ntaskId: tc-original\ntarget_date: "${today}"\n---\nOriginal\n`,
    })
    await openTaskChute(page)
    const trash = await page.evaluate((permanent) => {
      const vault = window.app.vault as unknown as {
        setConfig(key: string, value: string): void
        getConfig(key: string): unknown
      }
      if (permanent) vault.setConfig("trashOption", "none")
      return vault.getConfig("trashOption")
    }, mode === "none")
    expect(trash === "none").toBe(mode === "none")
    await menuItem(page, rows(page), "Delete task")
    const confirm = page.locator(".modal-container .mod-warning")
    await expect(confirm).toBeVisible()
    const replacement = '---\ntags: [task]\ntaskId: tc-replacement\ntarget_date: "2099-01-01"\n---\nKeep this note\n'
    await replaceNoteInVault(page, TASK_PATH, replacement)
    await expect(rows(page)).toHaveCount(0)
    await confirm.click()
    await expect(page.locator(".notice").filter({ hasText: REFUSAL_NOTICE })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath("refused-delete.png") })
    expect(await readFile(path.join(vaultDir, TASK_PATH), "utf8")).toBe(replacement)
  })
}

test("an actions dialog refuses to overwrite a replacement note while saving on the original note", async ({ obsidian }, testInfo) => {
  const { page, vaultDir } = obsidian
  const today = await todayKey(page)
  await createNotes(page, {
    [TASK_PATH]: `---\ntags: [task]\ntaskId: tc-original\ntarget_date: "${today}"\n---\nOriginal\n`,
    [OWN_PATH]: `---\ntags: [task]\ntaskId: tc-own\ntarget_date: "${today}"\n---\nOwn note\n`,
  })
  await openTaskChute(page)
  await expect(rows(page)).toHaveCount(1)
  const ownRow = taskRow(page, OWN_PATH)
  await expect(ownRow).toBeVisible()

  await menuItem(page, rows(page), "Actions")
  const modal = page.locator(".modal.task-actions-modal")
  await expect(modal).toBeVisible()
  const urlInput = modal.locator(".task-actions-url").first()
  await urlInput.fill("https://example.com/refused")

  const replacement = '---\ntags: [task]\ntaskId: tc-replacement\ntarget_date: "2099-01-01"\n---\nKeep this note\n'
  await replaceNoteInVault(page, TASK_PATH, replacement)
  await expect(rows(page)).toHaveCount(0)

  await modal.getByRole("button", { name: "Save" }).click()
  await expect(page.locator(".notice").filter({ hasText: REFUSAL_NOTICE })).toBeVisible()
  await expect(modal).toBeVisible()
  await expect(urlInput).toHaveValue("https://example.com/refused")
  await expect(modal.locator('[role="alert"]')).toContainText("Could not verify the task note. No changes were saved.")
  await page.screenshot({ path: testInfo.outputPath("refused-actions-save.png") })
  expect(await readFile(path.join(vaultDir, TASK_PATH), "utf8")).toBe(replacement)

  await modal.getByRole("button", { name: "Cancel" }).click()
  await expect(modal).toHaveCount(0)

  await menuItem(page, ownRow, "Actions")
  await expect(modal).toBeVisible()
  await modal.locator(".task-actions-url").first().fill("https://example.com/saved")
  await modal.getByRole("button", { name: "Save" }).click()
  await expect(modal).toHaveCount(0)
  await expect(taskRow(page, OWN_PATH).locator(".task-actions-badge")).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath("saved-actions-original.png") })
  expect(await readFile(path.join(vaultDir, OWN_PATH), "utf8")).toContain("https://example.com/saved")
  expect(await readFile(path.join(vaultDir, TASK_PATH), "utf8")).toBe(replacement)
})
