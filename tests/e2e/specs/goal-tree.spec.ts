import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures"
import { PLUGIN_ID, TASK_FOLDER, openTaskChute, todayKey } from "../helpers/aiTask"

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
    },
    [PLUGIN_ID, on, GOALS, PROJECTS] as const,
  )
}

async function navSections(page: Page): Promise<string[]> {
  return page
    .locator(".taskchute-view-root .navigation-nav-item")
    .evaluateAll((items) => items.map((item) => item.getAttribute("data-section") ?? ""))
}

async function openGoalsFromMenu(page: Page): Promise<void> {
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator('.navigation-nav-item[data-section="goals"]').click()
  await expect(page.locator(".goal-tree-view")).toBeVisible()
}

test("the menu reads Routine, Review, Log, Goals, Projects, Recipes, Settings, and follows the setting at once", async ({ obsidian }) => {
  const { page } = obsidian
  await page.evaluate((id) => {
    ;(window.app.plugins.plugins[id] as { settings: Record<string, unknown> }).settings.recipeFeatureEnabled = true
  }, PLUGIN_ID)
  await openTaskChute(page)
  expect(await navSections(page)).toEqual(["routine", "review", "log", "projects", "recipes", "settings"])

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
  await expect.poll(() => navSections(page)).toEqual(["routine", "review", "log", "goals", "projects", "recipes", "settings"])
  await toggle.click()
  await expect.poll(() => navSections(page)).not.toContain("goals")
  await settings.close()
})

