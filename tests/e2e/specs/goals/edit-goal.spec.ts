import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, openTaskChute } from "../../helpers/aiTask"
import { parentGoalInput, parentGoalNames, pickParentGoal } from "../../helpers/goalField"

// LEV-504 / LEV-507: ☰ → 🎯 Goals opens the goal screen — every goal on the
// left, the chosen one's name, purpose, success line, due date, parent and
// notes on the right, each saved to the goal note as it is changed.

const GOALS = "Goals"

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

async function setGoals(page: Page): Promise<void> {
  await page.evaluate(
    ([id, goals]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.goalFeatureEnabled = true
      plugin.settings.goalsFolder = goals
    },
    [PLUGIN_ID, GOALS] as const,
  )
}

async function readNote(page: Page, path: string): Promise<string> {
  return page.evaluate(async (target) => {
    const vault = window.app.vault as unknown as {
      getAbstractFileByPath(path: string): unknown
      read(file: unknown): Promise<string>
    }
    const file = vault.getAbstractFileByPath(target)
    return file ? vault.read(file) : ""
  }, path)
}

async function frontmatter(page: Page, path: string): Promise<Record<string, unknown>> {
  return page.evaluate((target) => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null } }
    return { ...(app.metadataCache.getCache(target)?.frontmatter ?? {}) }
  }, path)
}

async function openGoalScreen(page: Page): Promise<void> {
  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator('.navigation-nav-item[data-section="goals"]').click()
  await expect(page.locator(".goals-view")).toBeVisible()
}

test("the menu's Goals lists every goal, nested, and shows the chosen one's fields from its note", async ({ obsidian }) => {
  const { page } = obsidian
  await setGoals(page)
  await createNotes(page, {
    [`${GOALS}/Launch the course.md`]: [
      "---",
      "due: 2026-12-23",
      "---",
      "## Purpose",
      "",
      "Teach goal setting",
      "",
      "## Success line",
      "",
      "30 students",
      "",
      "## Notes",
      "",
      "- talked on 12/1",
      "",
    ],
    [`${GOALS}/Get students.md`]: ["---", 'parent_goal: "[[Launch the course]]"', "---", ""],
    [`${GOALS}/Blog.md`]: ["---", "status: todo", "---", ""],
  })
  await openGoalScreen(page)

  await expect(page.locator(".goals-view__title")).toHaveText("Goals")
  const items = page.locator(".goals-view__item")
  await expect(page.locator(".goals-view__list-head")).toHaveText("3 goals")
  await expect(items.locator(".goals-view__item-name")).toHaveText(["🎯 Blog", "🎯 Launch the course", "🎯 Get students"])
  await expect(items.nth(2)).toHaveAttribute("style", /--goals-view-depth: 1/)
  // The due date sits on the card ("12/23" within this year, with the year otherwise).
  const thisYear = await page.evaluate(() => new Date().getFullYear())
  await expect(items.nth(1).locator(".goals-view__chip")).toHaveText(thisYear === 2026 ? "Due 12/23" : "Due 2026/12/23")
  // Tasks and projects stay in the tree.
  await expect(page.locator(".goals-view .goal-tree__row--task, .goals-view .goal-tree__row--project")).toHaveCount(0)

  await items.nth(1).click()
  const detail = page.locator('.goals-view__detail-body[data-goal-path="Goals/Launch the course.md"]')
  await expect(detail.locator(".goals-view__name")).toHaveValue("Launch the course")
  await expect(detail.locator(".goals-view__text--purpose")).toHaveValue("Teach goal setting")
  await expect(detail.locator(".goals-view__text--successLine")).toHaveValue("30 students")
  await expect(detail.locator(".goals-view__text--notes")).toHaveValue("- talked on 12/1")
  await expect(detail.locator(".goals-view__due")).toHaveValue("2026-12-23")
  // The parent: the same goal search as every other goal field, empty for a top-level goal.
  await expect(parentGoalInput(detail)).toHaveValue("")
  // No state field: goals carry no state (12/4).
  await expect(detail).not.toContainText("In progress")
  await items.nth(2).click()
  await expect(parentGoalInput(page.locator(".goals-view__detail-body"))).toHaveValue("Launch the course")
})

