import fs from "node:fs"
import path from "node:path"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { openTaskChute, PLUGIN_ID, rowState, TASK_FOLDER, taskRow, todayKey } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/taskRows"

type Progress = { checkedStepIds: string[]; completedAtByStepId: Record<string, string> }
type Month = { days: Record<string, { recipeProgress?: Record<string, Progress> }> }

const mode = process.env.TC296_MODE === "development" ? "development" : "candidate"

async function capturePopover(page: Page, outName: string): Promise<void> {
  const dir = process.env.TC296_ASSETS_DIR
  if (!dir) throw new Error("Missing TC296_ASSETS_DIR")
  fs.mkdirSync(dir, { recursive: true })
  const root = page.locator(".taskchute-view-root").first()
  const popover = page.locator(".recipe-run-popover").first()
  await expect(root).toBeVisible()
  await expect(popover).toBeVisible()
  const clip = await page.evaluate(() => {
    const r = document.querySelector(".taskchute-view-root")?.getBoundingClientRect()
    const p = document.querySelector(".recipe-run-popover")?.getBoundingClientRect()
    if (!r || !p) throw new Error("Missing root or popover rect")
    const x = Math.max(0, Math.floor(r.left + 4))
    const y = Math.max(0, Math.floor(r.top + 4))
    const right = Math.min(window.innerWidth, Math.ceil(Math.max(r.right - 4, p.right + 12)))
    const bottom = Math.min(window.innerHeight, Math.ceil(Math.max(p.bottom + 16, r.top + 320)))
    return { x, y, width: Math.max(200, right - x), height: Math.max(180, bottom - y) }
  })
  await page.screenshot({ path: path.join(dir, outName), clip })
}

async function enableRecipes(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1120, height: 720 })
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
    plugin.settings.recipeFeatureEnabled = true
    await plugin.saveSettings()
  }, PLUGIN_ID)
}

async function summaryOf(page: Page, targetPath: string): Promise<{ total: number; checked: number } | null> {
  return page.evaluate(async (p) => {
    const leaves = window.app.workspace.getLeavesOfType("taskchute-view") as Array<{
      view: {
        taskInstances?: Array<{ task: { path: string } }>
        getRecipeProgressSummary?: (inst: unknown) => Promise<{ total: number; checked: number } | null>
      }
    }>
    const view = leaves[0]?.view
    const inst = view?.taskInstances?.find((row) => row.task.path === p)
    if (!inst || !view?.getRecipeProgressSummary) return null
    return view.getRecipeProgressSummary(inst)
  }, targetPath)
}

test.use({ isolatedHome: true })

test(`tc296 running rename visual and done-restart check (${mode})`, async ({ obsidian }) => {
  test.setTimeout(120_000)
  const { page, vaultDir } = obsidian
  await enableRecipes(page)
  const day = await todayKey(page)
  const from = `${TASK_FOLDER}/Draft.md`
  const to = `${TASK_FOLDER}/Report.md`
  const recipe = "TaskChute/Recipes/Review.md"
  const id = "tc-task-c679897b-2c75-41fa-80d1-79c5d32479a6"
  const key = `task:${id}::${recipe}`
  const month = path.join(vaultDir, "TaskChute", "Logs", `${day.slice(0, 7)}-state.json`)
  const saved = async () => (await readJsonFile<Month>(month)).days[day]?.recipeProgress ?? {}

  await createNotes(page, {
    [recipe]: [
      "---",
      "taskchute_recipe: true",
      "taskchute_recipe_version: 2",
      "title: Review",
      "---",
      "<!-- taskchute-recipe:goal:start -->",
      "<!-- taskchute-recipe:goal:end -->",
      "<!-- taskchute-recipe:checklist:start -->",
      "- [ ] Draft <!-- taskchute-step-id: step-a -->",
      "- [ ] Review <!-- taskchute-step-id: step-b -->",
      "<!-- taskchute-recipe:checklist:end -->",
      "<!-- taskchute-recipe:quality-checklist:start -->",
      "<!-- taskchute-recipe:quality-checklist:end -->",
      "<!-- taskchute-recipe:constraints:start -->",
      "<!-- taskchute-recipe:constraints:end -->",
      "",
    ],
    [from]: ["---", "tags: [task]", `target_date: "${day}"`, `taskId: ${id}`, `recipe: ${recipe}`, "---", ""],
  })

  const openChecks = async (p: Page, file: string, expectedState: "running" | "done"): Promise<Locator> => {
    const row = taskRow(p, file)
    await expect.poll(() => rowState(row)).toBe(expectedState)
    await expect(row.locator(".recipe-task-badge")).toBeVisible()
    await row.locator(".recipe-task-badge").click()
    await expect(p.locator(".recipe-run-popover")).toBeVisible()
    return p.locator(".recipe-run-step input")
  }

  await openTaskChute(page)
  await taskRow(page, from).locator(".play-stop-button").click()
  const first = await openChecks(page, from, "running")
  await first.nth(0).check()
  await expect.poll(async () => (await saved())[key]?.checkedStepIds).toEqual(["step-a"])
  await page.keyboard.press("Escape")

  await page.evaluate(async ([before, after]) => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(p: string): unknown }
      fileManager: { renameFile(file: unknown, p: string): Promise<void> }
    }
    await app.fileManager.renameFile(app.vault.getAbstractFileByPath(before), after)
  }, [from, to] as const)

  const renamed = await openChecks(page, to, "running")
  if (mode === "development") {
    await expect(renamed.nth(0)).not.toBeChecked()
    expect(await summaryOf(page, to)).toEqual({ total: 2, checked: 0 })
    await capturePopover(page, "before-rename.png")
    return
  }

  await expect(renamed.nth(0)).toBeChecked()
  expect(await summaryOf(page, to)).toEqual({ total: 2, checked: 1 })
  await capturePopover(page, "after-rename.png")

  await renamed.nth(1).check()
  await expect.poll(async () => (await saved())[key]?.checkedStepIds).toEqual(["step-a", "step-b"])
  await page.keyboard.press("Escape")

  await taskRow(page, to).locator(".play-stop-button").click()
  await expect.poll(() => rowState(taskRow(page, to))).toBe("done")

  await obsidian.reopen()
  await enableRecipes(obsidian.page)
  await openTaskChute(obsidian.page)
  await expect.poll(() => summaryOf(obsidian.page, to)).toEqual({ total: 2, checked: 2 })
  const restoredDone = await openChecks(obsidian.page, to, "done")
  await expect(obsidian.page.locator(".recipe-run-hold")).toHaveCount(0)
  await expect(restoredDone.nth(0)).toBeChecked()
  await expect(restoredDone.nth(1)).toBeChecked()
  await expect(restoredDone.nth(0)).toBeEnabled()
})

