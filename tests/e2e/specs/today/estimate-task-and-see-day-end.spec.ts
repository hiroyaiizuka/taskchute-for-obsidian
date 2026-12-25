import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"

// LEV-500: an estimate typed on a row moves today's end time, and the part
// past the desired end time is shown above the list.

async function createTask(page: Page, name: string, extra: string[]): Promise<string> {
  const file = `${TASK_FOLDER}/${name}.md`
  const today = await todayKey(page)
  await page.evaluate(
    async ([target, data]) => {
      const vault = window.app.vault as unknown as {
        getAbstractFileByPath(p: string): unknown
        createFolder(p: string): Promise<unknown>
        create(p: string, d: string): Promise<unknown>
      }
      const folder = target.slice(0, target.lastIndexOf("/"))
      if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
      await vault.create(target, data)
    },
    [file, ["---", "tags:", "  - task", `target_date: "${today}"`, ...extra, "---", ""].join("\n")] as const,
  )
  return file
}

test("an estimate moves today's end time and shows the overflow", async ({ obsidian }, testInfo) => {
  const { page, vaultDir } = obsidian
  // Wanted done 1 minute from now, every weekday: any estimate runs over.
  await page.evaluate(async () => {
    const plugin = window.app.plugins.plugins["taskchute-plus"] as {
      settings: { desiredEndTimes?: string[]; estimateEnabled?: boolean }
      saveSettings(): Promise<void>
    }
    const soon = new Date(Date.now() + 60_000)
    const hhmm = `${String(soon.getHours()).padStart(2, "0")}:${String(soon.getMinutes()).padStart(2, "0")}`
    plugin.settings.desiredEndTimes = Array(7).fill(hhmm)
    plugin.settings.estimateEnabled = true
    await plugin.saveSettings()
  })
  const write = await createTask(page, "Write the draft", ["estimatedMinutes: 30"])
  const review = await createTask(page, "Review the draft", [])
  await openTaskChute(page)

  const forecast = page.getByTestId("tc-forecast")
  await expect(forecast).toBeVisible()
  await expect(forecast).toContainText("1 without estimate")

  // Type 1h30 on the second row.
  const chip = taskRow(page, review).getByTestId("tc-estimate")
  await taskRow(page, review).hover()
  await chip.click()
  const input = page.locator(".tc-estimate-editor__input")
  await input.fill("1h30")
  await input.press("Enter")

  await expect(taskRow(page, review).getByTestId("tc-estimate")).toHaveText("01:30")
  await expect(taskRow(page, write).getByTestId("tc-estimate")).toHaveText("00:30")
  await expect
    .poll(() => fs.readFileSync(path.join(vaultDir, review), "utf8"))
    .toMatch(/estimatedMinutes: 90/)

  // 30 + 90 minutes from now, against a desired end one minute away. From 22:00
  // on that is past midnight, and the end is marked as the next day.
  const candidates = await page.evaluate(() =>
    [-1, 0, 1].map((offset) => {
      const now = new Date()
      const d = new Date(now.getTime() + (120 + offset) * 60_000)
      const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
      return d.getDate() === now.getDate() ? time : `${time} \\(next day\\)`
    }),
  )
  await expect.poll(() => page.getByTestId("tc-forecast-end").textContent()).toMatch(new RegExp(`^(${candidates.join("|")})$`))
  await expect(page.getByTestId("tc-forecast-overflow")).toBeVisible()

  // One of the usual ones takes one press.
  await chip.click()
  await page.screenshot({ path: testInfo.outputPath("estimate-box.png") })
  await page.locator(".tc-estimate-editor").getByRole("button", { name: "15 min" }).click()
  await expect(chip).toHaveText("00:15")

  // Off, neither is shown, and what was entered stays.
  await page.evaluate(() => {
    window.app.setting.open()
    window.app.setting.openTabById("taskchute-plus")
  })
  const enable = (on: boolean) =>
    page.evaluate(async (value) => {
      const tab = window.app.setting.activeTab as unknown as { setControlValue(key: string, value: unknown): Promise<void> }
      await tab.setControlValue("estimateEnabled", value)
    }, on)
  await enable(false)
  await expect(forecast).toHaveCount(0)
  await expect(page.getByTestId("tc-estimate")).toHaveCount(0)
  await enable(true)
  await expect(forecast).toBeVisible()
  await expect(taskRow(page, review).getByTestId("tc-estimate")).toHaveText("00:15")
})
