import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"

// LEV-434: the list of chats shows those of the screen beside it, or all of
// them by what they are about, and a chat about a project is handed its AI
// instructions.
test.use({ isolatedHome: true })

const TASK = `${TASK_FOLDER}/Write the outline.md`

async function seed(page: Page): Promise<void> {
  const today = await todayKey(page)
  await page.evaluate(
    async ([id, tasks, day]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
      Object.assign(plugin.settings, { projectsFolder: "Projects", projectBoardView: "board", goalFeatureEnabled: true, goalsFolder: "Goals" })
      await plugin.saveSettings()
      const vault = window.app.vault as unknown as {
        createFolder(path: string): Promise<unknown>
        create(path: string, data: string): Promise<unknown>
      }
      for (const folder of ["Projects", "Rooms", "Goals", tasks]) await vault.createFolder(folder).catch(() => undefined)
      await vault.create("Rooms/AGENTS.md", "Answer in one line.\n")
      await vault.create("Goals/Ship it.md", "---\nstatus: active\n---\n## Success line\n\nTen people signed up.\n")
      await vault.create("Projects/Course site.md", '---\nstatus: todo\ngoal: "[[Goals/Ship it]]"\nai_instructions: "[[Rooms/AGENTS]]"\n---\n')
      await vault.create("Projects/Newsletter.md", "---\nstatus: todo\n---\n")
      await vault.create(
        `${tasks}/Write the outline.md`,
        `---\ntags:\n  - task\nai_task: true\nproject: "[[Newsletter]]"\ntarget_date: "${day}"\n---\n## Prompt\n\nDraft it.\n`,
      )
    },
    [PLUGIN_ID, TASK_FOLDER, today] as const,
  )
  await page.waitForFunction(
    (paths) => {
      const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: unknown } | null } }
      return paths.every((path) => !!app.metadataCache.getCache(path)?.frontmatter)
    },
    [TASK, "Projects/Course site.md", "Projects/Newsletter.md"],
  )
}

const list = (page: Page) => page.locator(".ai-chat__list")
const titles = (page: Page) => list(page).locator(".ai-chat__row:visible .nav-file-title-content")
const projects = (page: Page) => list(page).locator(".ai-chat__group-name:visible")
const kind = (page: Page, id: string) => list(page).locator(`.ai-chat__kinds [data-kind="${id}"]`)

async function chooseProject(page: Page, name: string) {
  await kind(page, "projects").click()
  await list(page).getByRole("button", { name: "Add project" }).click()
  await page.locator(".menu .menu-item", { hasText: name }).click()
}

async function say(page: Page, text: string): Promise<void> {
  await page.locator(".ai-chat__input").fill(text)
  await page.locator(".ai-chat__input").press("Enter")
}

