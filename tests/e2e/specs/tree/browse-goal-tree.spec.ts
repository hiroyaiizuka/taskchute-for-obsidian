import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, todayKey } from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { closeMenu } from "../../helpers/menu"
import { parentGoalInput, parentGoalNames, pickParentGoal } from "../../helpers/goalField"
import { menuRow, startFromAiMenu } from "../../helpers/aiLaunchMenu"

// LEV-426: the goal tree — from the top-level goals down to today's tasks on
// one screen, opened from the TaskChute menu (only while goals are on).

const GOALS = "Goals"
const PROJECTS = "Projects"

async function createNotes(page: Page, notes: Record<string, string[]>): Promise<void> {
  await page.evaluate(async (entries) => {
    const vault = window.app.vault as unknown as {
      getAbstractFileByPath(path: string): unknown
      createFolder(path: string): Promise<unknown>
      create(path: string, data: string): Promise<unknown>
    }
    for (const [target, lines] of entries) {
      const folder = target.slice(0, target.lastIndexOf("/"))
      if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
      await vault.create(target, lines.join("\n"))
    }
  }, Object.entries(notes))
  await page.waitForFunction((paths) => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: unknown } | null } }
    return paths.every((p) => !!app.metadataCache.getCache(p)?.frontmatter)
  }, Object.keys(notes))
}

async function setGoals(page: Page, on: boolean): Promise<void> {
  await page.evaluate(
    ([id, enabled, goals, projects]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.goalFeatureEnabled = enabled
      plugin.settings.goalsFolder = goals
      plugin.settings.projectsFolder = projects
      // These checks see the whole tree, done rows included (LEV-495 opens on "Current").
      plugin.settings.goalTreeFilter = { states: ["todo", "in-progress", "done"], due: [], kind: [] }
    },
    [PLUGIN_ID, on, GOALS, PROJECTS] as const,
  )
}

async function navSections(page: Page): Promise<string[]> {
  return page
    .locator(".taskchute-view-root .navigation-nav-item")
    .evaluateAll((items) => items.map((item) => item.getAttribute("data-section") ?? ""))
}

/** The tree's icon at the top right (LEV-507): the tree, under the name "Tree". */
async function openGoalsFromMenu(page: Page): Promise<void> {
  const view = page.locator(".taskchute-view-root")
  await view.locator('.taskchute-screen-buttons [data-screen="tree"]').click()
  await expect(page.locator(".goal-tree-view")).toBeVisible()
  await expect(page.locator(".goal-tree-view__title")).toHaveText("Tree")
}

test("the menu and the way to the tree follow the setting at once", async ({ obsidian }) => {
  const { page } = obsidian
  await page.evaluate((id) => {
    ;(window.app.plugins.plugins[id] as { settings: Record<string, unknown> }).settings.recipeFeatureEnabled = true
  }, PLUGIN_ID)
  await openTaskChute(page)
  expect(await navSections(page)).toEqual(["today", "routine", "review", "log", "projects", "recipes", "settings"])

  // Turned on in the settings window, the open menu gains Goals.
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  const opened = page.context().waitForEvent("page")
  await view.locator('.navigation-nav-item[data-section="settings"]').click()
  const settings = await opened
  await settings.waitForLoadState()
  const toggle = settings.locator(".setting-item", { hasText: "Enable goal feature" }).locator(".checkbox-container")
  await toggle.scrollIntoViewIfNeeded()
  await toggle.click()
  await expect.poll(() => navSections(page)).toEqual(["today", "routine", "review", "log", "goals", "projects", "recipes", "settings"])
  const tree = view.locator('.taskchute-screen-buttons [data-screen="tree"]')
  await expect(tree).toBeVisible()
  await toggle.click()
  await expect.poll(() => navSections(page)).not.toContain("goals")
  await expect(tree).toHaveCount(0)
  await settings.close()
})

