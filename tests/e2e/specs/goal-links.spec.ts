import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, rowState, taskRow, todayKey, writeFakeClaude } from "../helpers/aiTask"

// LEV-421: tasks and projects link to a goal. A task takes its project's
// goal unless it has its own; the row shows which, and the ⚙ menu picks it.

const GOALS = "Goals"
const PROJECTS = "Projects"
const IN_PROJECT = `${TASK_FOLDER}/Write the page.md`
const ALONE = `${TASK_FOLDER}/Walk.md`

async function createNote(page: Page, file: string, lines: string[]): Promise<void> {
  await page.evaluate(
    async ([target, data]) => {
      const vault = window.app.vault as unknown as {
        getAbstractFileByPath(path: string): unknown
        createFolder(path: string): Promise<unknown>
        create(path: string, data: string): Promise<unknown>
      }
      const folder = target.slice(0, target.lastIndexOf("/"))
      if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
      await vault.create(target, data)
    },
    [file, lines.join("\n")] as const,
  )
  await page.waitForFunction((p) => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: unknown } | null } }
    return !!app.metadataCache.getCache(p)?.frontmatter
  }, file)
}

async function frontmatterOf(page: Page, file: string): Promise<Record<string, unknown> | undefined> {
  return page.evaluate((p) => {
    const app = window.app as unknown as {
      metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null }
    }
    return app.metadataCache.getCache(p)?.frontmatter
  }, file)
}

async function setGoals(page: Page, on: boolean): Promise<void> {
  await page.evaluate(
    ([id, enabled, goals, projects]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.goalFeatureEnabled = enabled
      plugin.settings.goalsFolder = goals
      plugin.settings.projectsFolder = projects
      plugin.settings.projectBoardView = "board"
    },
    [PLUGIN_ID, on, GOALS, PROJECTS] as const,
  )
}

async function setUp(page: Page, extra: Record<string, string[]> = {}): Promise<void> {
  await setGoals(page, true)
  await createNote(page, `${GOALS}/Launch the course.md`, ["---", "status: in-progress", "---", ""])
  await createNote(page, `${GOALS}/Get students.md`, ["---", 'parent_goal: "[[Launch the course]]"', "---", ""])
  await createNote(page, `${PROJECTS}/Course site.md`, ["---", "status: in-progress", "---", ""])
  const today = await todayKey(page)
  await createNote(page, IN_PROJECT, ["---", "tags:", "  - task", `target_date: "${today}"`, 'project: "[[Course site]]"', "---", ""])
  await createNote(page, ALONE, ["---", "tags:", "  - task", `target_date: "${today}"`, "---", ""])
  for (const [file, lines] of Object.entries(extra)) await createNote(page, file, lines)
  await page.evaluate(() => {
    const vault = window.app.vault as unknown as { setConfig(key: string, value: unknown): void }
    vault.setConfig("alwaysUpdateLinks", true)
  })
  await openTaskChute(page)
}

const badge = (page: Page, path: string) => taskRow(page, path).locator(".task-goal-badge")

async function openGoalMenu(page: Page, path: string) {
  await taskRow(page, path).locator(".settings-task-button").click()
  return page.locator(".task-settings-tooltip .task-goal-menu-item")
}

