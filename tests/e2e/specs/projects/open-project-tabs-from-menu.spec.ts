import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { botView } from "../../helpers/bots"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

// LEV-816: Command center's project rows have a More menu (Project details,
// Open rules, Open memory, Pin/Unpin, Delete), and the project screen brings
// Tasks, Outputs, Rules & memory (Pro), and Goal together in four tabs without
// creating missing AI room files just by looking at them.
test.use({ isolatedHome: true })

const PROJECTS = "Projects"
const ROOM_COURSE = "TaskChute/AI/Projects/Course site"
const ROOM_NEWSLETTER = "TaskChute/AI/Projects/Newsletter"

async function seedProjectsAndGoal(page: Page): Promise<void> {
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
    Object.assign(plugin.settings, {
      projectsFolder: "Projects",
      projectBoardView: "board",
      goalFeatureEnabled: true,
      goalsFolder: "Goals",
    })
    await plugin.saveSettings()
  }, PLUGIN_ID)
  await createNotes(page, {
    "Goals/Open the school.md":
      "---\nstatus: in-progress\n---\n## Purpose\nTeach practical skills\n\n## Success line\n100 students enrolled\n",
    // A new project goes to the top of the list, so the one made first is below.
    [`${PROJECTS}/Newsletter.md`]: "---\nstatus: todo\n---\n",
    [`${PROJECTS}/Course site.md`]:
      `---\nstatus: todo\ngoal: "[[Goals/Open the school]]"\nai_instructions: "[[${ROOM_COURSE}/AGENTS]]"\n---\n`,
    [`${ROOM_COURSE}/AGENTS.md`]: "---\ntitle: Rules\n---\nWrite in clear plain sentences.\n",
    [`${ROOM_COURSE}/MEMORY.md`]: "---\ntitle: Memory\n---\n## Added by AI\n- Short examples work best.\n",
    [`${TASK_FOLDER}/Draft welcome post.md`]: '---\ntags:\n  - task\nproject: "[[Course site]]"\n---\n[[Welcome outline]]\n',
    "Notes/Welcome outline.md": "---\ntitle: Welcome outline\n---\nCourse introduction.\n",
  })
}

const projectRows = (page: Page) => botView(page).locator(".bot-view__row[data-project]")
const projectRow = (page: Page, name: string) => botView(page).locator(".bot-view__row[data-project]", { hasText: name })

async function readPins(page: Page): Promise<string[] | undefined> {
  return page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { loadData(): Promise<{ pinnedProjects?: string[] }> }
    return (await plugin.loadData()).pinnedProjects
  }, PLUGIN_ID)
}

async function chooseProjectMenu(page: Page, projectName: string, itemText: string): Promise<void> {
  const row = projectRow(page, projectName)
  await row.hover()
  await row.locator(".bot-view__more").click()
  await page.locator(".menu .menu-item", { hasText: itemText }).click()
}

