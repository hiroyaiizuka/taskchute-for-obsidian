import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures"
import { PLUGIN_ID, TASK_FOLDER, openTaskChute, todayKey } from "../helpers/aiTask"

// LEV-495: the goal tree's filter. Its row shows the conditions as tags
// (State, Due, Kind); a tag's menu changes its part and its × takes it off.
// "Filter" opens a panel with the presets and the three parts, applied with
// "Apply". It opens on "Current" (what is not done), "Candidates for today"
// lists what can still go on today with ☀, and the filter is kept in the
// plugin's settings (the same on every device).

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

function tags(page: Page) {
  return page.locator(".goal-tree-view .goal-tree-filter__tag-open")
}

function tag(page: Page, part: string, value?: string) {
  const selector = value ? `[data-part="${part}"][data-value="${value}"]` : `[data-part="${part}"]`
  return page.locator(`.goal-tree-view .goal-tree-filter__tag${selector}`)
}

const panel = (page: Page) => page.locator(".goal-tree-view .goal-tree-filter__panel")

async function openPanel(page: Page): Promise<void> {
  await page.locator(".goal-tree-view .goal-tree-filter__button").click()
  await expect(panel(page)).toBeVisible()
}

/** A part's choice in a tag's menu: applied at once. */
async function pick(page: Page, part: string, item: string): Promise<void> {
  await tag(page, part).first().locator(".goal-tree-filter__tag-open").click()
  await page.locator(".menu .menu-item", { has: page.locator(".menu-item-title", { hasText: new RegExp(`^${item}$`) }) }).click()
  await expect(page.locator(".menu")).toHaveCount(0)
}

test("opens on Current, puts candidates on today with ☀, and keeps the filter across a reload", async ({ obsidian }) => {
  const { page } = obsidian
  await setUp(page)
  await openTaskChute(page)
  await openGoalTree(page)
  const view = page.locator(".goal-tree-view")
  const goalRow = view.locator(`.goal-tree__item[data-goal-path="${GOAL}"] > .goal-tree__row`)

  // First look: "Current" — the project and the task that are done are hidden.
  await expect(tags(page)).toHaveText(["State: To do", "State: In progress", "Due: All", "Kind: All"])
  await expect(rowNames(page)).toHaveText(["📁 Site", "📝 Call the venue", "📝 Ask AI for copy", "📝 Draft outline"])
  // The goal stays, with what it hides; so does the line with "Show all".
  await expect(goalRow.locator(".goal-tree__hidden")).toHaveText("2 hidden")
  await expect(view.locator(".goal-tree-filter__hidden")).toContainText("2 hidden")

  // "Filter" → "Candidates for today": nothing changes until "Apply".
  await openPanel(page)
  await expect(panel(page).locator('[data-preset="current"]')).toHaveAttribute("aria-pressed", "true")
  await panel(page).locator('[data-preset="today-candidates"]').click()
  await expect(panel(page).locator('[data-preset="today-candidates"]')).toHaveAttribute("aria-pressed", "true")
  await expect(panel(page).locator('[data-part="due"] input[data-value="not-today"]')).toBeChecked()
  await expect(rowNames(page)).toHaveCount(4)
  await panel(page).locator(".goal-tree-filter__apply").click()
  await expect(panel(page)).toHaveCount(0)
  // What is not on today yet, and no project left without a task.
  await expect(tags(page)).toHaveText(["State: To do", "State: In progress", "Due: Not today", "Kind: All"])
  await expect(tag(page, "due")).toHaveClass(/is-active/)
  await expect(rowNames(page)).toHaveText(["📝 Ask AI for copy", "📝 Draft outline"])
  await expect(goalRow.locator(".goal-tree__hidden")).toHaveText("4 hidden")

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
  // Nothing left to show: the line says how many are hidden, with "Show all".
  await expect(view.locator(".goal-tree-filter__hidden")).toContainText("6 hidden")

  // Kept in the plugin's settings (data.json), so it opens the same after a reload.
  await expect
    .poll(() => {
      const file = path.join(obsidian.vaultDir, ".obsidian", "plugins", PLUGIN_ID, "data.json")
      return (JSON.parse(fs.readFileSync(file, "utf8")) as { goalTreeFilter?: unknown }).goalTreeFilter
    })
    .toEqual({ states: ["todo", "in-progress"], due: "not-today", kind: "all" })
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
  await expect(tags(page)).toHaveText(["State: To do", "State: In progress", "Due: Not today", "Kind: All"])

  // "Show all" brings back the tree as it was, with nothing hidden.
  await view.locator(".goal-tree-filter__show-all").click()
  await expect(tags(page)).toHaveText(["State: All", "Due: All", "Kind: All"])
  await expect(view.locator(".goal-tree-filter__tag.is-active")).toHaveCount(0)
  await expect(view.locator(".goal-tree-filter__tag-remove")).toHaveCount(0)
  await expect(view.locator(".goal-tree-filter__hidden")).toHaveCount(0)
  await expect(goalRow.locator(".goal-tree__hidden")).toHaveCount(0)
  await expect(rowNames(page)).toHaveCount(6)
})