test("the tree leads from the top goal to its projects and today's tasks, with counts", async ({ obsidian }) => {
  const { page } = obsidian
  await setGoals(page, true)
  const today = await todayKey(page)
  await createNotes(page, {
    [`${GOALS}/Launch the course.md`]: ["---", "status: in-progress", "due: 2026-12-23", "---", ""],
    [`${GOALS}/Get students.md`]: ["---", 'parent_goal: "[[Launch the course]]"', "status: todo", "---", ""],
    [`${PROJECTS}/Project - Course site.md`]: ["---", "status: in-progress", 'goal: "[[Get students]]"', "---", ""],
    [`${TASK_FOLDER}/Sign-up form.md`]: ["---", "tags:", "  - task", `target_date: "${today}"`, 'project: "[[Project - Course site]]"', "---", ""],
    [`${TASK_FOLDER}/Write lesson 1.md`]: ["---", "tags:", "  - task", 'target_date: "2020-01-06"', 'goal: "[[Launch the course]]"', "---", ""],
  })
  await openTaskChute(page)
  await openGoalsFromMenu(page)

  const tree = page.locator(".goal-tree")
  const launch = tree.locator('.goal-tree__item[data-goal-path="Goals/Launch the course.md"]').first()
  const launchRow = launch.locator(":scope > .goal-tree__row")
  await expect(launchRow).toContainText("Launch the course")
  // A goal carries no state of its own: only the name and the due date (no counts or time).
  await expect(launchRow.locator(".goal-tree__status")).toHaveCount(0)
  const due = launchRow.locator(".goal-tree__due")
  await expect(due).toHaveAttribute("title", "2026-12-23")
  await expect(due).toHaveText(/^Due (2026\/)?12\/23$/)
  await expect(launchRow).not.toContainText("📁")
  await expect(launchRow).not.toContainText("⏱")

  // The child goal is closed at first; opening it shows the project and today's task.
  const students = launch.locator('.goal-tree__item[data-goal-path="Goals/Get students.md"]')
  await expect(students.locator(".goal-tree__row--project")).toHaveCount(0)
  await students.locator(":scope > .goal-tree__row .goal-tree__toggle").click()
  const projectRow = students.locator(".goal-tree__row--project")
  // Shown without the project title prefix ("Project - "), as on the project board.
  await expect(projectRow.locator(".goal-tree__name")).toHaveText("📁 Course site")
  await expect(projectRow).toContainText("In progress")
  // A project is closed at first, with how many tasks it has; opened, it lists them.
  await expect(projectRow.locator(".goal-tree__count")).toHaveText("Tasks 1")
  await expect(students.locator(".goal-tree__row--task")).toHaveCount(0)
  await projectRow.locator(".goal-tree__toggle").click()
  await expect(projectRow.locator(".goal-tree__count")).toHaveCount(0)
  const task = students.locator(".goal-tree__row--task")
  await expect(task).toContainText("Sign-up form")
  await expect(task).toContainText("☀ Today")
  // "☀" says whether it is on today's list.
  const sun = task.locator(".goal-tree__today-button")
  await expect(sun).toHaveAttribute("aria-pressed", "true")
  await expect(sun).toHaveAttribute("title", "Take off today")

  // The project's "AI ▾" and the task's, like a goal's: Advance and Brainstorm.
  await projectRow.locator(".goal-tree__ai").click()
  await expect(page.locator(".menu .menu-item")).toHaveText([/Advance with AI/, /Brainstorm with AI/])
  await closeMenu(page)
  await task.locator(".goal-tree__ai").click()
  await expect(page.locator(".menu .menu-item")).toHaveText([/Advance with AI/, /Brainstorm with AI/])
  await closeMenu(page)

  // "☀" on a task that is not on today's list puts it there.
  const lesson = tree.locator(".goal-tree__row--task", { hasText: "Write lesson 1" })
  const lessonSun = lesson.locator(".goal-tree__today-button")
  await expect(lessonSun).toHaveAttribute("title", "Put on today")
  await lessonSun.click()
  await expect
    .poll(() => fs.readFileSync(path.join(obsidian.vaultDir, TASK_FOLDER, "Write lesson 1.md"), "utf8"))
    .toMatch(new RegExp(`target_date: "?${today}"?`))
  // Pressed again, it comes off today's list.
  await expect(lessonSun).toHaveAttribute("aria-pressed", "true")
  await lessonSun.click()
  await expect(lessonSun).toHaveAttribute("aria-pressed", "false")
  expect(fs.readFileSync(path.join(obsidian.vaultDir, TASK_FOLDER, "Write lesson 1.md"), "utf8")).not.toContain(today)

  // ⋯ → Edit: the day (☀ Today / No date / Pick a date) and the state, set by hand.
  await task.click({ button: "right" })
  await page.locator(".menu .menu-item", { hasText: "Edit" }).click()
  const edit = page.locator(".modal.task-edit-modal")
  await expect(edit.locator(".task-edit-date__choice--today")).toHaveClass(/is-active/)
  await edit.locator(".task-edit-date__choice--date").click()
  // A day that is never today, so the row loses its "☀ Today" whatever day this runs.
  const picked = today === "2026-12-20" ? "2026-12-21" : "2026-12-20"
  await edit.locator(".task-edit-date__input").fill(picked)
  await edit.locator(".task-edit-status").selectOption("done")
  await edit.getByRole("button", { name: "Save" }).click()
  await expect(edit).toHaveCount(0)
  await expect
    .poll(() => fs.readFileSync(path.join(obsidian.vaultDir, TASK_FOLDER, "Sign-up form.md"), "utf8"))
    .toMatch(new RegExp(`target_date: "?${picked}"?`))
  expect(fs.readFileSync(path.join(obsidian.vaultDir, TASK_FOLDER, "Sign-up form.md"), "utf8")).toContain("status: done")
  await expect(task).not.toContainText("☀ Today")
  await expect(task.locator(".goal-tree__status")).toHaveText("Done")

  // A row opens its note.
  await task.locator(".goal-tree__name").click()
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window.app.workspace as unknown as { getActiveFile(): { path: string } | null }).getActiveFile()?.path ?? "",
      ),
    )
    .toBe(`${TASK_FOLDER}/Sign-up form.md`)
})