test("the tree leads from the top goal to its projects and today's tasks, with counts", async ({ obsidian }) => {
  const { page } = obsidian
  await setGoals(page, true)
  const today = await todayKey(page)
  await createNotes(page, {
    [`${GOALS}/Launch the course.md`]: ["---", "status: in-progress", "due: 2026-12-23", "---", ""],
    [`${GOALS}/Get students.md`]: ["---", 'parent_goal: "[[Launch the course]]"', "status: todo", "---", ""],
    [`${PROJECTS}/Course site.md`]: ["---", "status: in-progress", 'goal: "[[Get students]]"', "---", ""],
    [`${TASK_FOLDER}/Sign-up form.md`]: ["---", "tags:", "  - task", `target_date: "${today}"`, 'project: "[[Course site]]"', "---", ""],
    [`${TASK_FOLDER}/Write lesson 1.md`]: ["---", "tags:", "  - task", 'goal: "[[Launch the course]]"', "---", ""],
  })
  await openTaskChute(page)
  await openGoalsFromMenu(page)

  const tree = page.locator(".goal-tree")
  const launch = tree.locator('.goal-tree__item[data-goal-path="Goals/Launch the course.md"]').first()
  const launchRow = launch.locator(":scope > .goal-tree__row")
  await expect(launchRow).toContainText("Launch the course")
  await expect(launchRow).toContainText("In progress")
  // Only the name, the state and the due date: no counts or time (feedback ⑥).
  const due = launchRow.locator(".goal-tree__due")
  await expect(due).toHaveAttribute("title", "2026-12-23")
  await expect(due).toHaveText(/^Due (2026\/)?12\/23$/)
  await expect(launchRow).not.toContainText("📁")
  await expect(launchRow).not.toContainText("⏱")

  // The child goal is closed at first; opening it shows the project and today's task.
  const students = launch.locator('.goal-tree__item[data-goal-path="Goals/Get students.md"]')
  await expect(students.locator(".goal-tree__row--project")).toHaveCount(0)
  await students.locator(":scope > .goal-tree__row .goal-tree__toggle").click()
  await expect(students.locator(".goal-tree__row--project")).toContainText("Course site")
  await expect(students.locator(".goal-tree__row--project")).toContainText("In progress")
  const task = students.locator(".goal-tree__row--task")
  await expect(task).toContainText("Sign-up form")
  await expect(task).toContainText("Today")
  await expect(task).toContainText("Via project")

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
test("a goal row's pencil and menu edit its parent, status and due date", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await setGoals(page, true)
  await createNotes(page, {
    [`${GOALS}/Launch the course.md`]: ["---", "status: in-progress", "---", ""],
    [`${GOALS}/Get students.md`]: ["---", 'parent_goal: "[[Launch the course]]"', "status: todo", "---", ""],
    [`${GOALS}/Write ads.md`]: ["---", "status: todo", "due: 2026-12-10", "---", ""],
  })
  await openTaskChute(page)
  await openGoalsFromMenu(page)
  const tree = page.locator(".goal-tree")
  const item = (name: string) => tree.locator(`.goal-tree__item[data-goal-path="Goals/${name}.md"]`).first()
  const read = (name: string) => fs.readFileSync(path.join(vaultDir, GOALS, `${name}.md`), "utf8")

  // The pencil: parent, status and due date in one dialog.
  await item("Write ads").locator(":scope > .goal-tree__row .goal-tree__edit").click()
  const modal = page.locator(".modal.goal-form-modal")
  await expect(modal.locator(".modal-title")).toHaveText('Edit "Write ads"')
  await expect(modal.locator(".goal-form-due")).toHaveValue("2026-12-10")
  // A goal cannot sit under itself.
  await expect(modal.locator(".goal-form-parent option")).toHaveText(["None (a top-level goal)", "Get students", "Launch the course"])
  await modal.locator(".goal-form-parent").selectOption({ label: "Get students" })
  await modal.locator(".goal-form-status").selectOption("in-progress")
  await modal.locator(".goal-form-due").fill("2026-12-12")
  await modal.getByRole("button", { name: "Save" }).click()
  await expect(modal).toHaveCount(0)
  await expect.poll(() => read("Write ads")).toContain('parent_goal: "[[Get students]]"')
  expect(read("Write ads")).toContain("status: in-progress")
  expect(read("Write ads")).toContain("due: 2026-12-12")

  // The tree follows: the goal now sits under "Get students".
  const students = item("Get students")
  await students.locator(":scope > .goal-tree__row .goal-tree__toggle").click()
  const moved = students.locator('.goal-tree__item[data-goal-path="Goals/Write ads.md"]')
  await expect(moved.locator(":scope > .goal-tree__row")).toContainText("In progress")

  // Right-click offers the same dialog; it cannot pick a goal below itself.
  await item("Launch the course").locator(":scope > .goal-tree__row").click({ button: "right" })
  await page.locator(".menu .menu-item", { hasText: "Edit goal" }).click()
  await expect(modal.locator(".modal-title")).toHaveText('Edit "Launch the course"')
  await expect(modal.locator(".goal-form-parent option")).toHaveText(["None (a top-level goal)"])
  await modal.locator(".goal-form-status").selectOption("done")
  await modal.getByRole("button", { name: "Save" }).click()
  await expect.poll(() => read("Launch the course")).toContain("status: done")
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
  const drag = async (name: string, onto: string, at: number) => {
    // No grip on desktop: the row itself is grabbed, here by its name.
    await expect(row(name).locator(".goal-tree__grip")).toHaveCount(0)
    const from = (await row(name).locator(".goal-tree__name").boundingBox())!
    const to = (await row(onto).boundingBox())!
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(to.x + to.width / 2, to.y + to.height * at, { steps: 12 })
    await page.mouse.up()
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

  // The middle of a row: under it, and it opens to show the goal.
  await drag("Charlie", "Bravo", 0.5)
  await expect.poll(() => read("Charlie")).toContain('parent_goal: "[[Bravo]]"')
  await expect(tree.locator('.goal-tree__item[data-goal-path="Goals/Bravo.md"] .goal-tree__item[data-goal-path="Goals/Charlie.md"]')).toBeVisible()
  await expect.poll(topLevel).toEqual(["Goals/Bravo.md", "Goals/Alpha.md"])

  // A goal cannot go under one below it: nothing changes.
  await drag("Bravo", "Charlie", 0.5)
  await page.waitForTimeout(500)
  expect(read("Bravo")).not.toContain("parent_goal")

  // A plain click on the name still opens the goal's note.
  await row("Alpha").locator(".goal-tree__name").click()
  await expect.poll(openNotes).toBe(1)
})

test("a goal row's + and menu create a goal right under it", async ({ obsidian }) => {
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

  // "+" on the row opens the same menu as "Create goal ▾"; the dialog starts with that goal as the parent.
  await students.locator(":scope > .goal-tree__row .goal-tree__add-child").click()
  const items = page.locator(".menu .menu-item")
  await expect(items).toHaveText(["Create it yourself", "Brainstorm it with AI"])
  await items.filter({ hasText: "Create it yourself" }).click()
  await expect(modal.locator(".modal-title")).toHaveText("Create goal")
  await expect(modal.locator(".goal-form-parent")).toHaveValue("Goals/Get students.md")
  await expect(modal.locator(".goal-form-name")).toBeFocused()
  await modal.locator(".goal-form-name").fill("Write ads")
  await modal.getByRole("button", { name: "Create" }).click()
  await expect(modal).toHaveCount(0)
  await expect
    .poll(() => fs.existsSync(path.join(vaultDir, GOALS, "Write ads.md")) && fs.readFileSync(path.join(vaultDir, GOALS, "Write ads.md"), "utf8"))
    .toContain('parent_goal: "[[Get students]]"')
  // The parent opens to show it; the tree stays on screen.
  await expect(students.locator('.goal-tree__item[data-goal-path="Goals/Write ads.md"]')).toBeVisible()
  await expect(page.locator(".goal-tree-view")).toBeVisible()

  // Right-click offers the same.
  await item("Launch the course").locator(":scope > .goal-tree__row").click({ button: "right" })
  await page.locator(".menu .menu-item", { hasText: "Create a goal under this one" }).click()
  await expect(modal.locator(".goal-form-parent")).toHaveValue("Goals/Launch the course.md")
  await page.keyboard.press("Escape")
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
