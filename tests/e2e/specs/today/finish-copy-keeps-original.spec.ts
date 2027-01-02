import path from "node:path"
import type { Locator, Page, TestInfo } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, openTaskChute, rowState, todayKey } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"
import { reloadWindow } from "../../helpers/reloadWindow"
import { createNotes } from "../../helpers/vault"

// A finished copy used to take the original's row with it the next time the
// list was read.

const TITLE = "Write report"
const TASK_PATH = `${TASK_FOLDER}/${TITLE}.md`

const rows = (page: Page) => page.locator(`.taskchute-view-root .task-item[data-task-path="${TASK_PATH}"]`)
const rowOf = (page: Page, id: string) => page.locator(`.taskchute-view-root .task-item[data-instance-id="${id}"]`)

async function rowStates(page: Page): Promise<string[]> {
  const list = await rows(page).evaluateAll((items) =>
    items.map((item) => {
      const running = item.querySelector(".play-stop-button")?.classList.contains("stop")
      const state = item.classList.contains("completed") ? "done" : running ? "running" : "idle"
      return `${item.getAttribute("data-instance-id")} ${state}`
    }),
  )
  return list.sort()
}

async function duplicate(page: Page, row: Locator): Promise<void> {
  await row.locator(".settings-task-button").click()
  await page.locator(".task-settings-tooltip .tooltip-item", { hasText: "Duplicate task" }).click()
}

async function savedCopies(vaultDir: string, dateKey: string): Promise<string[]> {
  const { days } = await readJsonFile<{
    days?: Record<string, { duplicatedInstances?: { instanceId?: string }[] }>
  }>(path.join(vaultDir, "TaskChute", "Logs", `${dateKey.slice(0, 7)}-state.json`))
  return (days?.[dateKey]?.duplicatedInstances ?? []).map((entry) => entry.instanceId ?? "").sort()
}

async function attachList(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const file = testInfo.outputPath(`${name}.png`)
  await page.locator(".taskchute-view-root").screenshot({ path: file })
  await testInfo.attach(name, { path: file, contentType: "image/png" })
}

test.describe("Duplicate a task and finish one copy", () => {
  for (const originalState of ["idle", "running"] as const) {
    test(`the original (${originalState}) and the other copy stay after TaskChute opens again and Obsidian reloads`, async ({ obsidian }, testInfo) => {
      const { page, vaultDir } = obsidian
      const today = await todayKey(page)
      await createNotes(page, {
        [TASK_PATH]: ["---", "tags:", "  - task", `target_date: "${today}"`, "---", ""].join("\n"),
      })
      await openTaskChute(page)
      await expect(rows(page)).toHaveCount(1)
      const original = (await rows(page).getAttribute("data-instance-id")) ?? ""

      await duplicate(page, rowOf(page, original))
      await expect(rows(page)).toHaveCount(2)
      await duplicate(page, rowOf(page, original))
      await expect(rows(page)).toHaveCount(3)
      await expect.poll(() => savedCopies(vaultDir, today)).toHaveLength(2)
      const [finished, waiting] = await savedCopies(vaultDir, today)

      if (originalState === "running") {
        await rowOf(page, original).locator(".play-stop-button").click()
        await expect.poll(() => rowState(rowOf(page, original))).toBe("running")
      }
      await rowOf(page, finished).locator(".play-stop-button").click()
      await expect.poll(() => rowState(rowOf(page, finished))).toBe("running")
      await rowOf(page, finished).locator(".play-stop-button").click()
      await expect.poll(() => rowState(rowOf(page, finished))).toBe("done")

      const expected = [`${original} ${originalState}`, `${finished} done`, `${waiting} idle`].sort()
      await expect.poll(() => rowStates(page)).toEqual(expected)
      await attachList(page, testInfo, "1-copy-finished")

      await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
      await openTaskChute(page)
      // Soft, so a build without the fix also gets its pictures. Polled, since
      // the rows are drawn before their timers are restored.
      await expect.soft.poll(() => rowStates(page)).toEqual(expected)
      await attachList(page, testInfo, "2-opened-again")

      await reloadWindow(page)
      await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 })
      await page.waitForFunction((id) => !!window.app.plugins.plugins[id], PLUGIN_ID, { timeout: 60_000 })
      await openTaskChute(page)
      await expect.soft.poll(() => rowStates(page)).toEqual(expected)
      await attachList(page, testInfo, "3-obsidian-reloaded")
    })
  }
})