// Basic operations are on screen; the palette's "Change parent goal" is a shortcut.
test("a goal row's ⋯ and right-click edit its parent, due date and projects", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await setGoals(page, true)
  await createNotes(page, {
    [`${GOALS}/Launch the course.md`]: ["---", "status: in-progress", "---", ""],
    [`${GOALS}/Get students.md`]: ["---", 'parent_goal: "[[Launch the course]]"', "status: todo", "---", ""],
    [`${GOALS}/Write ads.md`]: ["---", "status: todo", "due: 2026-12-10", "---", ""],
    [`${PROJECTS}/Course site.md`]: ["---", "status: todo", "---", ""],
    [`${PROJECTS}/Old site.md`]: ["---", "status: todo", 'goal: "[[Get students]]"', "---", ""],
  })
  await openTaskChute(page)
  await openGoalsFromMenu(page)
  const tree = page.locator(".goal-tree")
  const item = (name: string) => tree.locator(`.goal-tree__item[data-goal-path="Goals/${name}.md"]`).first()
  const read = (name: string) => fs.readFileSync(path.join(vaultDir, GOALS, `${name}.md`), "utf8")

  // Plan C: "⋯" holds the goal screen (LEV-507), Edit and Delete (the name opens the note); Edit is parent, due date and projects.
  const adsRow = item("Write ads").locator(":scope > .goal-tree__row")
  await adsRow.locator(".goal-tree__more").click()
  await expect(page.locator(".menu .menu-item")).toHaveText(["Goal details", "Edit", "Delete"])
  await page.locator(".menu .menu-item", { hasText: "Edit" }).click()
  const modal = page.locator(".modal.goal-form-modal")
  await expect(modal.locator(".modal-title")).toHaveText('Edit "Write ads"')
  await expect(modal.locator(".goal-form-due")).toHaveValue("2026-12-10")
  // A goal cannot sit under itself.
  expect(await parentGoalNames(page, modal)).toEqual(["Get students", "Launch the course"])
  await pickParentGoal(page, modal, "Get students")
  // A goal has no state to set.
  await expect(modal.locator(".goal-form-status")).toHaveCount(0)
  await modal.locator(".goal-form-due").fill("2026-12-12")
  await modal.getByRole("button", { name: "Save" }).click()
  await expect(modal).toHaveCount(0)
  await expect.poll(() => read("Write ads")).toContain('parent_goal: "[[Get students]]"')
  expect(read("Write ads")).toContain("status: todo")
  expect(read("Write ads")).toContain("due: 2026-12-12")

  // The tree follows: the goal now sits under "Get students".
  const students = item("Get students")
  await students.locator(":scope > .goal-tree__row .goal-tree__toggle").click()
  const moved = students.locator('.goal-tree__item[data-goal-path="Goals/Write ads.md"]')
  await expect(moved.locator(":scope > .goal-tree__row")).toContainText("Write ads")

  // Right-click offers the same menu; it cannot pick a goal below itself.
  await item("Launch the course").locator(":scope > .goal-tree__row").click({ button: "right" })
  await expect(page.locator(".menu .menu-item")).toHaveText(["Goal details", "Edit", "Delete"])
  await page.locator(".menu .menu-item", { hasText: "Edit" }).click()
  await expect(modal.locator(".modal-title")).toHaveText('Edit "Launch the course"')
  await parentGoalInput(modal).click()
  await expect(page.locator(".suggestion-container .ai-task-link-suggest__item")).toHaveText(["No goals yet"])
  await page.keyboard.press("Escape")
  // Projects: found by name (with the goal one sits under now), chosen above the field with ×.
  const search = modal.locator(".ai-task-link-row--goal-project .ai-task-link-row__input")
  await search.click()
  const suggestions = page.locator(".ai-task-link-suggest .suggestion-item")
  await expect(suggestions).toHaveText([/Course site/, /Get students.*Old site/])
  await suggestions.filter({ hasText: "Course site" }).click()
  await expect(modal.locator(".goal-form-projects__item")).toHaveText([/Course site/])
  // A name no project has: made as a new project and linked on save.
  await search.click()
  await search.fill("Ads")
  await page.locator(".ai-task-link-suggest .suggestion-item.is-create").click()
  await expect(modal.locator(".goal-form-projects__item")).toHaveText([/Course site/, /Ads.*New/])
  await modal.getByRole("button", { name: "Save" }).click()
  await expect
    .poll(() => fs.readFileSync(path.join(vaultDir, PROJECTS, "Course site.md"), "utf8"))
    .toContain('goal: "[[Launch the course]]"')
  await expect
    .poll(() => fs.existsSync(path.join(vaultDir, PROJECTS, "Project - Ads.md")) && fs.readFileSync(path.join(vaultDir, PROJECTS, "Project - Ads.md"), "utf8"))
    .toContain('goal: "[[Launch the course]]"')
  expect(read("Launch the course")).toContain("status: in-progress")
  // It shows up under the goal.
  await expect(item("Launch the course").locator(".goal-tree__row--project", { hasText: "Course site" })).toBeVisible()
})