test("changing a field writes the goal note; renaming goes through Obsidian's rename, links included", async ({ obsidian }) => {
  const { page } = obsidian
  await setGoals(page)
  await createNotes(page, {
    [`${GOALS}/Launch.md`]: ["---", "status: todo", "---", "## Purpose", "", "", "## Success line", "", "", "## Notes", "", ""],
    [`${GOALS}/Get students.md`]: ["---", 'parent_goal: "[[Launch]]"', "---", ""],
    [`${GOALS}/Blog.md`]: ["---", "status: todo", "---", ""],
    ["Projects/Course site.md"]: ["---", 'goal: "[[Launch]]"', "---", ""],
  })
  await openGoalScreen(page)
  await page.locator(".goals-view__item", { hasText: "Launch" }).click()
  const detail = () => page.locator(".goals-view__detail-body")

  await detail().locator(".goals-view__text--purpose").fill("Teach goal setting")
  await detail().locator(".goals-view__text--successLine").click()
  await expect.poll(() => readNote(page, `${GOALS}/Launch.md`)).toContain("## Purpose\n\nTeach goal setting\n")

  await detail().locator(".goals-view__text--successLine").fill("30 students")
  await detail().locator(".goals-view__due").fill("2027-01-31")
  await expect.poll(() => readNote(page, `${GOALS}/Launch.md`)).toContain("## Success line\n\n30 students\n")
  await expect.poll(async () => (await frontmatter(page, `${GOALS}/Launch.md`)).due).toBe("2027-01-31")

  // A goal cannot sit under one below it.
  expect(await parentGoalNames(page, detail())).toEqual(["Blog"])
  await pickParentGoal(page, detail(), "Blog")
  await expect.poll(async () => (await frontmatter(page, `${GOALS}/Launch.md`)).parent_goal).toBe("[[Blog]]")

  const name = detail().locator(".goals-view__name")
  await name.fill("Launch the course")
  await name.press("Enter")
  // Obsidian's own "Update links" question, as for any rename (the test vault does not update them by itself).
  await page.locator(".modal button", { hasText: "Just once" }).click()
  await expect(page.locator(".goals-view__item", { hasText: "Launch the course" })).toHaveClass(/is-selected/)
  await expect.poll(async () => (await frontmatter(page, `${GOALS}/Get students.md`)).parent_goal).toBe(
    "[[Launch the course]]",
  )
  await expect.poll(async () => (await frontmatter(page, "Projects/Course site.md")).goal).toBe("[[Launch the course]]")
  await expect(detail().locator(".goals-view__text--purpose")).toHaveValue("Teach goal setting")
})

test("the goal screen and the tree lead to each other in one click, at the same goal", async ({ obsidian }) => {
  const { page } = obsidian
  await setGoals(page)
  await createNotes(page, {
    [`${GOALS}/Launch.md`]: ["---", "status: todo", "---", ""],
    [`${GOALS}/Get students.md`]: ["---", 'parent_goal: "[[Launch]]"', "---", ""],
    [`${GOALS}/Write ads.md`]: ["---", 'parent_goal: "[[Get students]]"', "---", ""],
  })
  await openGoalScreen(page)
  await page.locator(".goals-view__item", { hasText: "Write ads" }).click()
  await page.locator(".goals-view__to-tree").click()

  // The tree opens down to the goal, its row in view.
  const tree = page.locator(".workspace-leaf.mod-active .goal-tree-view")
  const row = tree.locator('.goal-tree__item[data-goal-path="Goals/Write ads.md"] > .goal-tree__row')
  await expect(row).toBeVisible()
  await expect(row).toBeInViewport()

  // The row's ⋯ → "Goal details" comes back to the goal screen, at that goal.
  const other = tree.locator('.goal-tree__item[data-goal-path="Goals/Get students.md"] > .goal-tree__row')
  await other.hover()
  await other.locator(".goal-tree__more").click()
  await page.locator(".menu .menu-item", { hasText: "Goal details" }).click()
  const screen = page.locator(".workspace-leaf.mod-active .goals-view")
  await expect(screen.locator(".goals-view__name")).toHaveValue("Get students")
  await expect(screen.locator(".goals-view__item.is-selected .goals-view__item-name")).toHaveText("🎯 Get students")
})

