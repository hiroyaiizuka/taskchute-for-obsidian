import path from "node:path"
import { expect, test } from "../../fixtures"
import { openTaskChute, PLUGIN_ID, rowState, TASK_FOLDER, taskRow, todayKey } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/taskRows"

type Progress = { checkedStepIds: string[]; completedAtByStepId: Record<string, string> }
type Month = { days: Record<string, { recipeProgress?: Record<string, Progress> }> }

test.use({ isolatedHome: true })

test("a running recipe keeps both checks under its task ID across a rename and a restart", async ({ obsidian }) => {
  test.setTimeout(120_000)
  const { page, vaultDir } = obsidian
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
    plugin.settings.recipeFeatureEnabled = true
    await plugin.saveSettings()
  }, PLUGIN_ID)
  const day = await todayKey(page)
  const from = `${TASK_FOLDER}/Draft.md`
  const to = `${TASK_FOLDER}/Report.md`
  const recipe = "TaskChute/Recipes/Review.md"
  const id = "tc-task-c679897b-2c75-41fa-80d1-79c5d32479a6"
  const key = `task:${id}::${recipe}`
  const month = path.join(vaultDir, "TaskChute", "Logs", `${day.slice(0, 7)}-state.json`)
  const saved = async () => (await readJsonFile<Month>(month)).days[day]?.recipeProgress ?? {}
  await createNotes(page, {
    [recipe]: ["---", "taskchute_recipe: true", "taskchute_recipe_version: 2", "title: Review", "---",
      "<!-- taskchute-recipe:goal:start -->", "<!-- taskchute-recipe:goal:end -->",
      "<!-- taskchute-recipe:checklist:start -->", "- [ ] Draft <!-- taskchute-step-id: step-a -->",
      "- [ ] Review <!-- taskchute-step-id: step-b -->", "<!-- taskchute-recipe:checklist:end -->",
      "<!-- taskchute-recipe:quality-checklist:start -->", "<!-- taskchute-recipe:quality-checklist:end -->",
      "<!-- taskchute-recipe:constraints:start -->", "<!-- taskchute-recipe:constraints:end -->", ""],
    [from]: ["---", "tags: [task]", `target_date: "${day}"`, `taskId: ${id}`, `recipe: ${recipe}`, "---", ""],
  })
  const openChecks = async (file: string) => {
    const row = taskRow(obsidian.page, file)
    await expect.poll(() => rowState(row)).toBe("running")
    await row.locator(".recipe-task-badge").click()
    return obsidian.page.locator(".recipe-run-step input")
  }
  await openTaskChute(page)
  await taskRow(page, from).locator(".play-stop-button").click()
  const first = await openChecks(from)
  await first.nth(0).check()
  await expect.poll(async () => (await saved())[key]?.checkedStepIds).toEqual(["step-a"])
  const time = (await saved())[key].completedAtByStepId["step-a"]
  expect(time).toBeTruthy()
  await page.keyboard.press("Escape")

  await page.evaluate(async ([before, after]) => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(path: string): unknown }
      fileManager: { renameFile(file: unknown, path: string): Promise<void> }
    }
    await app.fileManager.renameFile(app.vault.getAbstractFileByPath(before), after)
  }, [from, to] as const)
  const renamed = await openChecks(to)
  await expect(renamed.nth(0)).toBeChecked()
  await renamed.nth(1).check()
  await expect.poll(async () => (await saved())[key]?.checkedStepIds).toEqual(["step-a", "step-b"])
  const both = await saved()
  expect(Object.keys(both)).toEqual([key])
  expect(both[key].completedAtByStepId).toEqual({ "step-a": time, "step-b": expect.any(String) })

  await obsidian.reopen()
  await openTaskChute(obsidian.page)
  const restored = await openChecks(to)
  await expect(restored.nth(0)).toBeChecked()
  await expect(restored.nth(1)).toBeChecked()
  expect(await saved()).toEqual(both)
})