test("dragging a goal's row reorders it, or moves it under another goal", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await setGoals(page, true)
  await createNotes(page, {
    [`${GOALS}/Alpha.md`]: ["---", "status: todo", "---", ""],
    [`${GOALS}/Bravo.md`]: ["---", "status: todo", "---", ""],
    [`${GOALS}/Charlie.md`]: ["---", "status: todo", "---", ""],
  })
  await openTaskChute(page)
  await openGoalsFromMenu(page)
  const tree = page.locator(".goal-tree")
  const row = (name: string) =>
    tree.locator(`.goal-tree__item[data-goal-path="Goals/${name}.md"]`).first().locator(":scope > .goal-tree__row")
  const topLevel = () =>
    tree.locator(":scope > .goal-tree__item").evaluateAll((items) => items.map((item) => item.getAttribute("data-goal-path")))
  const read = (name: string) => fs.readFileSync(path.join(vaultDir, GOALS, `${name}.md`), "utf8")
  const line = page.locator(".goal-tree__drop-line")
  const framed = page.locator(".goal-tree__row.is-drop-inside")
  const drag = async (name: string, onto: string, at: number, allowed = true) => {
    // With a mouse the row itself drags; the grip (for a finger) is not there even on hover.
    await row(name).hover()
    await expect(row(name).locator(".goal-tree__grip")).toBeHidden()
    const from = (await row(name).locator(".goal-tree__name").boundingBox())!
    const to = (await row(onto).boundingBox())!
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(to.x + to.width / 2, to.y + to.height * at, { steps: 12 })
    // While held: a line where it lands, or a frame around the new parent; never both, and no copy of the row.
    // A place it cannot go shows neither.
    const inside = at > 0.25 && at < 0.75
    await expect(line).toBeVisible({ visible: allowed && !inside })
    await expect(framed).toHaveCount(allowed && inside ? 1 : 0)
    await expect(page.locator(".goal-tree__ghost")).toHaveCount(0)
    if (allowed && !inside) {
      const box = (await line.boundingBox())!
      expect(Math.abs(box.y - (at < 0.5 ? to.y : to.y + to.height))).toBeLessThan(4)
    }
    await page.mouse.up()
    await expect(line).toHaveCount(0)
  }
  expect(await topLevel()).toEqual(["Goals/Alpha.md", "Goals/Bravo.md", "Goals/Charlie.md"])

  // The bottom edge of a row: right after it.
  await drag("Alpha", "Charlie", 0.9)
  await expect.poll(topLevel).toEqual(["Goals/Bravo.md", "Goals/Charlie.md", "Goals/Alpha.md"])
  expect(read("Alpha")).toContain("order: 3")
  expect(read("Bravo")).toContain("order: 1")
  // Letting go is not a click: the dragged goal's note does not open.
  const openNotes = () =>
    page.evaluate(() =>
      (window as unknown as { app: { workspace: { getLeavesOfType: (t: string) => unknown[] } } }).app.workspace.getLeavesOfType("markdown").length,
    )
  await page.waitForTimeout(300)
  expect(await openNotes()).toBe(0)

  // The room above a goal is before it.
  await drag("Alpha", "Bravo", -0.2)
  await expect.poll(topLevel).toEqual(["Goals/Alpha.md", "Goals/Bravo.md", "Goals/Charlie.md"])
  await drag("Alpha", "Charlie", 0.9)
  await expect.poll(topLevel).toEqual(["Goals/Bravo.md", "Goals/Charlie.md", "Goals/Alpha.md"])

  // The middle of a row: under it, and it opens to show the goal.
  await drag("Charlie", "Bravo", 0.5)
  await expect.poll(() => read("Charlie")).toContain('parent_goal: "[[Bravo]]"')
  await expect(tree.locator('.goal-tree__item[data-goal-path="Goals/Bravo.md"] .goal-tree__item[data-goal-path="Goals/Charlie.md"]')).toBeVisible()
  await expect.poll(topLevel).toEqual(["Goals/Bravo.md", "Goals/Alpha.md"])

  // A goal cannot go under one below it: nothing changes.
  await drag("Bravo", "Charlie", 0.5, false)
  await page.waitForTimeout(500)
  expect(read("Bravo")).not.toContain("parent_goal")

  // A plain click on the name still opens the goal's note.
  await row("Alpha").locator(".goal-tree__name").click()
  await expect.poll(openNotes).toBe(1)
})