if (mode === "candidate") {
  test("tc296 recreated replacement note holds earlier checks without mixing", async ({ obsidian }) => {
    test.setTimeout(120_000)
    const { page, vaultDir } = obsidian
    await enableRecipes(page)
    const day = await todayKey(page)
    const notePath = `${TASK_FOLDER}/Draft.md`
    const recipe = "TaskChute/Recipes/Review.md"
    const id = "tc-task-c679897b-2c75-41fa-80d1-79c5d32479a6"
    const key = `task:${id}::${recipe}`
    const month = path.join(vaultDir, "TaskChute", "Logs", `${day.slice(0, 7)}-state.json`)
    const saved = async () => (await readJsonFile<Month>(month)).days[day]?.recipeProgress ?? {}
    const noteBody = ["---", "tags: [task]", `target_date: "${day}"`, `taskId: ${id}`, `recipe: ${recipe}`, "---", ""].join("\n")

    await createNotes(page, {
      [recipe]: [
        "---",
        "taskchute_recipe: true",
        "taskchute_recipe_version: 2",
        "title: Review",
        "---",
        "<!-- taskchute-recipe:goal:start -->",
        "<!-- taskchute-recipe:goal:end -->",
        "<!-- taskchute-recipe:checklist:start -->",
        "- [ ] Draft <!-- taskchute-step-id: step-a -->",
        "- [ ] Review <!-- taskchute-step-id: step-b -->",
        "<!-- taskchute-recipe:checklist:end -->",
        "<!-- taskchute-recipe:quality-checklist:start -->",
        "<!-- taskchute-recipe:quality-checklist:end -->",
        "<!-- taskchute-recipe:constraints:start -->",
        "<!-- taskchute-recipe:constraints:end -->",
        "",
      ],
      [notePath]: noteBody.split("\n"),
    })

    await openTaskChute(page)
    const row = taskRow(page, notePath)
    await row.locator(".play-stop-button").click()
    await expect.poll(() => rowState(row)).toBe("running")
    await row.locator(".recipe-task-badge").click()
    await page.locator(".recipe-run-step input").nth(0).check()
    await expect.poll(async () => (await saved())[key]?.checkedStepIds).toEqual(["step-a"])
    await page.keyboard.press("Escape")

    await page.evaluate(async ([targetPath, content]) => {
      const app = window.app as unknown as {
        vault: {
          getAbstractFileByPath(p: string): unknown
          delete(file: unknown, force?: boolean): Promise<void>
          create(p: string, data: string): Promise<unknown>
        }
      }
      const existing = app.vault.getAbstractFileByPath(targetPath)
      await app.vault.delete(existing, true)
      await app.vault.create(targetPath, content)
    }, [notePath, noteBody] as const)

    await page.waitForFunction(
      ([p, expectedId]) => {
        const app = window.app as unknown as {
          metadataCache: { getCache(path: string): { frontmatter?: { taskId?: string } } | null }
        }
        return app.metadataCache.getCache(p)?.frontmatter?.taskId === expectedId
      },
      [notePath, id] as const,
    )
    await page.evaluate(async () => {
      const leaves = window.app.workspace.getLeavesOfType("taskchute-view") as Array<{
        view: { reloadTasksAndRestore?: () => Promise<void> }
      }>
      for (const leaf of leaves) await leaf.view.reloadTasksAndRestore?.()
    })

    await expect.poll(() => summaryOf(page, notePath)).toEqual({ total: 2, checked: 0 })
    const replacedRow = taskRow(page, notePath)
    await expect(replacedRow.locator(".recipe-task-badge")).toBeVisible()
    await replacedRow.locator(".recipe-task-badge").click()
    await expect(page.locator(".recipe-run-popover")).toBeVisible()
    await expect(page.locator(".recipe-run-hold")).toBeVisible()
    await expect(page.locator(".recipe-run-step input")).toHaveCount(0)
    await capturePopover(page, "held-replaced.png")
    expect((await saved())[key]?.checkedStepIds).toEqual(["step-a"])
  })
}