test("the list is a tree: goals open and close, and a drag moves one beside or under another", async ({ obsidian }) => {
  const { page } = obsidian
  await setGoals(page)
  await createNotes(page, {
    [`${GOALS}/Alpha.md`]: ["---", "order: 1", "---", ""],
    [`${GOALS}/Bravo.md`]: ["---", "order: 2", "---", ""],
    [`${GOALS}/Charlie.md`]: ["---", "order: 3", "---", ""],
    [`${GOALS}/Child.md`]: ["---", 'parent_goal: "[[Alpha]]"', "---", ""],
  })
  await openGoalScreen(page)
  const names = page.locator(".goals-view__item-name")
  const row = (name: string) => page.locator(`.goals-view__item[data-goal-path="${GOALS}/${name}.md"]`)
  await expect(names).toHaveText(["🎯 Alpha", "🎯 Child", "🎯 Bravo", "🎯 Charlie"])

  await row("Alpha").locator(".goals-view__toggle").click()
  await expect(names).toHaveText(["🎯 Alpha", "🎯 Bravo", "🎯 Charlie"])
  // The redraw keeps the focus where it was, so the keyboard goes on from there.
  await expect(row("Alpha").locator(".goals-view__toggle")).toBeFocused()
  await row("Alpha").locator(".goals-view__toggle").click()
  await expect(names).toHaveText(["🎯 Alpha", "🎯 Child", "🎯 Bravo", "🎯 Charlie"])

  // With a mouse the row itself drags too; let go back on itself, nothing moves.
  const alpha = (await row("Alpha").locator(".goals-view__item-name").boundingBox())!
  const charlie = (await row("Charlie").boundingBox())!
  await page.mouse.move(alpha.x + alpha.width / 2, alpha.y + alpha.height / 2)
  await page.mouse.down()
  await page.mouse.move(charlie.x + charlie.width / 2, charlie.y + charlie.height * 0.9, { steps: 8 })
  await expect(page.locator(".goal-tree__drop-line")).toBeVisible()
  await page.mouse.move(alpha.x + alpha.width / 2, alpha.y + alpha.height / 2, { steps: 8 })
  await page.mouse.up()
  await expect(names).toHaveText(["🎯 Alpha", "🎯 Child", "🎯 Bravo", "🎯 Charlie"])

  const drag = async (name: string, onto: string, at: number) => {
    // From the grip's place at its left (hidden with a mouse, the row drags).
    const from = (await row(name).locator(".goals-view__grip").boundingBox())!
    const to = (await row(onto).boundingBox())!
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(to.x + to.width / 2, to.y + to.height * at, { steps: 12 })
    if (at > 0.25 && at < 0.75) await expect(page.locator(".goals-view__item.is-drop-inside")).toHaveCount(1)
    else await expect(page.locator(".goal-tree__drop-line")).toBeVisible()
    await page.mouse.up()
  }

  // Charlie under Bravo (the middle of the card).
  await drag("Charlie", "Bravo", 0.5)
  await expect.poll(async () => (await frontmatter(page, `${GOALS}/Charlie.md`)).parent_goal).toBe("[[Bravo]]")
  await expect(row("Charlie")).toHaveAttribute("style", /--goals-view-depth: 1/)

  // Bravo before Alpha (the card's top edge): the top level's order is written.
  await drag("Bravo", "Alpha", 0.1)
  await expect(names).toHaveText(["🎯 Bravo", "🎯 Charlie", "🎯 Alpha", "🎯 Child"])
  expect((await frontmatter(page, `${GOALS}/Bravo.md`)).order).toBe(1)
  expect((await frontmatter(page, `${GOALS}/Alpha.md`)).order).toBe(2)
})

test("the list and the chosen goal scroll apart", async ({ obsidian }) => {
  const { page } = obsidian
  await setGoals(page)
  const notes: Record<string, string[]> = {}
  for (let i = 1; i <= 40; i++) notes[`${GOALS}/Goal ${String(i).padStart(2, "0")}.md`] = ["---", `order: ${i}`, "---", ""]
  await createNotes(page, notes)
  await openGoalScreen(page)
  const list = page.locator(".goals-view__list")
  const detail = page.locator(".goals-view__detail")
  await expect(page.locator(".goals-view__item")).toHaveCount(40)
  await list.evaluate((el) => (el.scrollTop = el.scrollHeight))
  expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  // The right side stays where it was: the name is still in view.
  expect(await detail.evaluate((el) => el.scrollTop)).toBe(0)
  await expect(detail.locator(".goals-view__name")).toBeInViewport()
})

