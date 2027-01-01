import fs from "node:fs"
import path from "node:path"
import type { Locator, Page, TestInfo } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, rowState, showBoard, taskRow, todayKey } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

// LEV-734, for every screen that opens a note and saves it later: a sync or an
// AI changes the note meanwhile. AGENTS.md of a project has its own file,
// projects/keep-instructions-changed-elsewhere.spec.ts.

const TASK = `${TASK_FOLDER}/Write report.md`
const GOAL = "Goals/Launch.md"
const RECIPE = "TaskChute/Recipes/Gym.md"

const stopped = (page: Page): Locator => page.locator(".notice", { hasText: "This was changed elsewhere, so nothing was saved." })
const read = (vaultDir: string, file: string): string => fs.readFileSync(path.join(vaultDir, file), "utf8")

async function setSettings(page: Page, settings: Record<string, unknown>): Promise<void> {
  await page.evaluate(async ([id, values]) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
    Object.assign(plugin.settings, values)
    await plugin.saveSettings()
  }, [PLUGIN_ID, settings] as const)
}

/** Another program changes the file, as a sync or an AI does, and Obsidian has read it again. */
async function changeOutside(page: Page, vaultDir: string, file: string, from: string, to: string): Promise<string> {
  const before = read(vaultDir, file)
  const text = before.replace(from, to)
  expect(text, `${from} is in ${file}`).not.toBe(before)
  const readAgain = page.evaluate((target) => new Promise<void>((resolve) => {
    const { metadataCache: cache } = window.app as unknown as {
      metadataCache: {
        on(event: "changed", heard: (file: { path: string }) => void): unknown
        offref(ref: unknown): void
      }
    }
    const ref = cache.on("changed", (changed) => {
      if (changed.path !== target) return
      cache.offref(ref)
      resolve()
    })
  }), file)
  // The listener is there before the file is written.
  await page.evaluate(() => undefined)
  fs.writeFileSync(path.join(vaultDir, file), text)
  await readAgain
  return text
}

async function closeStopped(page: Page): Promise<void> {
  await stopped(page).filter({ visible: true }).evaluateAll(([notice]) => {
    if (notice instanceof HTMLElement) notice.click()
  })
  await expect(stopped(page)).toHaveCount(0)
}