test.describe("Open project tabs and pin projects from the menu", () => {
  test("the menu pins a project to the top, opens its rules, memory and goal in place without making missing notes, and deletes it", async ({
    obsidian,
    home,
  }) => {
    const { page, vaultDir } = obsidian
    await enableAiTasks(page, writeFakeAgent(home!).cli)
    await page.setViewportSize({ width: 1440, height: 900 })
    await seedProjectsAndGoal(page)
    await openTaskChute(page)
    await page.locator('.taskchute-view-root [data-screen="bots"]').click()

    await expect(projectRows(page)).toHaveCount(2)
    await expect(projectRows(page).first()).toContainText("Course site")
    await expect(projectRows(page).nth(1)).toContainText("Newsletter")

    // Pin Newsletter -> moves ahead of Course site and persists in settings.
    await chooseProjectMenu(page, "Newsletter", "Pin")
    await expect(projectRows(page).first()).toContainText("Newsletter")
    await expect(projectRows(page).first()).toHaveAttribute("data-pinned", "true")
    await expect.poll(() => readPins(page)).toEqual(["Projects/Newsletter.md"])

    // Open memory on Newsletter (which has no AI room yet): opens Rules & memory targeting Memory, creating zero files.
    await chooseProjectMenu(page, "Newsletter", "Open memory")
    const screen = botView(page).locator(".project-screen")
    await expect(screen.locator('.project-screen__tabs [data-tab="rules-memory"]')).toHaveClass(/is-active/)
    await expect(screen.locator('[data-section="memory"]')).toHaveClass(/is-targeted/)
    await expect(screen.locator('[data-section="rules"]')).toContainText("No rules written yet.")
    await expect(screen.locator('[data-section="memory"]')).toContainText("No memory recorded yet.")
    expect(fs.existsSync(path.join(vaultDir, ROOM_NEWSLETTER))).toBe(false)

    // Goal tab on Newsletter shows calm unlinked empty state.
    await screen.locator('.project-screen__tabs [data-tab="goal"]').click()
    await expect(screen.locator(".tc-project-goal")).toContainText("No goal is linked to this project yet.")

    // Open rules on Course site: shows AGENTS.md and MEMORY.md in place without opening any markdown tab.
    await chooseProjectMenu(page, "Course site", "Open rules")
    await expect(screen.locator('.project-screen__tabs [data-tab="rules-memory"]')).toHaveClass(/is-active/)
    await expect(screen.locator('[data-section="rules"]')).toHaveClass(/is-targeted/)
    await expect(screen.locator('[data-section="rules"]')).toContainText("Write in clear plain sentences.")
    await expect(screen.locator('[data-section="memory"]')).toContainText("Short examples work best.")
    expect(await page.evaluate(() => window.app.workspace.getLeavesOfType("markdown").length)).toBe(0)

    // Goal tab on Course site shows linked goal name, purpose, and success line.
    await screen.locator('.project-screen__tabs [data-tab="goal"]').click()
    await expect(screen.locator(".tc-project-goal")).toContainText("Open the school")
    await expect(screen.locator('[data-goal-part="purpose"]')).toContainText("Teach practical skills")
    await expect(screen.locator('[data-goal-part="success-line"]')).toContainText("100 students enrolled")

    // Project details switches back to the four-column Tasks board.
    await chooseProjectMenu(page, "Course site", "Project details")
    await expect(screen.locator('.project-screen__tabs [data-tab="tasks"]')).toHaveClass(/is-active/)
    await expect(screen.locator(".project-screen__column")).toHaveCount(4)
    await expect(screen.locator(".project-screen__card", { hasText: "Draft welcome post" })).toBeVisible()

    await screen.locator('.project-screen__tabs [data-tab="materials"]').click()
    await expect(screen.locator(".project-materials__row", { hasText: "Welcome outline" })).toBeVisible()
    await chooseProjectMenu(page, "Newsletter", "Project details")
    await expect(screen.locator(".project-screen__title")).toContainText("Newsletter")
    expect(fs.existsSync(path.join(vaultDir, ROOM_NEWSLETTER))).toBe(false)

    // Deleting the pinned Newsletter removes it from the list and clears its pinned entry.
    await chooseProjectMenu(page, "Newsletter", "Delete")
    await page.locator(".modal button", { hasText: "Delete" }).click()
    await expect(projectRows(page)).toHaveCount(1)
    await expect(projectRows(page).first()).toContainText("Course site")
    await expect(screen).toHaveCount(0)
    await expect.poll(() => readPins(page)).toEqual([])

    await chooseProjectMenu(page, "Course site", "Open memory")
    const panel = screen.locator(".tc-project-rules-memory")
    const updateMemory = (last: string) => page.evaluate(async ({ file, last }) => {
      const vault = window.app.vault as unknown as {
        getFileByPath(path: string): unknown
        modify(file: unknown, content: string): Promise<void>
      }
      await vault.modify(vault.getFileByPath(file), "A line of memory.\n\n".repeat(80) + last)
    }, { file: `${ROOM_COURSE}/MEMORY.md`, last })
    await updateMemory("First version")
    await expect(panel).toContainText("First version")
    await panel.evaluate((el) => { el.scrollTop = 480 })
    await expect.poll(() => panel.evaluate((el) => el.scrollTop)).toBe(480)
    await updateMemory("Second version")
    await expect(panel).toContainText("Second version")
    await expect.poll(() => panel.evaluate((el) => el.scrollTop)).toBe(480)
  })

  test("pins follow renames and forget deleted projects after reload before either screen opens", async ({ obsidian }) => {
    const { page } = obsidian
    const original = ["Projects/First.md", "Projects/Second.md"]
    const renamed = "Projects/Renamed.md"
    const note = "---\nstatus: todo\n---\n"
    await createNotes(page, { [original[0]]: note, [original[1]]: note })
    const result = await page.evaluate(async ({ id, original, renamed, note }) => {
      const plugins = window.app.plugins as typeof window.app.plugins & { enablePlugin(id: string): Promise<void> }
      type Plugin = { settings: { projectsFolder: string; pinnedProjects: string[] }; saveSettings(): Promise<void> }
      const previous = plugins.plugins[id] as Plugin
      previous.settings.projectsFolder = "Projects"
      previous.settings.pinnedProjects = original
      await previous.saveSettings()
      await plugins.disablePlugin(id)
      await plugins.enablePlugin(id)
      const current = plugins.plugins[id] as Plugin
      const vault = window.app.vault as unknown as {
        getFileByPath(path: string): unknown
        rename(file: unknown, path: string): Promise<void>
        delete(file: unknown): Promise<void>
        create(path: string, content: string): Promise<unknown>
      }
      const loaded = [...current.settings.pinnedProjects]
      await vault.rename(vault.getFileByPath(original[0]), renamed)
      await vault.delete(vault.getFileByPath(original[1]))
      await vault.create(original[1], note)
      return { loaded, unloaded: previous.settings.pinnedProjects, current: current.settings.pinnedProjects }
    }, { id: PLUGIN_ID, original, renamed, note })
    expect(result.loaded).toEqual(original)
    expect(result.unloaded).toEqual(original)
    expect(result.current).toEqual([renamed])
    await expect.poll(() => readPins(page)).toEqual([renamed])
  })

  test("without Pro, the project screen shows Tasks, Outputs and Goal without Rules and memory", async ({ obsidian }) => {
    const { page } = obsidian
    await page.setViewportSize({ width: 1440, height: 900 })
    await seedProjectsAndGoal(page)
    await openTaskChute(page)
    const view = page.locator(".taskchute-view-root")
    await view.locator(".drawer-toggle").click()
    await view.locator('.navigation-nav-item[data-section="projects"]').click()
    await page.locator(".project-board-card", { hasText: "Course site" }).click()

    const tabs = page.locator(".project-screen__tabs [data-tab]")
    await expect(tabs).toHaveText(["Tasks", "Outputs", "Goal"])
    await page.locator('.project-screen__tabs [data-tab="goal"]').click()
    await expect(page.locator('[data-goal-part="purpose"]')).toContainText("Teach practical skills")
    await expect(page.locator('[data-goal-part="success-line"]')).toContainText("100 students enrolled")
  })
})
