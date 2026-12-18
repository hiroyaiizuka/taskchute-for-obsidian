import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, openTaskChute, todayKey } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"

// LEV-495: the goal tree's filter, one icon at the top right that lights
// while the tree is narrowed. It opens a panel with the three parts as chips
// (state, today's list, whose task), each applied at once, then how many are
// hidden and "Clear all". It opens on what is not done, "Not on today" lists
// what can still go on today with ☀, and the filter is kept in the plugin's
// settings (the same on every device).

const GOALS = "Goals"
const PROJECTS = "Projects"
const GOAL = `${GOALS}/Launch.md`

async function setUp(page: Page): Promise<void> {
  await page.evaluate(
    ([id, goals, projects]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.goalFeatureEnabled = true
      plugin.settings.goalsFolder = goals
      plugin.settings.projectsFolder = projects
      delete plugin.settings.goalTreeFilter
    },
    [PLUGIN_ID, GOALS, PROJECTS] as const,
  )
  const today = await todayKey(page)
  const task = (extra: string[]) => ["---", "tags:", "  - task", 'goal: "[[Launch]]"', ...extra, "---", ""]
  const notes: Record<string, string[]> = {
    [GOAL]: ["---", "due: 2026-12-23", "---", ""],
    [`${PROJECTS}/Project - Site.md`]: ["---", "status: in-progress", 'goal: "[[Launch]]"', "---", ""],
    [`${PROJECTS}/Project - Old site.md`]: ["---", "status: done", 'goal: "[[Launch]]"', "---", ""],
    [`${TASK_FOLDER}/Draft outline.md`]: task(['target_date: "2020-01-06"']),
    [`${TASK_FOLDER}/Shipped page.md`]: task(['target_date: "2020-01-06"', "status: done"]),
    [`${TASK_FOLDER}/Call the venue.md`]: task([`target_date: "${today}"`]),
    [`${TASK_FOLDER}/Ask AI for copy.md`]: task(['target_date: "2020-01-06"', "ai_task: true"]),
  }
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

async function openGoalTree(page: Page): Promise<void> {
  await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-goal-tree`)
  await expect(page.locator(".goal-tree-view .goal-tree")).toBeVisible()
}

function rowNames(page: Page) {
  return page.locator(".goal-tree-view .goal-tree__row--project .goal-tree__name, .goal-tree-view .goal-tree__row--task .goal-tree__name")
}

const button = (page: Page) => page.locator(".goal-tree-view .goal-tree-filter__button")
const panel = (page: Page) => page.locator(".goal-tree-view .goal-tree-filter__panel")
const choice = (page: Page, part: string, value: string) =>
  panel(page).locator(`[data-part="${part}"] [data-value="${value}"]`)

async function openPanel(page: Page): Promise<void> {
  await button(page).click()
  await expect(panel(page)).toBeVisible()
}

/** Which chips of a part are on. */
function selected(page: Page, part: string) {
  return panel(page).locator(`[data-part="${part}"] [aria-pressed="true"]`)
}

test("opens on what is not done, puts what is not on today there with ☀, and keeps the filter across a reload", async ({ obsidian }) => {
  const { page } = obsidian
  await setUp(page)
  await openTaskChute(page)
  await openGoalTree(page)
  const view = page.locator(".goal-tree-view")

  // First look: To do and In progress; the project and the task that are done are hidden. The icon is lit.
  await expect(button(page)).toHaveClass(/is-active/)
  await expect(rowNames(page)).toHaveText(["📁 Site", "📝 Call the venue", "📝 Ask AI for copy", "📝 Draft outline"])
  // No tags, no counts on the goal rows.
  await expect(view.locator(".goal-tree__row--goal")).not.toContainText("/6")

  // A chip applies at once and the panel stays open.
  await openPanel(page)
  await expect(selected(page, "states")).toHaveText(["To do", "In progress"])
  await expect(selected(page, "due")).toHaveCount(0)
  await expect(panel(page).locator(".goal-tree-filter__hidden")).toHaveText("2 hidden")
  await choice(page, "due", "not-today").click()
  await expect(selected(page, "due")).toHaveText(["Not on today"])
  // What is not on today yet, and no project left without a task.
  await expect(rowNames(page)).toHaveText(["📝 Ask AI for copy", "📝 Draft outline"])
  await expect(panel(page).locator(".goal-tree-filter__hidden")).toHaveText("4 hidden")
  await page.keyboard.press("Escape")
  await expect(panel(page)).toHaveCount(0)

  // ☀ puts a task on today: it leaves the tree, and the notice says where it went.
  const today = await todayKey(page)
  const draft = view.locator(".goal-tree__row--task", { hasText: "Draft outline" })
  await draft.locator(".goal-tree__today-button").click()
  await expect(page.locator(".notice", { hasText: 'Put "Draft outline" on today.' })).toBeVisible()
  await expect
    .poll(() => fs.readFileSync(path.join(obsidian.vaultDir, TASK_FOLDER, "Draft outline.md"), "utf8"))
    .toMatch(new RegExp(`target_date: "?${today}"?`))
  await expect(rowNames(page)).toHaveText(["📝 Ask AI for copy"])
  const ai = view.locator(".goal-tree__row--task", { hasText: "Ask AI for copy" })
  await ai.locator(".goal-tree__today-button").click()
  await expect(page.locator(".notice", { hasText: 'Put "Ask AI for copy" on today as an AI task.' })).toBeVisible()
  await expect(rowNames(page)).toHaveCount(0)

  // Kept in the plugin's settings (data.json), so it opens the same after a reload.
  await expect
    .poll(async () => {
      const file = path.join(obsidian.vaultDir, ".obsidian", "plugins", PLUGIN_ID, "data.json")
      return (await readJsonFile<{ goalTreeFilter?: unknown }>(file)).goalTreeFilter
    })
    .toEqual({ states: ["todo", "in-progress"], due: ["not-today"], kind: [] })
  await page.evaluate(async (id) => {
    window.app.workspace.detachLeavesOfType("taskchute-goal-tree")
    const plugins = window.app.plugins as unknown as {
      disablePlugin(id: string): Promise<void>
      enablePlugin(id: string): Promise<void>
    }
    await plugins.disablePlugin(id)
    await plugins.enablePlugin(id)
  }, PLUGIN_ID)
  await openGoalTree(page)
  await openPanel(page)
  await expect(selected(page, "states")).toHaveText(["To do", "In progress"])
  await expect(selected(page, "due")).toHaveText(["Not on today"])

  // "Clear all" shows the tree as it was; the icon goes out.
  await panel(page).locator(".goal-tree-filter__clear").click()
  await expect(selected(page, "states")).toHaveCount(0)
  await expect(selected(page, "due")).toHaveCount(0)
  await expect(panel(page).locator(".goal-tree-filter__hidden")).toHaveText("")
  await expect(panel(page).locator(".goal-tree-filter__clear")).toHaveCount(0)
  await expect(button(page)).not.toHaveClass(/is-active/)
  await expect(rowNames(page)).toHaveCount(6)
})

test("chips toggle on and off, and the panel closes with Escape, a click elsewhere or the icon", async ({ obsidian }) => {
  const { page } = obsidian
  await setUp(page)
  await openTaskChute(page)
  await openGoalTree(page)
  const view = page.locator(".goal-tree-view")

  await openPanel(page)
  // State takes several: Done on too is every state.
  await choice(page, "states", "done").click()
  await expect(selected(page, "states")).toHaveCount(3)
  await expect(rowNames(page)).toHaveCount(6)
  await expect(button(page)).not.toHaveClass(/is-active/)
  // Whose task: AI only.
  await choice(page, "kind", "ai").click()
  await expect(rowNames(page)).toHaveText(["📝 Ask AI for copy"])
  await expect(button(page)).toHaveClass(/is-active/)
  // Human too: both are on, and every task shows.
  await choice(page, "kind", "human").click()
  await expect(selected(page, "kind")).toHaveText(["Human", "AI"])
  await expect(rowNames(page)).toHaveCount(6)
  await expect(button(page)).not.toHaveClass(/is-active/)
  // AI off: human tasks only.
  await choice(page, "kind", "ai").click()
  await expect(selected(page, "kind")).toHaveText(["Human"])
  await expect(rowNames(page)).not.toContainText(["📝 Ask AI for copy"])
  await choice(page, "kind", "human").click()
  await expect(selected(page, "kind")).toHaveCount(0)
  await expect(rowNames(page)).toHaveCount(6)
  // In progress only.
  await choice(page, "states", "todo").click()
  await choice(page, "states", "done").click()
  await expect(selected(page, "states")).toHaveText(["In progress"])
  await expect(rowNames(page)).toHaveText(["📁 Site"])
  // Today's list: on today.
  await choice(page, "due", "today").click()
  await expect(rowNames(page)).toHaveCount(0)

  // Closed by Escape, a click elsewhere, and the icon again; the choices stay.
  await page.keyboard.press("Escape")
  await expect(panel(page)).toHaveCount(0)
  await openPanel(page)
  await view.locator(".goal-tree-view__title").click()
  await expect(panel(page)).toHaveCount(0)
  await openPanel(page)
  await button(page).click()
  await expect(panel(page)).toHaveCount(0)
  await openPanel(page)
  await expect(selected(page, "states")).toHaveText(["In progress"])
  await expect(selected(page, "due")).toHaveText(["On today"])
})

test("on a phone the filter icon and its panel stay on the screen", async ({ obsidian }) => {
  const { page } = obsidian
  await page.evaluate(() => {
    ;(window.app as unknown as { emulateMobile(on: boolean): void }).emulateMobile(true)
  })
  await page.waitForFunction(() => document.body.classList.contains("is-mobile"))
  await page.waitForFunction(
    (id) => !!(window.app.plugins.plugins[id] as { settings?: unknown } | undefined)?.settings,
    PLUGIN_ID,
  )
  await page.setViewportSize({ width: 390, height: 844 })
  await setUp(page)
  await openGoalTree(page)
  await openPanel(page)
  const width = await page.evaluate(() => window.innerWidth)
  for (const box of await page
    .locator(".goal-tree-view .goal-tree-filter__button, .goal-tree-view .goal-tree-filter__panel")
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((r) => ({ left: r.left, right: r.right })))) {
    // Inside the tree's own box, which cuts off what runs past it (24px in from the screen's edge).
    expect(box.left).toBeGreaterThanOrEqual(24)
    expect(box.right).toBeLessThanOrEqual(width)
  }
  await choice(page, "due", "not-today").click()
  await expect(selected(page, "due")).toHaveText(["Not on today"])
})