const picture = (page: Page, testInfo: TestInfo, name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`) })

async function openFromMenu(page: Page, section: string): Promise<void> {
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator(`.navigation-nav-item[data-section="${section}"]`).click()
}

test.describe("Save a note that changed elsewhere while it was open", () => {
  test.use({ isolatedHome: true })

  test("a recipe: a step changed in both stops the save, and a goal changed elsewhere stays", async ({ obsidian }, testInfo) => {
    const { page, vaultDir } = obsidian
    await setSettings(page, { recipeFeatureEnabled: true })
    await createNotes(page, { [RECIPE]: "---\ntaskchute_recipe: true\ntitle: Gym\n---\n\n- [ ] Warm up\n- [ ] Squats\n" })
    await openTaskChute(page)
    await openFromMenu(page, "recipes")
    const edit = page.locator(".recipe-card-edit-button")
    const steps = page.locator(".recipe-modal-content .recipe-step-input")
    const save = page.locator(".modal").getByRole("button", { name: "Save", exact: true })

    await edit.click()
    await steps.first().fill("Stretch")
    const changed = await changeOutside(page, vaultDir, RECIPE, "Warm up", "Run")
    await save.click()
    await expect(stopped(page)).toBeVisible()
    await picture(page, testInfo, "stopped")
    expect(read(vaultDir, RECIPE)).toBe(changed)
    await expect(steps.first()).toHaveValue("Stretch")

    await steps.first().fill("Warm up")
    await changeOutside(page, vaultDir, RECIPE, "title: Gym", "title: Gym at home")
    await page.locator(".recipe-goal-input").fill("Be fit")
    await save.click()
    await expect(edit).toBeVisible()
    expect(read(vaultDir, RECIPE)).toMatch(/title: "?Gym at home"?\n/)
    expect(read(vaultDir, RECIPE)).toContain("Be fit")
    expect(read(vaultDir, RECIPE)).toContain("Run")
  })

  test("a goal's text: what was typed stays in the field until the latest is asked for", async ({ obsidian }, testInfo) => {
    const { page, vaultDir } = obsidian
    await setSettings(page, { goalFeatureEnabled: true, goalsFolder: "Goals" })
    await createNotes(page, {
      [GOAL]: "---\nstatus: todo\n---\n## Purpose\n\nTeach\n\n## Success line\n\n30 students\n\n## Notes\n\n",
      "Goals/Blog.md": "---\nstatus: todo\n---\n",
    })
    await openTaskChute(page)
    await openFromMenu(page, "goals")
    const goal = page.locator(".goals-view__item", { hasText: "Launch" })
    await goal.click()
    const purpose = page.locator(".goals-view__text--purpose")
    const latest = page.getByRole("button", { name: "Show the latest" })
    await purpose.fill("Teach goal setting")
    const changed = await changeOutside(page, vaultDir, GOAL, "Teach\n", "Sell the course\n")
    await page.locator(".goals-view__text--notes").click()
    await expect(stopped(page)).toBeVisible()
    await expect(latest).toBeVisible()
    await picture(page, testInfo, "stopped")
    expect(read(vaultDir, GOAL)).toBe(changed)
    await expect(purpose).toHaveValue("Teach goal setting")

    // Another goal and back: it is still there.
    await page.locator(".goals-view__item", { hasText: "Blog" }).click()
    await goal.click()
    await expect(purpose).toHaveValue("Teach goal setting")
    // Another field is saved without it.
    await page.locator(".goals-view__text--notes").fill("Call Aki")
    await page.locator(".goals-view__text--successLine").click()
    await expect.poll(() => read(vaultDir, GOAL)).toContain("Call Aki")
    expect(read(vaultDir, GOAL)).toContain("Sell the course")
    await expect(purpose).toHaveValue("Teach goal setting")

    await latest.click()
    await expect(purpose).toHaveValue("Sell the course")
    await expect(latest).toHaveCount(0)

    // Typed, stopped, and taken back by hand: the latest is shown, and stays.
    const success = page.locator(".goals-view__text--successLine")
    await success.fill("50 students")
    await changeOutside(page, vaultDir, GOAL, "30 students", "40 students")
    await purpose.click()
    await expect(latest).toBeVisible()
    await success.fill("30 students")
    await purpose.click()
    await expect(success).toHaveValue("40 students")
    await expect(latest).toHaveCount(0)
    await page.locator(".goals-view__item", { hasText: "Blog" }).click()
    await goal.click()
    await expect(success).toHaveValue("40 students")
    expect(read(vaultDir, GOAL)).toContain("40 students")
    await purpose.fill("Sell and teach")
    await page.locator(".goals-view__text--notes").click()
    await expect.poll(() => read(vaultDir, GOAL)).toContain("Sell and teach")
  })

  test("a goal and a task edited in the tree", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    await setSettings(page, {
      goalFeatureEnabled: true, goalsFolder: "Goals", projectsFolder: "Projects",
      goalTreeFilter: { states: ["todo", "in-progress", "done"], due: [], kind: [] },
    })
    await createNotes(page, {
      [GOAL]: "---\nstatus: todo\ndue: 2027-01-10\n---\n",
      [TASK]: '---\ntags:\n  - task\ntarget_date: "2026-12-01"\ngoal: "[[Launch]]"\n---\n',
    })
    await openTaskChute(page)
    await page.locator('.taskchute-view-root [data-screen="tree"]').click()
    const openEdit = async (row: Locator) => {
      await row.click({ button: "right" })
      await page.locator(".menu .menu-item", { hasText: "Edit" }).click()
    }

    const goalDialog = page.locator(".modal", { hasText: 'Edit "Launch"' })
    const due = goalDialog.locator('input[type="date"]')
    await openEdit(page.locator('.goal-tree__item[data-goal-path="Goals/Launch.md"] > .goal-tree__row'))
    await due.fill("2027-02-01")
    let changed = await changeOutside(page, vaultDir, GOAL, "2027-01-10", "2027-03-01")
    await goalDialog.getByRole("button", { name: "Save" }).click()
    await expect(stopped(page)).toBeVisible()
    expect(read(vaultDir, GOAL)).toBe(changed)
    await expect(due).toHaveValue("2027-02-01")
    await goalDialog.getByRole("button", { name: "Cancel" }).click()
    await closeStopped(page)

    const taskDialog = page.locator(".modal.task-edit-modal")
    const row = page.locator(".goal-tree__row--task", { hasText: "Write report" })
    await openEdit(row)
    await taskDialog.locator(".task-edit-date__input").fill("2027-01-05")
    changed = await changeOutside(page, vaultDir, TASK, "2026-12-01", "2027-01-20")
    await taskDialog.getByRole("button", { name: "Save" }).click()
    await expect(stopped(page)).toBeVisible()
    expect(read(vaultDir, TASK)).toBe(changed)
    await expect(taskDialog.locator(".task-edit-date__input")).toHaveValue("2027-01-05")
    await taskDialog.getByRole("button", { name: "Cancel" }).click()

    await openEdit(row)
    await expect(taskDialog.locator(".task-edit-date__input")).toHaveValue("2027-01-20")
    await taskDialog.locator(".task-edit-status").selectOption("done")
    await changeOutside(page, vaultDir, TASK, "2027-01-20", "2027-01-25")
    await taskDialog.getByRole("button", { name: "Save" }).click()
    await expect(taskDialog).toHaveCount(0)
    expect(read(vaultDir, TASK)).toMatch(/target_date: "?2027-01-25"?\n/)
    expect(read(vaultDir, TASK)).toContain("status: done")
  })

  test("a routine, from the list and from the routine screen", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    await createNotes(page, {
      [TASK]: '---\ntags:\n  - task\nisRoutine: true\nroutine_type: daily\nroutine_interval: 1\nroutine_enabled: true\nscheduled_time: "09:00"\n---\n',
    })
    await openTaskChute(page)
    const dialog = page.locator(".modal", { has: page.locator('input[type="time"]') }).last()
    const time = dialog.locator('input[type="time"]')
    const save = dialog.getByRole("button", { name: "Save", exact: true })
    const open = {
      list: () => taskRow(page, TASK).locator(".routine-button").click(),
      screen: async () => {
        await openFromMenu(page, "routine")
        await page.locator(".routine-table__body .routine-table__row").getByRole("button", { name: "Edit" }).click()
      },
    }
    let now = "09:00"
    for (const [from, theirs, mine] of [["list", "11:00", "10:00"], ["screen", "13:00", "12:00"]] as const) {
      await open[from]()
      await expect(time).toHaveValue(now)
      await time.fill(mine)
      const changed = await changeOutside(page, vaultDir, TASK, now, theirs)
      await save.click()
      await expect(stopped(page)).toBeVisible()
      expect(read(vaultDir, TASK)).toBe(changed)
      await expect(time).toHaveValue(mine)
      await closeStopped(page)

      // Not edited here any more: what changed elsewhere stays, and the rest is saved.
      await time.fill(now)
      await dialog.locator('input[type="number"]').first().fill(from === "list" ? "2" : "3")
      await save.click()
      await expect(time).toHaveCount(0)
      expect(read(vaultDir, TASK)).toMatch(new RegExp(`scheduled_time: "?${theirs}"?\\n`))
      expect(read(vaultDir, TASK)).toMatch(from === "list" ? /routine_interval: 2\n/ : /routine_interval: 3\n/)
      now = theirs
    }
  })

  test("an AI task's settings and a task's actions", async ({ obsidian, home }, testInfo) => {
    const { page, vaultDir } = obsidian
    await enableAiTasks(page, writeFakeAgent(home!).cli)
    await showBoard(page, "mixed")
    const today = await todayKey(page)
    await createNotes(page, {
      [TASK]: `---\ntags:\n  - task\ntarget_date: "${today}"\nai_task: true\nai_task_host: claude\nai_task_args:\n  - "--permission-mode"\n  - "auto"\nscheduled_time: "23:30"\ntask_actions:\n  - type: open_url\n    url: https://example.com/a\n---\n## Prompt\n\nReview.\n`,
    })
    await openTaskChute(page)
    const ai = page.locator(".modal", { has: page.locator(".ai-task-prompt-input") })
    const prompt = ai.locator(".ai-task-prompt-input")
    await taskRow(page, TASK).locator(".ai-task-edit-button").click()
    await prompt.fill("Review half.")
    let changed = await changeOutside(page, vaultDir, TASK, "Review.", "Review it all.")
    await ai.getByRole("button", { name: "Save" }).click()
    await expect(stopped(page)).toBeVisible()
    await picture(page, testInfo, "ai-task-stopped")
    expect(read(vaultDir, TASK)).toBe(changed)
    await expect(prompt).toHaveValue("Review half.")
    await closeStopped(page)
    await prompt.fill("Review.")
    await ai.locator('input[type="time"]').fill("23:45")
    await ai.getByRole("button", { name: "Save" }).click()
    await expect(ai).toHaveCount(0)
    expect(read(vaultDir, TASK)).toContain("Review it all.")
    expect(read(vaultDir, TASK)).toMatch(/scheduled_time: "?23:45"?\n/)

    const actions = page.locator(".modal.task-actions-modal")
    await taskRow(page, TASK).locator(".settings-task-button").click()
    await page.locator(".task-settings-tooltip .tooltip-item", { hasText: "Actions" }).click()
    await actions.locator(".task-actions-url").first().fill("https://example.com/mine")
    changed = await changeOutside(page, vaultDir, TASK, "https://example.com/a", "https://example.com/theirs")
    await actions.getByRole("button", { name: "Save" }).click()
    await expect(stopped(page)).toBeVisible()
    expect(read(vaultDir, TASK)).toBe(changed)
    await expect(actions.locator(".task-actions-url").first()).toHaveValue("https://example.com/mine")
  })

  test("the comment of a finished task", async ({ obsidian }, testInfo) => {
    const { page, vaultDir } = obsidian
    const today = await todayKey(page)
    const log = `TaskChute/Logs/${today.slice(0, 7)}-tasks.json`
    await createNotes(page, { [TASK]: `---\ntags:\n  - task\ntarget_date: "${today}"\n---\n` })
    await openTaskChute(page)
    const row = taskRow(page, TASK)
    await row.locator(".play-stop-button").click()
    await expect.poll(() => rowState(row)).toBe("running")
    await row.locator(".play-stop-button").click()
    await expect.poll(() => rowState(row)).toBe("done")
    const dialog = page.locator(".taskchute-comment-modal")
    const comment = dialog.locator(".taskchute-comment-setting textarea")
    const save = dialog.getByRole("button", { name: "Save", exact: true })
    await row.locator(".comment-button").click()
    await comment.fill("Went well")
    await save.click()
    await expect(dialog).toHaveCount(0)
    // Opened again, the list is read from the log.
    await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
    await openTaskChute(page)
    await expect.poll(() => read(vaultDir, log)).toContain("Went well")

    await row.locator(".comment-button").click()
    await expect(comment).toHaveValue("Went well")
    await comment.fill("Went very well")
    fs.writeFileSync(path.join(vaultDir, log), read(vaultDir, log).replace("Went well", "Took too long"))
    await save.click()
    await expect(stopped(page)).toBeVisible()
    await picture(page, testInfo, "comment-stopped")
    await expect(comment).toHaveValue("Went very well")
    expect(read(vaultDir, log)).toContain("Took too long")

    await comment.fill("Went well")
    await dialog.locator(".star-rating").first().locator(".star").nth(3).click()
    await save.click()
    await expect(dialog).toHaveCount(0)
    await row.locator(".comment-button").click()
    await expect(comment).toHaveValue("Took too long")
    await expect(dialog.locator(".star-rating").first()).toHaveAttribute("data-rating", "4")
  })

  test("a Bot's memo and schedule", async ({ obsidian, home }, testInfo) => {
    const { page, vaultDir } = obsidian
    const room = "TaskChute/AI/Bots/Course site"
    await enableAiTasks(page, writeFakeAgent(home!).cli)
    await makeBot(page)
    await botView(page).locator('[data-tab="memo"]').click()
    const memo = botView(page).locator('textarea[data-note="AGENTS.md"]')
    await memo.fill("Only suggest.")
    await memo.blur()
    await expect.poll(() => read(vaultDir, `${room}/AGENTS.md`)).toBe("Only suggest.")
    await memo.fill("Do small things.")
    let changed = await changeOutside(page, vaultDir, `${room}/AGENTS.md`, "Only suggest.", "Ask first.")
    await memo.blur()
    await expect(stopped(page)).toBeVisible()
    await picture(page, testInfo, "memo-stopped")
    expect(read(vaultDir, `${room}/AGENTS.md`)).toBe(changed)
    expect(fs.readdirSync(path.join(vaultDir, room)).filter((name) => name.startsWith("AGENTS"))).toEqual(["AGENTS.md"])
    await botView(page).locator('[data-tab="home"]').click()
    await botView(page).locator('[data-tab="memo"]').click()
    await expect(memo).toHaveValue("Do small things.")
    await botView(page).getByRole("button", { name: "Show the latest" }).click()
    await expect(memo).toHaveValue("Ask first.")
    await closeStopped(page)
    // Typed, stopped, and taken back by hand.
    await memo.fill("Do it all.")
    await changeOutside(page, vaultDir, `${room}/AGENTS.md`, "Ask first.", "Ask twice.")
    await memo.blur()
    await expect(stopped(page)).toBeVisible()
    await memo.fill("Ask first.")
    await memo.blur()
    await expect(memo).toHaveValue("Ask twice.")
    await expect(botView(page).getByRole("button", { name: "Show the latest" })).toHaveCount(0)
    await closeStopped(page)

    await botView(page).locator('[data-tab="home"]').click()
    await botView(page).locator('[data-job="patrol"]').getByRole("button", { name: "More" }).click()
    await page.locator(".menu-item", { hasText: "Edit" }).click()
    const modal = page.locator(".bot-job-modal")
    const todo = modal.getByLabel("What to do")
    const was = await todo.inputValue()
    await todo.fill("Look only at the course.")
    changed = await changeOutside(page, vaultDir, `${room}/schedules/Patrol.md`, was, "Look at the blog.")
    await modal.getByRole("button", { name: "Save" }).click()
    await expect(stopped(page)).toBeVisible()
    expect(read(vaultDir, `${room}/schedules/Patrol.md`)).toBe(changed)
    await expect(todo).toHaveValue("Look only at the course.")
  })
})