test("a project's goal is inherited by its tasks, and a task can pick its own", async ({ obsidian }) => {
  const { page } = obsidian
  await setUp(page)
  await expect(badge(page, IN_PROJECT)).toHaveCount(0)

  // The project picks its goal in the project dialog.
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator('.navigation-nav-item[data-section="projects"]').click()
  const card = page.locator(".project-board-card", { hasText: "Course site" })
  await card.locator(".project-board-card__instructions").click()
  const dialog = page.locator(".modal.project-edit-modal")
  // The goal field: a search box over a folded tree that scrolls.
  const goalField = dialog.locator(".goal-tree-picker")
  await expect(goalField.locator(".goal-tree-picker__current-value")).toHaveText("No goal")
  await expect(goalField.locator(".goal-tree-picker__option", { hasText: "Get students" })).toHaveCount(0)
  await goalField.locator(".taskchute-tree__toggle").first().click()
  await expect(goalField.locator(".goal-tree-picker__option", { hasText: "Get students" })).toBeVisible()
  expect(await goalField.locator(".goal-tree-picker__list").evaluate((el) => getComputedStyle(el).overflowY)).toBe("auto")
  await goalField.locator(".goal-tree-picker__search").fill("students")
  await expect(goalField.locator(".goal-tree-picker__option")).toHaveText(["Launch the course ›Get students"])
  await goalField.locator(".goal-tree-picker__search").fill("")
  await goalField.locator(".goal-tree-picker__option", { hasText: "Launch the course" }).first().click()
  await expect(goalField.locator(".goal-tree-picker__current-value")).toHaveText("Launch the course")
  await dialog.getByRole("button", { name: "Save" }).click()
  await expect.poll(async () => (await frontmatterOf(page, `${PROJECTS}/Course site.md`))?.["goal"]).toBe(
    "[[Launch the course]]",
  )

  // Its task inherits it, and says so.
  await openTaskChute(page)
  await expect(badge(page, IN_PROJECT)).toHaveAttribute("title", 'Goal: Launch the course (from the project "Course site")')
  await expect(badge(page, ALONE)).toHaveCount(0)
  const item = await openGoalMenu(page, IN_PROJECT)
  await expect(item).toHaveText("🎯 Goal: Launch the course (from project)")

  // Picking a goal of its own overrides the project's.
  await item.click()
  const picker = page.locator(".taskchute-goal-picker")
  await expect(picker.locator(".prompt-input")).toHaveAttribute("placeholder", /inherited from the project "Course site"/)
  await picker.locator(".suggestion-item", { hasText: "Get students" }).click()
  await expect.poll(async () => (await frontmatterOf(page, IN_PROJECT))?.["goal"]).toBe("[[Get students]]")
  await expect(badge(page, IN_PROJECT)).toHaveAttribute("title", "Goal: Get students")

  // Removing it goes back to the project's goal.
  await (await openGoalMenu(page, IN_PROJECT)).click()
  await picker.locator(".suggestion-item", { hasText: "Remove this task's own goal" }).click()
  await expect.poll(async () => (await frontmatterOf(page, IN_PROJECT))?.["goal"]).toBeUndefined()
  await expect(badge(page, IN_PROJECT)).toHaveAttribute("title", /from the project "Course site"/)

  // A task with no project: "Set goal".
  await expect(await openGoalMenu(page, ALONE)).toHaveText("🎯 Set goal")
  await page.keyboard.press("Escape")

  // Renaming the goal keeps the project's link.
  await page.evaluate(async ([from, to]) => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(path: string): unknown }
      fileManager: { renameFile(file: unknown, path: string): Promise<void> }
    }
    await app.fileManager.renameFile(app.vault.getAbstractFileByPath(from), to)
  }, [`${GOALS}/Launch the course.md`, `${GOALS}/Launch the December course.md`] as const)
  await expect
    .poll(async () => (await frontmatterOf(page, `${PROJECTS}/Course site.md`))?.["goal"])
    .toBe("[[Launch the December course]]")
})

test("with goals off, no goal menu or mark shows", async ({ obsidian }) => {
  const { page } = obsidian
  await setUp(page, {
    [`${TASK_FOLDER}/Linked.md`]: [
      "---",
      "tags:",
      "  - task",
      `target_date: "${await todayKey(page)}"`,
      'goal: "[[Get students]]"',
      "---",
      "",
    ],
  })
  await expect(badge(page, `${TASK_FOLDER}/Linked.md`)).toHaveCount(1)
  await setGoals(page, false)
  await page.evaluate(() => {
    const leaf = window.app.workspace.getLeavesOfType("taskchute-view")[0] as { view: { renderTaskList(): void } }
    leaf.view.renderTaskList()
  })
  await expect(badge(page, `${TASK_FOLDER}/Linked.md`)).toHaveCount(0)
  await taskRow(page, `${TASK_FOLDER}/Linked.md`).locator(".settings-task-button").click()
  await expect(page.locator(".task-settings-tooltip .task-goal-menu-item")).toHaveCount(0)
  expect(await frontmatterOf(page, `${TASK_FOLDER}/Linked.md`)).toMatchObject({ goal: "[[Get students]]" })
})