test("on a phone the parent field keeps its label", async ({ obsidian }) => {
  const { page } = obsidian
  await page.setViewportSize({ width: 390, height: 844 })
  await page.evaluate(() => {
    ;(window.app as unknown as { emulateMobile(on: boolean): void }).emulateMobile(true)
  })
  await page.waitForFunction(() => document.body.classList.contains("is-mobile"))
  await page.waitForFunction(
    (id) => !!(window.app?.plugins?.plugins[id] as { settings?: unknown } | undefined)?.settings,
    PLUGIN_ID,
  )
  await setGoals(page)
  await createNotes(page, { [`${GOALS}/Launch the course.md`]: ["---", "due: 2026-12-23", "---", ""] })
  await openGoalScreen(page)
  await page.locator(".goals-view__item").first().click()
  const label = page.locator(".goals-view__parent .ai-task-link-row__label")
  await expect(label).toBeVisible()
})

test("on a phone the list keeps its place after a goal is opened and closed", async ({ obsidian }) => {
  const { page } = obsidian
  await page.setViewportSize({ width: 390, height: 844 })
  await page.evaluate(() => {
    ;(window.app as unknown as { emulateMobile(on: boolean): void }).emulateMobile(true)
  })
  await page.waitForFunction(() => document.body.classList.contains("is-mobile"))
  await page.waitForFunction(
    (id) => !!(window.app?.plugins?.plugins[id] as { settings?: unknown } | undefined)?.settings,
    PLUGIN_ID,
  )
  await setGoals(page)
  const notes: Record<string, string[]> = {}
  for (let i = 1; i <= 30; i++) notes[`${GOALS}/Goal ${String(i).padStart(2, "0")}.md`] = ["---", `order: ${i}`, "---", ""]
  await createNotes(page, notes)
  await openGoalScreen(page)
  const list = page.locator(".goals-view__list")
  await page.locator(".goals-view__item", { hasText: "Goal 25" }).scrollIntoViewIfNeeded()
  const before = await list.evaluate((el) => el.scrollTop)
  expect(before).toBeGreaterThan(0)
  await page.locator(".goals-view__item", { hasText: "Goal 25" }).click()
  await expect(page.locator(".goals-view__name")).toHaveValue("Goal 25")
  await page.locator(".goals-view__back").click()
  await expect(list).toBeVisible()
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(before)
})

test("a goal is deleted from the list or from its details, after asking, as in the tree", async ({ obsidian }) => {
  const { page } = obsidian
  await setGoals(page)
  await createNotes(page, {
    [`${GOALS}/Launch the course.md`]: ["---", "status: todo", "---", ""],
    [`${GOALS}/Get students.md`]: ["---", 'parent_goal: "[[Launch the course]]"', "---", ""],
    [`${GOALS}/Blog.md`]: ["---", "status: todo", "---", ""],
  })
  await openGoalScreen(page)
  const dialog = page.locator(".modal.taskchute-confirm-modal")
  const item = (name: string) => page.locator(".goals-view__item", { hasText: name })

  // From the list: the row's ⋯ has the details' menu (open the note, delete); Delete asks first, Cancel keeps it.
  await item("Blog").locator(".goals-view__item-more").click()
  await expect(page.locator(".menu .menu-item")).toHaveText([/Open the note/, /Delete/])
  await page.locator(".menu .menu-item", { hasText: "Delete" }).click()
  await expect(dialog).toContainText('Delete "Blog"?')
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await expect(item("Blog")).toHaveCount(1)
  // Right-click has it too.
  await item("Blog").click({ button: "right" })
  await page.locator(".menu .menu-item", { hasText: "Delete" }).click()
  await dialog.getByRole("button", { name: "Delete" }).click()
  await expect(item("Blog")).toHaveCount(0)
  await expect.poll(() => readNote(page, `${GOALS}/Blog.md`)).toBe("")

  // From the details: the child goal moves up, and another goal is shown.
  await item("Launch the course").click()
  await page.locator(".goals-view__detail .goals-view__more").click()
  await page.locator(".menu .menu-item", { hasText: "Delete" }).click()
  await expect(dialog).toContainText("Child goals move up one level: 1")
  await dialog.getByRole("button", { name: "Delete" }).click()
  await expect(item("Launch the course")).toHaveCount(0)
  await expect.poll(async () => (await frontmatter(page, `${GOALS}/Get students.md`))["parent_goal"]).toBeUndefined()
  await expect(page.locator(".goals-view__detail .goals-view__name")).toHaveValue("Get students")
})

