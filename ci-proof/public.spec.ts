import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../fixtures"
import { TASK_FOLDER, aiRunLogStatuses, aiRuns, completedTaskPaths, enableAiTasks, openTaskChute, readRunningTaskPaths, rowState, taskRow, todayKey, writeNodeCli } from "../helpers/aiTask"
import { reindexVault } from "../helpers/vault"
import { MOMENTS, closeSettingsWith } from "./closeSettings"

// Measuring only, copied into the tests of the public 3.1.14. The AI ends while the settings
// close: does its task end too?

const TASK = `${TASK_FOLDER}/Draft.md`

for (const mode of ["terminal", "headless"] as const) {
  for (const n of [0, 1, 2, 3, 4, 5]) {
    test(`public: the AI ends, ${mode}, try ${n}`, async ({ obsidian, home }) => {
      test.setTimeout(120_000)
      const { page, vaultDir, errors } = obsidian
      const hold = path.join(home!, "hold")
      const started = path.join(home!, "started")
      const init = JSON.stringify({ type: "system", subtype: "init", session_id: "e2e-session", model: "fake" })
      const result = JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "done", session_id: "e2e-session" })
      const cli = writeNodeCli(home!, "claude", `if (process.argv.includes("--version")) { console.log("2.9.0"); process.exit(0) }
const fs = require("fs"); console.log(${JSON.stringify(init)}); fs.writeFileSync(${JSON.stringify(started)}, "")
const t = setInterval(() => { if (fs.existsSync(${JSON.stringify(hold)})) { clearInterval(t); console.log(${JSON.stringify(result)}); process.exit(0) } }, 1)`)
      await enableAiTasks(page, cli, mode)
      await reindexVault(page)
      await page.evaluate(async ([folder, file, text]) => {
        const vault = window.app.vault as unknown as { getAbstractFileByPath(p: string): unknown; createFolder(p: string): Promise<unknown>; create(p: string, t: string): Promise<unknown> }
        if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
        await vault.create(file, text)
      }, [TASK_FOLDER, TASK, ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Draft it.", ""].join("\n")] as const)
      await page.waitForTimeout(1_000)
      await openTaskChute(page)
      await taskRow(page, TASK).locator(".play-stop-button").click()
      await expect.poll(() => fs.existsSync(started), { timeout: 25_000 }).toBe(true)
      await page.waitForTimeout(1_000)
      const where = await closeSettingsWith(page, hold, MOMENTS[n])
      const notes: unknown[] = []
      const look = async (when: string) => notes.push({
        when, row: await rowState(taskRow(page, TASK)), runs: await aiRuns(page), timers: await readRunningTaskPaths(vaultDir),
        completed: await completedTaskPaths(vaultDir), aiLog: aiRunLogStatuses(vaultDir),
      })
      await page.waitForTimeout(4_000)
      await look("4 s later")
      await page.waitForTimeout(12_000)
      await look("16 s later")
      if ((await rowState(taskRow(page, TASK))) === "running") {
        await taskRow(page, TASK).locator(".play-stop-button").click()
        await page.waitForTimeout(5_000)
        await look("after stopping the task")
      }
      fs.appendFileSync(path.join(process.env.PROOF!, "public.jsonl"), `${JSON.stringify({ mode, moment: MOMENTS[n], where, illegalAccess: errors.filter((e) => e.includes("illegal access")).length, otherErrors: [...new Set(errors.filter((e) => !e.includes("illegal access")))], notes })}\n`)
      errors.length = 0
    })
  }
}
