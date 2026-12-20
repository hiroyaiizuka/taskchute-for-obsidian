import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { doctor, proof } from "../../helpers/proposalProof"
import { readJsonFile } from "../../helpers/readJsonFile"

test.describe("Time a new task", () => {
  test("Saving and stopping leaves one task and one execution today", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    await doctor(page, vaultDir)
    const day = await todayKey(page)
    const task = TASK_FOLDER + "/Prepare outline.md"
    await page.locator(".taskchute-view-root .add-task-button").click()
    const modal = page.locator(".taskchute-name-modal")
    await modal.locator("input").first().fill("Prepare outline")
    await proof(page, "01-save")
    await modal.getByRole("button", { name: "Save" }).click()
    const row = taskRow(page, task)
    const toggle = row.locator(".play-stop-button")
    await toggle.click()
    await expect.poll(() => rowState(row)).toBe("running")
    await proof(page, "02-running")
    // The execution log stores whole seconds.
    await page.waitForTimeout(1250)
    await toggle.click()
    await expect.poll(() => rowState(row)).toBe("done")

    const file = path.join(vaultDir, "TaskChute", "Logs", day.slice(0, 7) + "-tasks.json")
    const entries = async () => {
      if (!fs.existsSync(file)) return []
      type Log = { taskExecutions: Record<string, { taskPath: string, startTime: string, durationSec: number }[]> }
      return ((await readJsonFile<Log>(file)).taskExecutions[day] ?? []).filter(entry => entry.taskPath === task)
    }
    await expect.poll(entries, { timeout: 20000 }).toHaveLength(1)
    const note = fs.readFileSync(path.join(vaultDir, task), "utf8")
    expect(note).toContain(day)
    expect(fs.readdirSync(path.join(vaultDir, TASK_FOLDER)).filter(name => name.endsWith(".md"))).toEqual(["Prepare outline.md"])
    const saved = await entries()
    expect(saved).toHaveLength(1)
    expect(saved[0].startTime).toBeTruthy()
    expect(saved[0].durationSec).toBeGreaterThan(0)
    await proof(page, "03-done", { note, saved })
  })
})