test("a task's goal can be picked in the phone layout", async ({ obsidian }) => {
  const { page } = obsidian
  await page.evaluate(() => {
    ;(window.app as unknown as { emulateMobile(on: boolean): void }).emulateMobile(true)
  })
  await page.waitForFunction(() => document.body.classList.contains("is-mobile"))
  // Switching layouts reloads the plugins; wait until ours is back.
  await page.waitForFunction(
    (id) => !!(window.app.plugins.plugins[id] as { settings?: unknown } | undefined)?.settings,
    PLUGIN_ID,
  )
  await setUp(page)
  await (await openGoalMenu(page, ALONE)).click()
  await page.locator(".taskchute-goal-picker .suggestion-item", { hasText: "Get students" }).click()
  await expect.poll(async () => (await frontmatterOf(page, ALONE))?.["goal"]).toBe("[[Get students]]")
})

test("a new AI task picks its goal, then one of that goal's projects, from rows (plan C)", async ({ obsidian }, testInfo) => {
  const { page } = obsidian
  await enableAiTasks(page, writeFakeClaude(testInfo.outputPath("bin"), "finishes-on-its-own"))
  await setUp(page, {
    [`${PROJECTS}/Ad campaign.md`]: ["---", "status: todo", 'goal: "[[Get students]]"', "---", ""],
  })
  await page.locator(".taskchute-view-root .add-task-button").click()
  const modal = page.locator(".modal-container").filter({ has: page.locator("form") })
  await modal.locator("input").first().fill("Draft the sign-up mail")
  await modal.locator('.task-type-option[data-task-type="ai"]').click()

  // A row per kind; the project row waits for a goal.
  const goalRow = modal.locator(".ai-task-link-row--goal")
  const projectRow = modal.locator(".ai-task-link-row--project")
  await expect(goalRow).toContainText("Goal")
  const goalInput = goalRow.locator(".ai-task-link-row__input")
  await expect(goalInput).toHaveValue("")
  await expect(projectRow).toBeHidden()

  // Focusing the box lists every goal in Obsidian's dropdown — no second modal.
  await goalInput.click()
  const dropdown = page.locator(".suggestion-container")
  await expect(dropdown).toBeVisible()
  await expect(dropdown.locator(".ai-task-link-suggest__item")).toHaveCount(2)
  // As wide as the row's box, and right under it.
  const box = await goalRow.boundingBox()
  const list = await dropdown.boundingBox()
  expect(Math.abs((list?.width ?? 0) - (box?.width ?? -99))).toBeLessThanOrEqual(2)
  expect(Math.abs((list?.x ?? 0) - (box?.x ?? -99))).toBeLessThanOrEqual(2)
  expect(Math.abs((list?.y ?? 0) - ((box?.y ?? 0) + (box?.height ?? 0)))).toBeLessThanOrEqual(4)
  await expect(page.locator(".modal")).toHaveCount(1)
  // Escape closes only the dropdown.
  await page.keyboard.press("Escape")
  await expect(dropdown).toHaveCount(0)
  await expect(modal).toBeVisible()

  // Typing narrows; a candidate shows its parents and its state.
  await goalInput.fill("students")
  const candidate = dropdown.locator(".ai-task-link-suggest__item", { hasText: "Get students" })
  await expect(dropdown.locator(".ai-task-link-suggest__item")).toHaveCount(1)
  await expect(candidate.locator(".ai-task-link-suggest__context")).toHaveText("Launch the course ›")
  // Still lined up with the row after the list changed.
  const narrowed = await dropdown.boundingBox()
  expect(Math.abs((narrowed?.width ?? 0) - (box?.width ?? -99))).toBeLessThanOrEqual(2)
  expect(Math.abs((narrowed?.x ?? 0) - (box?.x ?? -99))).toBeLessThanOrEqual(2)
  await candidate.click()
  await expect(dropdown).toHaveCount(0)
  await expect(goalInput).toHaveValue("Get students")
  // Only what picking needs: no status, due date or contents next to it.
  await expect(modal.locator(".ai-task-link-row__details")).toHaveCount(0)

  // × empties the box; leaving it empty unpicks the goal.
  await goalRow.locator(".ai-task-link-row__clear").click()
  await expect(goalInput).toHaveValue("")
  await expect(projectRow).toBeHidden()
  await goalInput.fill("students")
  await dropdown.locator(".ai-task-link-suggest__item", { hasText: "Get students" }).click()

  // Only this goal's projects are offered.
  await expect(projectRow).toBeVisible()
  await projectRow.locator(".ai-task-link-row__input").click()
  await expect(dropdown.locator(".ai-task-link-suggest__name")).toHaveText(["📁 Ad campaign"])
  await dropdown.locator(".ai-task-link-suggest__item", { hasText: "Ad campaign" }).click()
  await expect(projectRow.locator(".ai-task-link-row__input")).toHaveValue("Ad campaign")

  await modal.locator("form").evaluate((form: HTMLFormElement) => form.requestSubmit())
  await expect(modal).toHaveCount(0)

  // The project carries the goal, so the task inherits it rather than holding its own.
  const created = `${TASK_FOLDER}/Draft the sign-up mail.md`
  await expect.poll(async () => (await frontmatterOf(page, created))?.["project"]).toBe("[[Ad campaign]]")
  expect((await frontmatterOf(page, created))?.["goal"]).toBeUndefined()
  await expect(badge(page, created)).toHaveAttribute("title", 'Goal: Get students (from the project "Ad campaign")')
})