test("a chat about a project gets its instructions, and stays listed under it when the screen changes", async ({ obsidian, home }, testInfo) => {
  const { page } = obsidian
  const agent = writeFakeAgent(home!, { turns: [[reply("Two plans.")]] })
  await enableAiTasks(page, agent.cli)
  await seed(page)
  await openTaskChute(page)
  await page.locator(".taskchute-view-root .drawer-toggle").click()
  await page.locator('.taskchute-view-root .navigation-nav-item[data-section="projects"]').click()
  await page.locator(".project-board-card", { hasText: "Course site" }).click()
  await expect(page.locator(".project-screen__title")).toHaveText("📁 Course site")

  await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
  await expect(list(page).locator(".ai-chat__list-tabs")).toHaveCount(0)
  await chooseProject(page, "Course site")
  await expect(page.locator(".ai-chat__name")).toHaveText("Course site › Claude")
  await expect(page.locator(".ai-chat__passed button")).toHaveText(["Ship it", "AGENTS.md"])
  await page.screenshot({ path: testInfo.outputPath("new-project-chat.png") })

  await say(page, "Think about prices")
  await expect(page.locator(".ai-chat__reply")).toHaveText("Two plans.", { timeout: 20_000 })
  await expect(page.locator(".ai-chat__name")).toHaveText("Think about prices")
  const [prompt] = agent.received().filter(({ method }) => method === "session/prompt")
  expect(JSON.stringify(prompt.params)).toContain("Answer in one line.")
  expect(JSON.stringify(prompt.params)).toContain("Ten people signed up.")
  // What went along is not part of what the user said.
  await expect(page.locator('.ai-chat__item[data-kind="user"]')).toHaveText("Think about prices")

  await page.locator(".ai-chat__toggle-list").click()
  await expect(titles(page)).toHaveText(["Think about prices"])
  await page.screenshot({ path: testInfo.outputPath("project-screen-chats.png") })

  await openTaskChute(page)
  await expect(titles(page)).toHaveText(["Think about prices"])
  await taskRow(page, TASK).locator(".play-stop-button").click()
  await expect(page.locator(".ai-chat__reply")).toHaveText("Two plans.", { timeout: 20_000 })
  await page.locator(".ai-chat__toggle-list").click()
  await expect(projects(page)).toHaveText(["📁 Newsletter", "📁 Course site"])
  await expect(kind(page, "projects")).toHaveAttribute("aria-pressed", "true")
  await expect(titles(page)).toHaveText(["Write the outline", "Think about prices"])
  await page.screenshot({ path: testInfo.outputPath("all-chats.png") })

  // Folded, it stays so; a renamed project keeps its chats.
  await projects(page).filter({ hasText: "Newsletter" }).click()
  await expect(titles(page)).toHaveText(["Think about prices"])
  await page.evaluate(async () => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(path: string): unknown }
      fileManager: { renameFile(file: unknown, path: string): Promise<void> }
    }
    await app.fileManager.renameFile(app.vault.getAbstractFileByPath("Projects/Course site.md"), "Projects/Lessons.md")
  })

  await expect(projects(page)).toHaveText(["📁 Newsletter", "📁 Lessons"])

  // Closed, the chat is a past one, under the project it was started in.
  await list(page).locator(".ai-chat__row:visible", { hasText: "Think about prices" }).hover()
  await list(page).locator(".ai-chat__row:visible", { hasText: "Think about prices" }).getByRole("button", { name: "Stop and close" }).click()
  await page.locator(".modal-container .taskchute-confirm-modal").getByRole("button", { name: "Stop and close" }).click()
  await expect(list(page).locator('[data-note="Projects/Lessons.md"] .ai-chat__row[data-session]')).toContainText("Think about prices", { timeout: 20_000 })
  await expect(projects(page)).toHaveText(["📁 Newsletter", "📁 Lessons"])
  await list(page).locator(".ai-chat__row[data-session]", { hasText: "Think about prices" }).click()
  await expect(page.locator(".ai-chat__started")).toContainText("today", { timeout: 20_000 })
  // The note the instructions were in is gone, and is not made again.
  await page.evaluate(async () => {
    const vault = window.app.vault as unknown as { getAbstractFileByPath(path: string): unknown; delete(file: unknown): Promise<void> }
    await vault.delete(vault.getAbstractFileByPath("Rooms/AGENTS.md"))
  })
  await page.locator(".ai-chat__passed button", { hasText: "AGENTS.md" }).click()
  const gone = page.locator(".notice", { hasText: "This note no longer exists." })
  await expect(gone).toBeVisible()
  expect(await page.evaluate(() => (window.app.vault as unknown as { getAbstractFileByPath(path: string): unknown }).getAbstractFileByPath("Rooms/AGENTS.md"))).toBeNull()

  // It lies over the top right, and stays for as long as the mouse is on it: pressed, it goes.
  await gone.click()
  await expect(gone).toHaveCount(0)

  // Found by a word of the user's, not by one of the instructions.
  await page.locator(".ai-chat__toggle-list").click()
  await list(page).getByRole("button", { name: "Search", exact: true }).click()
  const search = list(page).locator(".ai-chat__list-search input")
  await expect(search).toBeFocused()
  await search.fill("prices")
  await expect(titles(page)).toHaveText(["Think about prices"])
  await search.fill("line.")
  await expect(list(page).locator(".ai-chat__list-message")).toHaveText("No chats match.")
})

test("a chat about a project is started from its screen", async ({ obsidian, home }, testInfo) => {
  const { page } = obsidian
  const agent = writeFakeAgent(home!, { turns: [[reply("Two plans.")]] })
  await enableAiTasks(page, agent.cli)
  await seed(page)
  await openTaskChute(page)
  await page.locator(".taskchute-view-root .drawer-toggle").click()
  await page.locator('.taskchute-view-root .navigation-nav-item[data-section="projects"]').click()
  await page.locator(".project-board-card", { hasText: "Course site" }).click()

  const talk = page.locator(".project-screen__header").getByRole("button", { name: "Talk" })
  await talk.click()
  await expect(page.locator(".ai-chat__name")).toHaveText("Course site › Claude")
  await expect(page.locator(".ai-chat__input")).toBeFocused()
  await page.screenshot({ path: testInfo.outputPath("talk-from-project.png") })
  // Pressed again, the same chat is there with what was typed, once.
  await page.locator(".ai-chat__input").fill("Think")
  await talk.click()
  await expect(page.locator(".ai-chat__input")).toBeFocused()
  await expect(page.locator(".ai-chat__input")).toHaveValue("Think")
  await say(page, "Think about prices")
  await expect(page.locator(".ai-chat__reply")).toHaveText("Two plans.", { timeout: 20_000 })
  await expect(page.locator(".ai-chat__name")).toHaveText("Think about prices")

  // Another one, beside the one that goes on.
  await talk.click()
  await expect(page.locator(".ai-chat__name")).toHaveText("Course site › Claude")
})