test("a goal row's + creates a goal right under it, at once", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await setGoals(page, true)
  await createNotes(page, {
    [`${GOALS}/Launch the course.md`]: ["---", "status: in-progress", "---", ""],
    [`${GOALS}/Get students.md`]: ["---", 'parent_goal: "[[Launch the course]]"', "status: todo", "---", ""],
  })
  await openTaskChute(page)
  await openGoalsFromMenu(page)
  const tree = page.locator(".goal-tree")
  const item = (name: string) => tree.locator(`.goal-tree__item[data-goal-path="Goals/${name}.md"]`).first()
  const students = item("Get students")
  const modal = page.locator(".modal.goal-form-modal")

  // Plan C: "+" opens the dialog straight away, with that goal as the parent; no menu.
  const studentsRow = students.locator(":scope > .goal-tree__row")
  await studentsRow.hover()
  await studentsRow.locator(".goal-tree__add-child").click()
  await expect(page.locator(".menu")).toHaveCount(0)
  await expect(modal.locator(".modal-title")).toHaveText("Create goal")
  await expect(parentGoalInput(modal)).toHaveValue("Get students")
  await expect(modal.locator(".goal-form-name")).toBeFocused()
  await modal.locator(".goal-form-name").fill("Write ads")
  await modal.getByRole("button", { name: "Create" }).click()
  await expect(modal).toHaveCount(0)
  await expect
    .poll(() => fs.existsSync(path.join(vaultDir, GOALS, "Goal - Write ads.md")) && fs.readFileSync(path.join(vaultDir, GOALS, "Goal - Write ads.md"), "utf8"))
    .toContain('parent_goal: "[[Get students]]"')
  // The parent opens to show it; the tree stays on screen.
  await expect(students.locator('.goal-tree__item[data-goal-path="Goals/Goal - Write ads.md"]')).toBeVisible()
  await expect(page.locator(".goal-tree-view")).toBeVisible()

  // The header's "Create goal" is one plain button too: no "with AI".
  await page.locator(".goal-tree-view__create").click()
  await expect(page.locator(".menu")).toHaveCount(0)
  await expect(modal.locator(".modal-title")).toHaveText("Create goal")
  await expect(parentGoalInput(modal)).toHaveValue("")
  await page.keyboard.press("Escape")
})

test("a goal row's buttons are always there, not only under the mouse", async ({ obsidian }) => {
  const { page } = obsidian
  await setGoals(page, true)
  await createNotes(page, {
    [`${GOALS}/Alpha.md`]: ["---", "status: todo", "---", ""],
    [`${GOALS}/Bravo.md`]: ["---", "status: todo", "---", ""],
  })
  await openTaskChute(page)
  await openGoalsFromMenu(page)
  const row = (name: string) =>
    page.locator(`.goal-tree__item[data-goal-path="Goals/${name}.md"]`).first().locator(":scope > .goal-tree__row")
  await row("Alpha").hover()
  for (const button of [".goal-tree__ai", ".goal-tree__add-child", ".goal-tree__more"]) {
    await expect(row("Alpha").locator(button)).toBeVisible()
    await expect(row("Bravo").locator(button)).toBeVisible()
  }
  // AI ▾, +, ⋯ ▾ in that order; no pencil.
  await expect(row("Alpha").locator(".goal-tree__actions > button")).toHaveCount(3)
  await expect(row("Alpha").locator(".goal-tree__edit")).toHaveCount(0)
  await expect(row("Alpha").locator(".goal-tree__ai")).toContainText("AI")
})

test("deleting a goal asks with what it touches, moves its children up, unlinks, and trashes the note", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await setGoals(page, true)
  await createNotes(page, {
    [`${GOALS}/Launch the course.md`]: ["---", "status: in-progress", "---", ""],
    [`${GOALS}/Get students.md`]: ["---", 'parent_goal: "[[Launch the course]]"', "status: todo", "---", ""],
    [`${GOALS}/Write ads.md`]: ["---", 'parent_goal: "[[Get students]]"', "status: todo", "---", ""],
    [`${PROJECTS}/Course site.md`]: ["---", "status: in-progress", 'goal: "[[Get students]]"', "---", ""],
    [`${TASK_FOLDER}/Call a friend.md`]: ["---", "tags:", "  - task", 'goal: "[[Get students]]"', "---", ""],
  })
  await openTaskChute(page)
  await openGoalsFromMenu(page)
  const tree = page.locator(".goal-tree")
  const students = tree.locator('.goal-tree__item[data-goal-path="Goals/Get students.md"]').first()
  const read = (rel: string) => fs.readFileSync(path.join(vaultDir, rel), "utf8")

  await students.locator(":scope > .goal-tree__row").click({ button: "right" })
  await page.locator(".menu .menu-item", { hasText: "Delete" }).click()
  const dialog = page.locator(".modal.taskchute-confirm-modal")
  await expect(dialog).toContainText('Delete "Get students"?')
  await expect(dialog).toContainText("Child goals move up one level: 1")
  await expect(dialog).toContainText("1 projects, 1 tasks")
  // Cancel changes nothing.
  await dialog.getByRole("button", { name: "Cancel" }).click()
  expect(fs.existsSync(path.join(vaultDir, GOALS, "Get students.md"))).toBe(true)

  await students.locator(":scope > .goal-tree__row").click({ button: "right" })
  await page.locator(".menu .menu-item", { hasText: "Delete" }).click()
  await dialog.getByRole("button", { name: "Delete" }).click()
  await expect.poll(() => fs.existsSync(path.join(vaultDir, GOALS, "Get students.md"))).toBe(false)
  // Its child moves up to its parent; the project and the task stay, without the link.
  expect(read(`${GOALS}/Write ads.md`)).toContain('parent_goal: "[[Launch the course]]"')
  expect(read(`${PROJECTS}/Course site.md`)).not.toContain("goal:")
  expect(read(`${TASK_FOLDER}/Call a friend.md`)).not.toContain("goal:")
  await expect(tree.locator('.goal-tree__item[data-goal-path="Goals/Get students.md"]')).toHaveCount(0)
})

