import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { createBot } from "../../helpers/bots"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"

// LEV-505: the screen of the Bots. A Bot is a folder of notes; its questions
// are notes too, and are answered here.
test.use({ isolatedHome: true })

const BOTS = "TaskChute/AI/Bots"
const ITEM = "TaskChute/AI/Items/c-stalled1.md"

async function seedProjects(page: Page): Promise<void> {
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
    Object.assign(plugin.settings, { projectsFolder: "Projects", projectBoardView: "board", goalFeatureEnabled: true, goalsFolder: "Goals" })
    await plugin.saveSettings()
  }, PLUGIN_ID)
  await createNotes(page, {
    "Goals/Publish the course.md": "---\nstatus: in-progress\n---\n",
    "Projects/Course site.md": '---\nstatus: todo\ngoal: "[[Publish the course]]"\n---\n',
    "Projects/Newsletter.md": "---\nstatus: todo\n---\n",
  })
}

const view = (page: Page) => page.locator(".bot-view")
const row = (page: Page, name: string) => view(page).locator(".bot-view__row", { hasText: name })

async function chooseFromMenu(page: Page, name: string, item: string): Promise<void> {
  await row(page, name).hover()
  await row(page, name).locator(".bot-view__more").click()
  await page.locator(".menu-item", { hasText: item }).click()
}

test("a Bot is made for a project, and its question is answered", async ({ obsidian, home }) => {
  const { page, vaultDir } = obsidian
  await enableAiTasks(page, writeFakeAgent(home!).cli)
  // Wide enough for what the Bot does beside the chat.
  await page.setViewportSize({ width: 1440, height: 900 })
  await seedProjects(page)
  await openTaskChute(page)
  await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  await view(page).locator(".bot-view__none button").click()
  await createBot(page, "Course site")
  await expect(view(page).locator('.bot-view__row[data-bot].is-shown [aria-current="page"]')).toHaveText("🤖 Course site")
  expect(fs.readFileSync(path.join(vaultDir, BOTS, "Course site/SOUL.md"), "utf8")).toContain("# Course site")
  const settings = await readJsonFile<{ id: string; projects: string[] }>(path.join(vaultDir, BOTS, "Course site/bot.json"))
  expect(settings.projects).toEqual(["Projects/Course site.md"])

  // As the Bot, on this or another device, writes it.
  await createNotes(page, {
    [ITEM]: `---\nschemaVersion: 1\nitemId: c-stalled1\nkind: card\nstatus: needs_you\ncreatedAt: "2026-12-22T00:00:00.000Z"\nbot: ${settings.id}\ndedupeKey: "stalled:Projects/Course site.md"\nquestion: Shall we go on this week?\noptions:\n  - This week\n  - Next week\nanswer:\nansweredAt:\nansweredVia:\n---\nNothing has moved since 12/15.\n`,
  })
  await view(page).locator('.bot-view__tabs [data-tab="home"]').click()
  const question = view(page).locator(".tc-bot-item-row", { hasText: "Shall we go on this week?" })
  await expect(question).toBeVisible()
  await expect(row(page, "Course site").first().locator(".bot-badge")).toHaveText("1")

  // Of another goal it is not shown.
  await view(page).locator(".bot-goal").click()
  await page.locator(".menu-item", { hasText: "Publish the course" }).click()
  await expect(question).toBeVisible()
  await expect(view(page).locator(".bot-goal__name")).toHaveText("🎯 Publish the course")

  await question.click()
  const card = view(page).locator(".tc-bot-item-card")
  await expect(card).toContainText("Nothing has moved since 12/15.")
  await card.getByRole("button", { name: "This week" }).click()
  await expect(card.locator(".tc-bot-item-card__waiting")).toBeVisible()
  await expect(row(page, "Course site").first().locator(".bot-badge")).toBeHidden()
  const answered = fs.readFileSync(path.join(vaultDir, ITEM), "utf8")
  expect(answered).toContain("status: in_progress")
  expect(answered).toContain("answer: This week")
  expect(answered).toContain("answeredVia: ui")
})

test("a Bot is renamed, archived and deleted, and a project is shown in its place", async ({ obsidian, home }) => {
  const { page, vaultDir } = obsidian
  await enableAiTasks(page, writeFakeAgent(home!).cli)
  // Wide enough for what the Bot does beside the chat.
  await page.setViewportSize({ width: 1440, height: 900 })
  await seedProjects(page)
  await openTaskChute(page)
  await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  await view(page).locator(".bot-view__heading").first().locator("button").click()
  await createBot(page, "All projects")

  await view(page).getByRole("button", { name: "Notes", exact: true }).click()
  const memory = view(page).locator('textarea[data-note="MEMORY.md"]')
  await memory.fill("The course opens in January.")
  await memory.blur()
  const file = (name: string) => path.join(vaultDir, BOTS, name, "MEMORY.md")
  await expect.poll(() => fs.readFileSync(file("Bot 1"), "utf8")).toBe("The course opens in January.")

  await chooseFromMenu(page, "Bot 1", "Rename")
  await page.locator(".modal input").fill("Manager")
  await page.locator(".modal .form-button.create").click()
  await expect(view(page).locator('.bot-view__row[data-bot].is-shown [aria-current="page"]')).toHaveText("🤖 Manager")
  expect(fs.existsSync(file("Manager"))).toBe(true)

  await chooseFromMenu(page, "Manager", "Codex")
  await expect.poll(async () => (await readJsonFile<{ host: string }>(path.join(vaultDir, BOTS, "Manager/bot.json"))).host).toBe("codex")
  await chooseFromMenu(page, "Manager", "Delete")
  await expect(page.locator(".modal")).toContainText("Manager")
  await page.locator(".modal").getByRole("button", { name: "Cancel" }).click()
  await expect(page.locator(".modal")).toBeHidden()
  await expect(view(page).locator('.bot-view__row[data-bot].is-shown [aria-current="page"]')).toHaveText("🤖 Manager")
  expect(fs.readFileSync(file("Manager"), "utf8")).toBe("The course opens in January.")

  await row(page, "Newsletter").locator(".bot-view__open").click()
  await expect(view(page).locator(".project-conversation .ai-chat__input")).toBeVisible()
  await chooseFromMenu(page, "Newsletter", "Project details")
  await expect(view(page).locator(".project-screen__title")).toHaveText("📁 Newsletter")
  await expect(view(page).locator(".project-screen__column")).toHaveCount(4)

  await chooseFromMenu(page, "Manager", "Archive")
  await expect(row(page, "Manager")).toHaveClass(/is-archived/)
  await chooseFromMenu(page, "Manager", "Delete")
  await page.locator(".modal button", { hasText: "Delete" }).click()
  await expect(row(page, "Manager")).toHaveCount(0)
  expect(fs.existsSync(file("Manager"))).toBe(false)
})