test("a new chat is started from the list of all chats, in a project or in none", async ({ obsidian, home }, testInfo) => {
  const { page } = obsidian
  const agent = writeFakeAgent(home!, { turns: [[{ ask: "Publish" }, reply("Hi.")]] })
  await enableAiTasks(page, agent.cli)
  await seed(page)
  await openTaskChute(page)
  await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
  const plus = list(page).getByRole("button", { name: "Add project" })

  await kind(page, "projects").click()
  await plus.click()
  await expect(page.locator(".menu .menu-item-title")).toHaveText(["Course site", "Newsletter", "Create a new project"])
  await page.screenshot({ path: testInfo.outputPath("choose-project.png") })
  await page.locator(".menu .menu-item", { hasText: "Newsletter" }).click()
  await expect(page.locator(".ai-chat__name")).toHaveText("Newsletter › Claude")
  // It has no instructions to hand over.
  await expect(page.locator(".ai-chat__instructions")).toHaveCount(0)

  // Nothing was said in that one, so it is not kept in the list.
  await page.locator(".ai-chat__input").fill("Half a thought")
  await page.locator(".ai-chat__toggle-list").click()
  await expect(titles(page)).toHaveCount(0)
  // One about no project.
  await list(page).getByRole("button", { name: "New chat" }).first().click()
  await expect(page.locator(".ai-chat__name")).toHaveText("New chat")
  await expect(page.locator(".ai-chat__input")).toHaveValue("Half a thought")
  await say(page, "Look back at the week")
  await expect(page.locator(".ai-chat__permission")).toBeVisible({ timeout: 20_000 })
  await page.locator(".ai-chat__toggle-list").click()
  await expect(kind(page, "projects")).toHaveAttribute("aria-pressed", "true")
  await expect(kind(page, "sessions").locator(".ai-chat__kind-mark")).toBeVisible()
  await kind(page, "sessions").click()
  await expect(kind(page, "sessions")).toHaveAttribute("aria-pressed", "true")
  await expect(kind(page, "projects")).toBeVisible()
  await expect(projects(page)).toHaveCount(0)
  await expect(list(page).locator(".ai-chat__waiting-tag")).toHaveText("Needs you")
  await kind(page, "projects").click()
  await expect(titles(page)).toHaveCount(0)
  await expect(kind(page, "sessions")).toHaveAccessibleName(/Needs you/)
  await expect(kind(page, "sessions").locator(".ai-chat__kind-mark")).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath("waits-elsewhere.png") })

  await plus.click()
  await page.locator(".menu .menu-item", { hasText: "Create a new project" }).click()
  const dialog = page.locator(".modal.project-edit-modal")
  await dialog.locator("input").first().fill("Lesson videos")
  await dialog.locator("button.mod-cta, .form-button.create").first().click()
  await expect(page.locator(".ai-chat__name")).toHaveText("Lesson videos › Claude", { timeout: 20_000 })
})

test("a project without instructions says so in its new chat, and they are written from there", async ({ obsidian, home }) => {
  const { page } = obsidian
  const agent = writeFakeAgent(home!, { turns: [[reply("Fine.")]] })
  await enableAiTasks(page, agent.cli)
  await seed(page)
  await openTaskChute(page)
  await page.locator(".taskchute-view-root .drawer-toggle").click()
  await page.locator('.taskchute-view-root .navigation-nav-item[data-section="projects"]').click()
  await page.locator(".project-board-card", { hasText: "Newsletter" }).click()
  await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
  await chooseProject(page, "Newsletter")

  const passed = page.locator(".ai-chat__passed")
  await expect(passed).toContainText("No instructions yet")
  await passed.getByRole("button", { name: "Write" }).click()
  await page.locator(".modal textarea").first().fill("Write short sentences.")
  await page.locator(".modal").getByRole("button", { name: "Save", exact: true }).click()
  await expect(passed).toHaveCount(1)
  await expect(passed.getByRole("button")).toHaveText(["AGENTS.md"])

  await say(page, "Next issue")
  await expect(page.locator(".ai-chat__reply")).toHaveText("Fine.", { timeout: 20_000 })
  const [prompt] = agent.received().filter(({ method }) => method === "session/prompt")
  expect(JSON.stringify(prompt.params)).toContain("Write short sentences.")
})