test("a project row's + adds a task linked to it, and ⋯ edits or deletes the project", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await setGoals(page, true)
  await createNotes(page, {
    [`${GOALS}/Get students.md`]: ["---", "status: todo", "---", ""],
    [`${PROJECTS}/Course site.md`]: ["---", "status: todo", 'goal: "[[Get students]]"', "---", ""],
    [`${TASK_FOLDER}/Sign-up form.md`]: ["---", "tags:", "  - task", 'project: "[[Course site]]"', "---", ""],
  })
  await openTaskChute(page)
  await openGoalsFromMenu(page)
  const tree = page.locator(".goal-tree")
  const projectRow = tree.locator(".goal-tree__row--project", { hasText: "Course site" })
  const read = (rel: string) => fs.readFileSync(path.join(vaultDir, rel), "utf8")

  // AI ▾, +, ⋯ like a goal's row.
  await expect(projectRow.locator(".goal-tree__actions > button")).toHaveCount(3)

  // "+": name a task; it is made for today, linked to the project, and shows under it.
  await projectRow.locator(".goal-tree__add-task").click()
  const nameModal = page.locator(".modal.taskchute-name-modal")
  await expect(nameModal.locator(".modal-title")).toHaveText('Add a task to "Course site"')
  await nameModal.locator("input.form-input").fill("Write the FAQ")
  await nameModal.getByRole("button", { name: "Save" }).click()
  await expect(nameModal).toHaveCount(0)
  await expect
    .poll(() => fs.existsSync(path.join(vaultDir, TASK_FOLDER, "Write the FAQ.md")) && read(`${TASK_FOLDER}/Write the FAQ.md`))
    .toContain('project: "[[Course site]]"')
  await expect(tree.locator(".goal-tree__row--task", { hasText: "Write the FAQ" })).toBeVisible()

  // "⋯" and right-click: Edit and Delete; Edit is the project's own dialog.
  await projectRow.locator(".goal-tree__more").click()
  await expect(page.locator(".menu .menu-item")).toHaveText(["Edit", "Delete"])
  await page.locator(".menu .menu-item", { hasText: "Edit" }).click()
  const editModal = page.locator(".modal.project-edit-modal")
  await expect(editModal).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(editModal).toHaveCount(0)

  await projectRow.click({ button: "right" })
  await page.locator(".menu .menu-item", { hasText: "Delete" }).click()
  const dialog = page.locator(".modal.taskchute-confirm-modal")
  await expect(dialog).toContainText('Delete "Course site"?')
  await expect(dialog).toContainText("only the link is removed: 2")
  await dialog.getByRole("button", { name: "Delete" }).click()
  await expect.poll(() => fs.existsSync(path.join(vaultDir, PROJECTS, "Course site.md"))).toBe(false)
  // Its tasks stay, without the link, and sit on the goal no more.
  expect(read(`${TASK_FOLDER}/Sign-up form.md`)).not.toContain("project:")
  expect(read(`${TASK_FOLDER}/Write the FAQ.md`)).not.toContain("project:")
  await expect(tree.locator(".goal-tree__row--project")).toHaveCount(0)
})

test("with no goals, the tree explains how to make one", async ({ obsidian }) => {
  const { page } = obsidian
  await setGoals(page, true)
  await page.evaluate(async (folder) => {
    await (window.app.vault as unknown as { createFolder(path: string): Promise<unknown> }).createFolder(folder)
  }, GOALS)
  await openTaskChute(page)
  await openGoalsFromMenu(page)
  await expect(page.locator(".goal-tree-view__message")).toContainText("No goals yet.")
  await expect(page.locator(".goal-tree-view__create")).toBeVisible()
})

test("a hundred goals open without a wait", async ({ obsidian }) => {
  const { page } = obsidian
  await setGoals(page, true)
  const notes: Record<string, string[]> = {}
  for (let index = 0; index < 100; index += 1) {
    const parent = index === 0 ? [] : [`parent_goal: "[[Goal ${Math.floor((index - 1) / 4)}]]"`]
    notes[`${GOALS}/Goal ${index}.md`] = ["---", ...parent, "status: todo", "---", ""]
  }
  await createNotes(page, notes)
  await openTaskChute(page)
  const started = Date.now()
  await openGoalsFromMenu(page)
  await expect(page.locator(".goal-tree__row--goal").first()).toBeVisible()
  expect(Date.now() - started).toBeLessThan(3_000)
})