test("a tag's menu changes its part, × takes it off, and the panel applies only with Apply", async ({ obsidian }) => {
  const { page } = obsidian
  await setUp(page)
  await openTaskChute(page)
  await openGoalTree(page)
  const view = page.locator(".goal-tree-view")

  // A tag's menu closes with Escape, and with a click elsewhere, choosing nothing.
  const due = tag(page, "due").locator(".goal-tree-filter__tag-open")
  await due.click()
  await expect(page.locator(".menu")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.locator(".menu")).toHaveCount(0)
  await due.click()
  await expect(page.locator(".menu")).toBeVisible()
  await view.locator(".goal-tree-view__title").click()
  await expect(page.locator(".menu")).toHaveCount(0)
  await expect(tags(page)).toHaveText(["State: To do", "State: In progress", "Due: All", "Kind: All"])

  // State: "Done" ticked too is "All".
  await pick(page, "states", "Done")
  await expect(tags(page)).toHaveText(["State: All", "Due: All", "Kind: All"])
  await expect(rowNames(page)).toHaveCount(6)
  // Kind: AI tasks only; × takes it off again.
  await pick(page, "kind", "AI tasks")
  await expect(rowNames(page)).toHaveText(["📝 Ask AI for copy"])
  await expect(tag(page, "kind")).toHaveClass(/is-active/)
  await tag(page, "kind").locator(".goal-tree-filter__tag-remove").click()
  await expect(tags(page)).toHaveText(["State: All", "Due: All", "Kind: All"])
  await expect(rowNames(page)).toHaveCount(6)
  // State: × on one state takes only that one off.
  await pick(page, "states", "All")
  await pick(page, "states", "In progress")
  await expect(tags(page)).toHaveText(["State: In progress", "Due: All", "Kind: All"])
  await expect(rowNames(page)).toHaveText(["📁 Site"])
  await pick(page, "states", "To do")
  await tag(page, "states", "in-progress").locator(".goal-tree-filter__tag-remove").click()
  await expect(tags(page)).toHaveText(["State: To do", "Due: All", "Kind: All"])
  // Taking off the last state shows them all.
  await tag(page, "states", "todo").locator(".goal-tree-filter__tag-remove").click()
  await expect(tags(page)).toHaveText(["State: All", "Due: All", "Kind: All"])

  // The panel: Escape and a click elsewhere close it, applying nothing.
  await openPanel(page)
  await panel(page).locator('[data-part="kind"] input[data-value="ai"]').check()
  await page.keyboard.press("Escape")
  await expect(panel(page)).toHaveCount(0)
  await openPanel(page)
  await expect(panel(page).locator('[data-part="kind"] input[data-value="all"]')).toBeChecked()
  await panel(page).locator('[data-part="kind"] input[data-value="ai"]').check()
  await view.locator(".goal-tree-view__title").click()
  await expect(panel(page)).toHaveCount(0)
  await expect(tags(page)).toHaveText(["State: All", "Due: All", "Kind: All"])

  // "All" unticks every state when all are ticked, and ticks them all again.
  await openPanel(page)
  const states = panel(page).locator('[data-part="states"]')
  await expect(states.locator("input:checked")).toHaveCount(4)
  await states.locator('input[data-value="all"]').uncheck()
  await expect(states.locator("input:checked")).toHaveCount(0)
  await states.locator('input[data-value="in-progress"]').check()
  await panel(page).locator('[data-part="due"] input[data-value="today"]').check()
  await panel(page).locator(".goal-tree-filter__apply").click()
  await expect(tags(page)).toHaveText(["State: In progress", "Due: Today", "Kind: All"])
  await expect(rowNames(page)).toHaveCount(0)
  await expect(view.locator(".goal-tree-filter__show-all")).toBeVisible()

  // "Back to the usual" in the panel, then Apply: "Current".
  await openPanel(page)
  await panel(page).locator(".goal-tree-filter__reset").click()
  await expect(panel(page).locator('[data-preset="current"]')).toHaveAttribute("aria-pressed", "true")
  await expect(panel(page).locator(".goal-tree-filter__reset")).toBeDisabled()
  await panel(page).locator(".goal-tree-filter__apply").click()
  await expect(tags(page)).toHaveText(["State: To do", "State: In progress", "Due: All", "Kind: All"])
})

test("on a phone the filter row and its panel stay on the screen", async ({ obsidian }) => {
  const { page } = obsidian
  await page.evaluate(() => {
    ;(window.app as unknown as { emulateMobile(on: boolean): void }).emulateMobile(true)
  })
  await page.waitForFunction(() => document.body.classList.contains("is-mobile"))
  await page.waitForFunction(
    (id) => !!(window.app.plugins.plugins[id] as { settings?: unknown } | undefined)?.settings,
    PLUGIN_ID,
  )
  await page.setViewportSize({ width: 430, height: 880 })
  await setUp(page)
  await openGoalTree(page)
  await openPanel(page)
  const width = await page.evaluate(() => window.innerWidth)
  for (const box of await page
    .locator(".goal-tree-view .goal-tree-filter > *, .goal-tree-view .goal-tree-filter__panel")
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((r) => ({ left: r.left, right: r.right })))) {
    expect(box.left).toBeGreaterThanOrEqual(0)
    expect(box.right).toBeLessThanOrEqual(width)
  }
  await panel(page).locator('[data-preset="today-candidates"]').click()
  await panel(page).locator(".goal-tree-filter__apply").click()
  await expect(tags(page)).toHaveText(["State: To do", "State: In progress", "Due: Not today", "Kind: All"])
})