test("a goal alone is written to the task, and changing the goal clears the project", async ({ obsidian }, testInfo) => {
  const { page } = obsidian
  await enableAiTasks(page, writeFakeClaude(testInfo.outputPath("bin"), "finishes-on-its-own"))
  await setUp(page, {
    [`${PROJECTS}/Ad campaign.md`]: ["---", "status: todo", 'goal: "[[Get students]]"', "---", ""],
  })
  await page.locator(".taskchute-view-root .add-task-button").click()
  const modal = page.locator(".modal-container").filter({ has: page.locator("form") })
  await modal.locator("input").first().fill("Plan the course")
  await modal.locator('.task-type-option[data-task-type="ai"]').click()
  const dropdown = page.locator(".suggestion-container")
  const pick = async (row: string, name: string) => {
    const input = modal.locator(`.ai-task-link-row--${row} .ai-task-link-row__input`)
    await input.click()
    await input.fill("")
    // By the name itself: a child's context also holds its parent's name.
    await dropdown
      .locator(".ai-task-link-suggest__item")
      .filter({ has: page.locator(".ai-task-link-suggest__name", { hasText: new RegExp(`^\\S+ ${name}$`) }) })
      .click()
    await expect(dropdown).toHaveCount(0)
  }
  await pick("goal", "Get students")
  await pick("project", "Ad campaign")
  // A goal higher up: its projects include those under it, and the project picked before is cleared.
  await pick("goal", "Launch the course")
  await expect(modal.locator(".ai-task-link-row--project .ai-task-link-row__input")).toHaveValue("")
  await modal.locator("form").evaluate((form: HTMLFormElement) => form.requestSubmit())
  await expect(modal).toHaveCount(0)

  const created = `${TASK_FOLDER}/Plan the course.md`
  await expect.poll(async () => (await frontmatterOf(page, created))?.["goal"]).toBe("[[Launch the course]]")
  expect((await frontmatterOf(page, created))?.["project"]).toBeUndefined()
})

