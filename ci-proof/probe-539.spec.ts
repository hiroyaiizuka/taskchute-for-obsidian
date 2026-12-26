import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { createNotes } from "../../helpers/vault"

// What the comment of a finished task does when another device changed the record meanwhile.
// The spec of the repository opens the list again before it does. These do not. Each writes
// down what it saw instead of judging it. Lives on ci/verify-map only.

const TASK = `${TASK_FOLDER}/Write report.md`
type Entry = Record<string, unknown> & { instanceId?: string; executionComment?: string; startTime?: string; stopTime?: string }

const read = (vaultDir: string, file: string) => fs.readFileSync(path.join(vaultDir, file), "utf8")

async function finished(page: Page, vaultDir: string) {
  const today = await todayKey(page)
  const month = today.slice(0, 7)
  const log = `TaskChute/Logs/${month}-tasks.json`
  await createNotes(page, { [TASK]: `---\ntags:\n  - task\ntarget_date: "${today}"\n---\n` })
  await openTaskChute(page)
  const row = taskRow(page, TASK)
  await row.locator(".play-stop-button").click()
  await expect.poll(() => rowState(row)).toBe("running")
  await row.locator(".play-stop-button").click()
  await expect.poll(() => rowState(row)).toBe("done")
  const entry = (): Entry | undefined => {
    const all = JSON.parse(read(vaultDir, log)) as { taskExecutions: Record<string, Entry[]> }
    return all.taskExecutions[today]?.[0]
  }
  await expect.poll(() => fs.existsSync(path.join(vaultDir, log)) && !!entry()?.stopTime).toBe(true)
  const dialog = page.locator(".taskchute-comment-modal")
  const comment = dialog.locator(".taskchute-comment-setting textarea")
  const save = dialog.getByRole("button", { name: "Save", exact: true })
  const open = () => row.locator(".comment-button").click()

  /** As a sync brings it: the other device's own record, and the month's log with it folded in. */
  const otherDevice = async (change: Entry) => {
    const now = new Date().toISOString()
    const all = JSON.parse(read(vaultDir, log)) as { taskExecutions: Record<string, Entry[]>; meta?: Record<string, unknown> }
    const changed = { ...all.taskExecutions[today][0], ...change, recordedAt: now, deviceId: "other-device", entryId: "other-device:1" }
    all.taskExecutions[today][0] = changed
    if (typeof all.meta?.revision === "number") all.meta.revision += 1
    const inbox = path.join(vaultDir, "TaskChute/Logs/inbox/other-device")
    fs.mkdirSync(inbox, { recursive: true })
    fs.writeFileSync(path.join(inbox, `${month}.jsonl`), JSON.stringify({
      schemaVersion: 1, op: "upsert", entryId: "other-device:1", deviceId: "other-device", monthKey: month, dateKey: today, recordedAt: now, payload: changed,
    }) + "\n")
    fs.writeFileSync(path.join(vaultDir, log), JSON.stringify(all, null, 2))
    // Obsidian has read the file again when its own copy says so.
    await expect.poll(() => page.evaluate(async (file) => {
      const vault = window.app.vault as unknown as { getAbstractFileByPath(path: string): unknown; read(file: unknown): Promise<string> }
      return vault.read(vault.getAbstractFileByPath(file))
    }, log)).toContain("other-device:1")
    await page.waitForTimeout(1500)
  }
  const report = async (name: string, more: Record<string, unknown>) => {
    await page.waitForTimeout(3000)
    const { executionComment, focusLevel, startTime, stopTime, duration } = entry() ?? {}
    const logs = path.join(vaultDir, "TaskChute/Logs")
    console.log(`PROBE ${JSON.stringify({
      name, ...more,
      dialogStillOpen: await dialog.count() > 0,
      log: { executionComment, focusLevel, startTime, stopTime, duration },
      filesWithTheOtherText: (fs.readdirSync(logs, { recursive: true }) as string[])
        .filter((file) => fs.statSync(path.join(logs, file)).isFile() && fs.readFileSync(path.join(logs, file), "utf8").includes("Took too long")),
    })}`)
  }
  return { row, dialog, comment, save, open, entry, otherDevice, report }
}

const notices = (page: Page) => page.locator(".notice").allInnerTexts()

for (const when of ["while the dialog is open", "before the dialog is opened again"] as const) {
  for (const reopened of [false, true]) {
    test(`changed ${when}, after a comment was saved here, ${reopened ? "with the list opened again" : "with the list left open"}`, async ({ obsidian }, testInfo) => {
      const { page, vaultDir } = obsidian
      const task = await finished(page, vaultDir)
      await task.open()
      await task.comment.fill("Went well")
      await task.save.click()
      await expect(task.dialog).toHaveCount(0)
      await expect.poll(() => task.entry()?.executionComment).toBe("Went well")
      if (reopened) {
        await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
        await openTaskChute(page)
      }
      if (when === "while the dialog is open") {
        await task.open()
        await expect(task.comment).toHaveValue("Went well")
        await task.otherDevice({ executionComment: "Took too long" })
      } else {
        await task.otherDevice({ executionComment: "Took too long" })
        await task.open()
        await expect(task.comment).toHaveValue(/./)
      }
      const shown = await task.comment.inputValue()
      await task.comment.fill("Went very well")
      await task.save.click()
      await page.waitForTimeout(500)
      const said = await notices(page)
      await page.screenshot({ path: testInfo.outputPath("after-save.png") })
      await task.report(testInfo.title, { shown, notices: said })
    })
  }
}

test("the end time changed elsewhere, then the first comment is saved here", async ({ obsidian }, testInfo) => {
  const { page, vaultDir } = obsidian
  const task = await finished(page, vaultDir)
  const before = task.entry()
  await task.otherDevice({ startTime: "00:01:00", stopTime: "00:31:00", duration: 1800 })
  const rowText = (await task.row.innerText()).replace(/\s+/g, " ")
  await task.open()
  await task.comment.fill("Went well")
  await task.save.click()
  await page.waitForTimeout(500)
  const said = await notices(page)
  await page.screenshot({ path: testInfo.outputPath("after-save.png") })
  await task.report(testInfo.title, { before: { startTime: before?.startTime, stopTime: before?.stopTime }, rowText, notices: said })
})
