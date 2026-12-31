import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, openTaskChute, taskRow } from "../../helpers/aiTask"

// Where the past runs of a note are after it was renamed once, or twice at
// once: right after the start, when this month's log is still being written
// anew, and once that is over. It only measures, so that two versions compare.
test.describe.configure({ timeout: 90000 })

const FIRST = TASK_FOLDER + "/Write report.md"
const BETWEEN = TASK_FOLDER + "/Report draft.md"
const LAST = TASK_FOLDER + "/Report as sent.md"
const PER_MONTH = 40
const date = new Date().toISOString().slice(0, 10)
const months = Array.from({ length: 12 }, (_, k) =>
  new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1 - k, 1)).toISOString().slice(0, 7))
const ALL = months.length * PER_MONTH
const LOG = "TaskChute/Log"
const run = (month: string, n: number) => ({
  taskTitle: "Write report", taskPath: FIRST, taskId: "tc-report", instanceId: month + "-" + n, slotKey: "none",
  startTime: "10:00:00", stopTime: "10:10:00", durationSec: 600, isCompleted: true,
})

test.use({ seedVault: {
  ".obsidian/plugins/taskchute-plus/data.json": JSON.stringify({ folderNames: { log: "Log" } }),
  [FIRST]: "---\ntags: [task]\ntarget_date: \"" + date + "\"\ntaskId: tc-report\n---\n",
  ...Object.fromEntries(months.map(month => [LOG + "/" + month + "-tasks.json", JSON.stringify({
    taskExecutions: { [month + "-01"]: Array.from({ length: PER_MONTH }, (_, n) => run(month, n)) }, dailySummary: {},
  })])),
} })

/** How many past runs each name has; null while a log is not there or half written. */
function count(vault: string) {
  const found = { [FIRST]: 0, [BETWEEN]: 0, [LAST]: 0 }
  for (const month of months) {
    try {
      const { taskExecutions } = JSON.parse(fs.readFileSync(path.join(vault, LOG, month + "-tasks.json"), "utf8")) as {
        taskExecutions: Record<string, { instanceId: string; taskPath: string }[]>
      }
      for (const { instanceId, taskPath } of Object.values(taskExecutions).flat()) {
        if (instanceId.startsWith(month)) found[taskPath] += 1
      }
    } catch {
      return null
    }
  }
  return found
}

/** The counts once all runs are there and nothing changed for a while. */
async function settled(vault: string) {
  const shown = async () => {
    const stamps = () => months.map(month => {
      try {
        return fs.statSync(path.join(vault, LOG, month + "-tasks.json")).mtimeMs
      } catch {
        return 0
      }
    }).join()
    const before = stamps()
    await new Promise(resolve => setTimeout(resolve, 3000))
    return before === stamps() && !!count(vault)
  }
  await expect.poll(shown, { timeout: 40000 }).toBe(true)
  return count(vault)!
}

for (const when of ["early", "settled"] as const) {
  for (const gap of [null, 5, 30]) {
    test("a note renamed " + (gap === null ? "once" : "twice, " + gap + " ms apart") + ", " + when, async ({ obsidian }) => {
      const { page, vaultDir } = obsidian
      await openTaskChute(page)
      await expect(taskRow(page, FIRST)).toBeVisible()
      if (when === "settled") expect((await settled(vaultDir))[FIRST]).toBe(ALL)
      const absent = count(vaultDir) === null
      await page.evaluate(async ({ from, names, gap }) => {
        const app = window.app as unknown as {
          vault: { getAbstractFileByPath(path: string): unknown }
          fileManager: { renameFile(file: unknown, path: string): Promise<void> }
        }
        const file = app.vault.getAbstractFileByPath(from)
        for (const [i, name] of names.entries()) {
          if (i) await new Promise(resolve => window.setTimeout(resolve, gap ?? 0))
          await app.fileManager.renameFile(file, name)
        }
      }, { from: FIRST, names: gap === null ? [LAST] : [BETWEEN, LAST], gap })
      await expect(taskRow(page, LAST)).toBeVisible()
      const found = await settled(vaultDir)
      await obsidian.reopen()
      await openTaskChute(obsidian.page)
      await expect(taskRow(obsidian.page, LAST)).toBeVisible()
      const reopened = await settled(vaultDir)
      fs.appendFileSync(process.env.TC_RENAMES_OUT!, JSON.stringify({
        when, gap, absent, first: found[FIRST], between: found[BETWEEN], last: found[LAST], reopened: reopened[LAST],
      }) + "\n")
    })
  }
}
