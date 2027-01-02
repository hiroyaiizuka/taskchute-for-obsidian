import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"

// LEV-787: a sync brings another device's change of a finished task while the
// list stays open. The list opened again in between is in
// keep-what-changed-elsewhere.spec.ts.

const TASK = `${TASK_FOLDER}/Write report.md`

type Entry = Record<string, unknown>
interface MonthLog {
  taskExecutions: Record<string, Entry[]>
  meta: { revision: number }
}

/** Finishes a task and returns what its comment and its record can be driven with. */
async function finishTask(page: Page, vaultDir: string) {
  const today = await todayKey(page)
  const month = today.slice(0, 7)
  const log = `TaskChute/Logs/${month}-tasks.json`
  const file = path.join(vaultDir, log)
  await createNotes(page, { [TASK]: `---\ntags:\n  - task\ntarget_date: "${today}"\n---\n` })
  await openTaskChute(page)
  const row = taskRow(page, TASK)
  await row.locator(".play-stop-button").click()
  await expect.poll(() => rowState(row)).toBe("running")
  await row.locator(".play-stop-button").click()
  await expect.poll(() => rowState(row)).toBe("done")
  const record = async (): Promise<Entry | undefined> =>
    fs.existsSync(file) ? (await readJsonFile<MonthLog>(file)).taskExecutions[today]?.[0] : undefined
  await expect.poll(async () => (await record())?.stopTime).toBeTruthy()

  /** As a sync brings it: the other device's own record, and the month's log with it folded in. */
  const changeElsewhere = async (change: Entry): Promise<void> => {
    const all = await readJsonFile<MonthLog>(file)
    const stamp = { recordedAt: new Date().toISOString(), deviceId: "other-device", entryId: "other-device:1" }
    const payload = { ...all.taskExecutions[today][0], ...change, ...stamp }
    all.taskExecutions[today][0] = payload
    all.meta.revision += 1
    const inbox = path.join(vaultDir, "TaskChute/Logs/inbox/other-device")
    fs.mkdirSync(inbox, { recursive: true })
    fs.writeFileSync(
      path.join(inbox, `${month}.jsonl`),
      `${JSON.stringify({ schemaVersion: 1, op: "upsert", monthKey: month, dateKey: today, ...stamp, payload })}\n`,
    )
    fs.writeFileSync(file, JSON.stringify(all, null, 2))
    await expect.poll(() => page.evaluate(async (target) => {
      const vault = window.app.vault as unknown as {
        getAbstractFileByPath(path: string): unknown
        read(file: unknown): Promise<string>
      }
      return vault.read(vault.getAbstractFileByPath(target))
    }, log)).toContain("other-device:1")
  }

  const dialog = page.locator(".taskchute-comment-modal")
  const comment = dialog.locator(".taskchute-comment-setting textarea")
  const save = async (text: string): Promise<void> => {
    await comment.fill(text)
    await dialog.getByRole("button", { name: "Save", exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect.poll(async () => (await record())?.executionComment).toBe(text)
  }
  return { row, comment, record, changeElsewhere, save }
}

test.describe("Comment on a finished task that changed on another device", () => {
  test("a comment rewritten elsewhere is the one shown when the comment is opened again", async ({ obsidian }, testInfo) => {
    const { page, vaultDir } = obsidian
    const task = await finishTask(page, vaultDir)
    await task.row.locator(".comment-button").click()
    await task.save("Went well")

    await task.changeElsewhere({ executionComment: "Took too long" })
    await task.row.locator(".comment-button").click()
    await expect(task.comment).toHaveValue("Took too long")
    await page.screenshot({ path: testInfo.outputPath("changed-elsewhere.png") })
    await task.save("Took too long, so split it")
  })

  test("times corrected elsewhere stay when a comment is saved from a list with the old ones", async ({ obsidian }, testInfo) => {
    const { page, vaultDir } = obsidian
    const task = await finishTask(page, vaultDir)
    const times = { startTime: "00:01:00", stopTime: "00:31:00", durationSec: 1800 }
    await task.changeElsewhere(times)
    await task.row.locator(".comment-button").click()
    await task.save("Went well")
    expect(await task.record()).toMatchObject(times)

    await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
    await openTaskChute(page)
    await expect(task.row.locator(".task-time-range")).toContainText("00:31")
    await expect(task.row.locator(".task-duration")).toHaveText("00:30")
    await page.screenshot({ path: testInfo.outputPath("times-kept.png") })
  })
})