test("the menu icon beside each screen's heading goes to the other screens and back to the day's list", async ({ obsidian }) => {
  const { page } = obsidian
  await setGoals(page)
  await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    plugin.settings.projectsFolder = "Projects"
    plugin.settings.projectBoardView = "board"
  }, PLUGIN_ID)
  await createNotes(page, { [`${GOALS}/Launch.md`]: ["---", "status: todo", "---", ""] })
  await openGoalScreen(page)
  const go = async (from: string, to: string) => {
    await page.locator(`${from} .taskchute-screen-menu`).click()
    // The same side panel as the day's list's ☰, the screen it opened from marked.
    await page.locator(".taskchute-screen-menu__panel .navigation-nav-item", { hasText: to }).click()
    await expect(page.locator(".taskchute-screen-menu__panel")).toHaveCount(0)
  }
  await page.locator(".goals-view .taskchute-screen-menu").click()
  await expect(page.locator(".taskchute-screen-menu__panel .navigation-nav-item.active")).toHaveText(/Goals/)
  await page.locator(".navigation-overlay").last().click({ position: { x: 600, y: 300 } })
  await expect(page.locator(".taskchute-screen-menu__panel")).toHaveCount(0)
  await go(".goals-view", "Projects")
  await expect(page.locator(".project-board-view__header h2")).toBeVisible()
  // Creating is beside the heading; the columns keep only their own "Add project".
  await expect(page.locator(".project-board-view__create")).toBeVisible()
  await expect(page.locator(".project-board-column__header button")).toHaveCount(0)
  await go(".project-board-view__header", "Today")
  await expect(page.locator(".taskchute-view-root")).toBeVisible()
  // The list and the tree lead to each other from the top right.
  await page.locator('.taskchute-view-root [data-screen="tree"]').click()
  await expect(page.locator(".goal-tree__row--goal", { hasText: "Launch" })).toBeVisible()
  await page.locator('.goal-tree-view__header [data-screen="today"]').click()
  await expect(page.locator(".taskchute-view-root")).toBeVisible()
})

// LEV-866: a note that changed (a sync, an AI) drew the list again under the hand, and the goal fell out of it.
test("a goal being dragged stays in the hand while notes change, and lands where it is dropped", async ({ obsidian }) => {
  const { page } = obsidian
  await setGoals(page)
  await createNotes(page, {
    [`${GOALS}/Alpha.md`]: ["---", "order: 1", "---", ""],
    [`${GOALS}/Bravo.md`]: ["---", "order: 2", "---", ""],
    [`${GOALS}/Charlie.md`]: ["---", "order: 3", "---", ""],
  })
  await openGoalScreen(page)
  const names = page.locator(".goals-view__item-name")
  const row = (name: string) => page.locator(`.goals-view__item[data-goal-path="${GOALS}/${name}.md"]`)
  await expect(names).toHaveText(["🎯 Alpha", "🎯 Bravo", "🎯 Charlie"])

  const from = (await row("Alpha").locator(".goals-view__item-name").boundingBox())!
  const to = (await row("Charlie").boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + to.width / 2, to.y + to.height * 0.9, { steps: 12 })
  await expect(page.locator(".goal-tree__drop-line")).toBeVisible()

  await createNotes(page, { [`${GOALS}/Delta.md`]: ["---", "order: 4", "---", ""] })
  await page.evaluate(async (path) => {
    const vault = window.app.vault as unknown as {
      getAbstractFileByPath(path: string): unknown
      process(file: unknown, change: (text: string) => string): Promise<string>
    }
    await vault.process(vault.getAbstractFileByPath(path), (text) => `${text}Written meanwhile\n`)
  }, `${GOALS}/Bravo.md`)
  // The list is drawn again 250 ms after a change, when no goal is held.
  await page.waitForTimeout(800)
  await expect(row("Alpha")).toHaveClass(/is-dragging/)
  await expect(page.locator(".goal-tree__drop-line")).toBeVisible()
  await expect(names).toHaveText(["🎯 Alpha", "🎯 Bravo", "🎯 Charlie"])

  await page.mouse.up()
  await expect(names).toHaveText(["🎯 Bravo", "🎯 Charlie", "🎯 Alpha", "🎯 Delta"])
  await expect(page.locator(".is-dragging, .goal-tree__drop-line")).toHaveCount(0)
  await expect.poll(async () => (await frontmatter(page, `${GOALS}/Alpha.md`)).order).toBe(3)
  const bravo = await readNote(page, `${GOALS}/Bravo.md`)
  expect(bravo).toContain("order: 1")
  expect(bravo).toContain("Written meanwhile")
})