test("the tree opens in the phone layout too", async ({ obsidian }) => {
  const { page } = obsidian
  await page.evaluate(() => {
    ;(window.app as unknown as { emulateMobile(on: boolean): void }).emulateMobile(true)
  })
  await page.waitForFunction(() => document.body.classList.contains("is-mobile"))
  await page.waitForFunction(
    (id) => !!(window.app.plugins.plugins[id] as { settings?: unknown } | undefined)?.settings,
    PLUGIN_ID,
  )
  await setGoals(page, true)
  await createNotes(page, { [`${GOALS}/Phone goal.md`]: ["---", "status: todo", "---", ""] })
  await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-goal-tree`)
  await expect(page.locator(".goal-tree__row--goal", { hasText: "Phone goal" })).toBeVisible()
})

test("the goal tree's heading has the project board's size and margins", async ({ obsidian }) => {
  const { page } = obsidian
  await setGoals(page, true)
  await createNotes(page, { [`${GOALS}/Launch.md`]: ["---", "status: todo", "---", ""] })
  await openTaskChute(page)
  await openGoalsFromMenu(page)
  const look = (selector: string) =>
    page.locator(selector).first().evaluate((el) => {
      const style = getComputedStyle(el)
      return { fontSize: style.fontSize, fontWeight: style.fontWeight, paddingLeft: style.paddingLeft, marginBottom: style.marginBottom }
    })
  await expect(page.locator(".goal-tree-view__title")).toBeVisible()
  const goal = {
    heading: await look(".goal-tree-view__title"),
    header: await look(".goal-tree-view__header"),
    page: await look(".goal-tree-view .view-content"),
  }

  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator('.navigation-nav-item[data-section="projects"]').click()
  await expect(page.locator(".project-board-view__header h2")).toBeVisible()
  const board = await look(".project-board-view__header h2")
  expect([goal.heading.fontSize, goal.heading.fontWeight]).toEqual([board.fontSize, board.fontWeight])
  expect(goal.header.marginBottom).toBe((await look(".project-board-view__header")).marginBottom)
  expect(goal.page.paddingLeft).toBe((await look(".project-board-view")).paddingLeft)
})

for (const entry of ["goal", "project", "task", "human", "board", "editor", "screen"]) {
  test(`AI picker sends the ${entry} request to the selected agent once`, async ({ obsidian, home }) => {
    const { page, vaultDir } = obsidian
    const claude = writeFakeAgent(home!)
    const agy = writeFakeAgent(home!, { host: "antigravity", models: ["gemini-4-carbon", "gemini-4-neon"] })
    await enableAiTasks(page, claude.cli)
    await setGoals(page, true)
    await page.evaluate(([id, cli]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      Object.assign(plugin.settings, {
        aiTaskEnabledHosts: ["claude", "antigravity"], aiTaskDefaultHost: "claude",
        aiTaskAntigravityPath: cli,
        aiTaskAgentDefaults: { antigravity: { modelId: "gemini-4-neon", effort: "high" } },
      })
    }, [PLUGIN_ID, agy.cli] as const)
    const taskPath = `${TASK_FOLDER}/Draft.md`
    await createNotes(page, {
      [`${GOALS}/Publish.md`]: ["---", "status: in-progress", "---", ""],
      [`${PROJECTS}/Site.md`]: ["---", "status: in-progress", 'goal: "[[Publish]]"', "---", ""],
      [taskPath]: ["---", "tags: [task]", "taskId: tc-task-draft", `target_date: "${await todayKey(page)}"`,
        'project: "[[Site]]"', ...(entry === "human" ? [] :
          ["ai_task: true", "ai_task_host: claude", 'ai_task_args: ["--model=opus"]']),
        "---", "", "## Prompt", "", "Check the draft.", ""],
    })
    await openTaskChute(page)
    const menu = page.locator(".menu")
    if (entry === "screen") {
      await page.locator(".taskchute-view-root .drawer-toggle").click()
      await page.locator('.taskchute-view-root .navigation-nav-item[data-section="goals"]').click()
      const button = page.locator(".goals-view__brainstorm")
      await button.click()
      await expect(menu).toBeVisible()
      // No room below here: the menu goes above the button, not over it.
      const [menuBox, buttonBox] = [(await menu.boundingBox())!, (await button.boundingBox())!]
      expect(buttonBox.y + buttonBox.height + menuBox.height).toBeGreaterThan(await page.evaluate(() => window.innerHeight))
      expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(buttonBox.y)
      await expect(menuRow(page, "Advance")).toHaveCount(0)
    } else if (entry === "board" || entry === "editor") {
      await page.locator(".taskchute-view-root .drawer-toggle").click()
      await page.locator('.taskchute-view-root .navigation-nav-item[data-section="projects"]').click()
      const card = page.locator(".project-board-card", { hasText: "Site" })
      if (entry === "board") await card.locator(".project-board-card__ai").click()
      else {
        await card.locator(".project-board-card__menu").click()
        await page.locator(".menu .menu-item", { hasText: "Edit" }).click()
        const draft = page.locator(".project-instructions-input")
        await draft.fill("Check the outline")
        await page.locator(".project-edit-ai").click()
        await expect(menu).toBeVisible()
        await page.keyboard.press("Escape")
        await expect(menu).toHaveCount(0)
        await expect(draft).toHaveValue("Check the outline")
        await page.locator(".project-edit-ai").click()
        await expect(menu).toBeVisible()
        // A menu that has just opened takes no click elsewhere yet.
        await expect(async () => {
          await page.mouse.click(4, 4)
          await expect(menu).toHaveCount(0, { timeout: 1_000 })
        }).toPass()
        await expect(draft).toHaveValue("Check the outline")
        await page.locator(".project-edit-ai").click()
      }
      await expect(menuRow(page, "Advance")).toHaveCount(0)
    } else {
      await openGoalsFromMenu(page)
      const goal = page.locator('.goal-tree__item[data-goal-path="Goals/Publish.md"] > .goal-tree__row')
      const project = page.locator(".goal-tree__row--project")
      if (entry === "task" || entry === "human") await project.locator(".goal-tree__toggle").click()
      const row = entry === "goal" ? goal : entry === "project" ? project : page.locator(".goal-tree__row--task")
      await row.hover()
      await row.locator(".goal-tree__ai").click()
    }
    const asks = entry === "goal" || entry === "project" || entry === "task" || entry === "human"
    expect(agy.starts()).toEqual([])
    await startFromAiMenu(page, { mode: asks ? "Brainstorm" : undefined, ai: "Antigravity", effort: "Low" })
    await expect.poll(() => agy.messages().length, { timeout: 20000 }).toBe(1)
    // Only waiting can show that no second start follows the first one.
    await page.waitForTimeout(3_000)
    expect(agy.starts()).toHaveLength(1)
    expect(claude.starts()).toEqual([])
    const [message, ...more] = agy.messages()
    expect(more).toEqual([])
    expect([agy.chosen("model"), agy.chosen("effort")]).toEqual([["gemini-4-neon"], ["low"]])
    if (entry === "task" || entry === "human") {
      expect(message).toContain("Check the draft.")
      expect(message).toContain("Do not start the work yet.")
      const note = fs.readFileSync(path.join(vaultDir, taskPath), "utf8")
      expect(note).not.toContain("gemini-4-neon")
      expect(note).not.toContain("antigravity")
      if (entry === "task") expect(note).toContain("--model=opus")
    } else {
      const target = entry === "goal" || entry === "screen" ? 'goal "Publish"' : 'project "Site"'
      expect(message).toContain(`Brainstorm the TaskChute ${target}`)
      if (entry === "editor") expect(message).toContain("AGENTS.md")
    }
  })
}

test("the effort is chosen with the keys alone, chosen again, and the AI starts once with the last one", async ({ obsidian, home }) => {
  const { page } = obsidian
  const claude = writeFakeAgent(home!)
  const agy = writeFakeAgent(home!, { host: "antigravity", models: ["gemini-4-carbon", "gemini-4-neon"] })
  await enableAiTasks(page, claude.cli)
  await setGoals(page, true)
  await page.evaluate(([id, cli]) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    Object.assign(plugin.settings, {
      aiTaskEnabledHosts: ["claude", "antigravity"], aiTaskDefaultHost: "claude", aiTaskAntigravityPath: cli,
      aiTaskAgentDefaults: { antigravity: { modelId: "gemini-4-neon", effort: "high" } },
    })
  }, [PLUGIN_ID, agy.cli] as const)
  await createNotes(page, { [`${GOALS}/Publish.md`]: ["---", "status: in-progress", "---", ""] })
  await openTaskChute(page)
  await openGoalsFromMenu(page)
  const menu = page.locator(".menu")
  const button = page.locator(".goal-tree__ai").first()
  const goTo = (name: string) => expect(async () => {
    await page.keyboard.press("ArrowDown")
    await expect(menuRow(page, name)).toHaveClass(/selected/, { timeout: 100 })
  }).toPass({ timeout: 10_000 })
  const openEfforts = async () => {
    await goTo("Effort")
    await page.keyboard.press("Enter")
    await expect(menuRow(page, "Low")).toBeVisible()
  }

  // Escape after a choice starts nothing.
  for (const ends of ["Escape", "start"]) {
    await button.focus()
    await page.keyboard.press("Enter")
    await expect(menuRow(page, "Brainstorm")).toBeVisible()
    await goTo("Brainstorm")
    await page.keyboard.press("Enter")
    await expect(menuRow(page, "Antigravity")).not.toHaveClass(/is-disabled/)
    for (const effort of ["Medium", "Low"]) {
      await openEfforts()
      await goTo(effort)
      await page.keyboard.press("Enter")
      await expect(menuRow(page, "Effort")).toHaveText(`Effort${effort}`)
      await expect(menuRow(page, "Low")).toHaveCount(0)
      await expect(menuRow(page, "Antigravity")).toBeVisible()
    }
    if (ends === "Escape") await closeMenu(page)
    else {
      await goTo("Antigravity")
      await page.keyboard.press("Enter")
      await expect(menu).toHaveCount(0)
    }
    await page.waitForTimeout(1_000)
    if (ends === "Escape") expect(agy.starts()).toEqual([])
  }
  await expect.poll(() => agy.messages().length, { timeout: 20_000 }).toBe(1)
  // Only waiting can show that no second start follows the first one.
  await page.waitForTimeout(3_000)
  expect([agy.starts().length, agy.messages().length, claude.starts().length]).toEqual([1, 1, 0])
  expect([agy.chosen("model"), agy.chosen("effort")]).toEqual([["gemini-4-neon"], ["low"]])
})