test("the add-task dialog has no goal or project row while goals are off", async ({ obsidian }, testInfo) => {
  const { page } = obsidian
  await enableAiTasks(page, writeFakeClaude(testInfo.outputPath("bin"), "finishes-on-its-own"))
  await setGoals(page, false)
  await openTaskChute(page)
  await page.locator(".taskchute-view-root .add-task-button").click()
  const modal = page.locator(".modal-container")
  await modal.locator('.task-type-option[data-task-type="ai"]').click()
  await expect(modal.locator(".ai-task-prompt-input")).toBeVisible()
  await expect(modal.locator(".ai-task-link-row--goal")).toHaveCount(0)
  await expect(modal.locator(".ai-task-link-row--project")).toHaveCount(0)
})

test("LEV-396: from the AI list, + opens a new task as an AI task; from the mixed list, as a human task", async ({ obsidian }, testInfo) => {
  const { page } = obsidian
  await enableAiTasks(page, writeFakeClaude(testInfo.outputPath("bin"), "finishes-on-its-own"))
  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  const modal = page.locator(".modal-container")
  for (const [segment, expected] of [["ai", "ai"], ["mixed", "human"], ["human", "human"]] as const) {
    await view.locator(`.ai-board-view-switch__segment[data-view="${segment}"]`).click()
    await view.locator(".add-task-button").click()
    await expect(modal.locator(`.task-type-option[data-task-type="${expected}"]`)).toHaveClass(/is-selected/)
    await expect(modal.locator(".ai-task-prompt-input")).toBeVisible({ visible: expected === "ai" })
    await page.keyboard.press("Escape")
    await expect(modal).toHaveCount(0)
  }
})

test("the goal picker creates a goal from the typed name and links it, even with no goals yet", async ({ obsidian }) => {
  const { page } = obsidian
  await setGoals(page, true)
  const today = await todayKey(page)
  await createNote(page, ALONE, ["---", "tags:", "  - task", `target_date: "${today}"`, "---", ""])
  await openTaskChute(page)

  await (await openGoalMenu(page, ALONE)).click()
  const picker = page.locator(".taskchute-goal-picker")
  await expect(picker.locator(".suggestion-empty")).toHaveText("No goals yet. Type a name to create one and link it.")
  await picker.locator(".prompt-input").fill("Walk every day")
  const create = picker.locator(".taskchute-goal-picker__create")
  await expect(create).toHaveText('+ Create the goal "Walk every day" and link it')
  await create.click()

  await expect.poll(async () => (await frontmatterOf(page, ALONE))?.["goal"]).toBe("[[Walk every day]]")
  await expect.poll(async () => (await frontmatterOf(page, `${GOALS}/Walk every day.md`))?.["status"]).toBe("todo")
  await expect(badge(page, ALONE)).toHaveAttribute("title", "Goal: Walk every day")

  // A name that is already a goal is chosen, not created again.
  await (await openGoalMenu(page, ALONE)).click()
  await picker.locator(".prompt-input").fill("Walk every day")
  await expect(picker.locator(".taskchute-goal-picker__create")).toHaveCount(0)
  await expect(picker.locator(".suggestion-item", { hasText: "Walk every day" })).toHaveCount(1)
})

test("pressing the 🎯 on a row opens the same goal picker as the ⚙ menu", async ({ obsidian }) => {
  const { page } = obsidian
  await setUp(page)
  await expect(badge(page, IN_PROJECT)).toHaveCount(0)
  // Give the task a goal first, then press its 🎯.
  await (await openGoalMenu(page, ALONE)).click()
  const picker = page.locator(".taskchute-goal-picker")
  await picker.locator(".suggestion-item", { hasText: "Launch the course" }).click()
  await expect(badge(page, ALONE)).toHaveAttribute("title", "Goal: Launch the course")

  await badge(page, ALONE).click()
  await expect(picker).toBeVisible()
  await expect(picker.locator(".prompt-input")).toHaveAttribute("placeholder", 'Find a goal for "Walk"')
  await picker.locator(".suggestion-item", { hasText: "Get students" }).click()
  await expect.poll(async () => (await frontmatterOf(page, ALONE))?.["goal"]).toBe("[[Get students]]")
  // The press opened the picker only; the task did not start.
  expect(await rowState(taskRow(page, ALONE))).toBe("idle")
})
