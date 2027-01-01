import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"
import { reply, writeFakeAgent, writes } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

// LEV-423: the chats of a project and the files they wrote are kept in the
// vault, for its materials, its cards and the other computers.
test.use({ isolatedHome: true })

const TASK = `${TASK_FOLDER}/Draft the page.md`
const PROJECT = "Projects/Course site.md"
const CHATS = "TaskChute/AI/Chats"

async function setUp(page: Page): Promise<void> {
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
    Object.assign(plugin.settings, { projectsFolder: "Projects", projectBoardView: "board" })
    await plugin.saveSettings()
  }, PLUGIN_ID)
  await createNotes(page, {
    [PROJECT]: "---\nstatus: todo\n---\n",
    [TASK]: ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, 'project: "[[Course site]]"', "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Draft it.", ""].join("\n"),
  })
}

async function openProject(page: Page): Promise<void> {
  await page.locator(".taskchute-view-root .drawer-toggle").click()
  await page.locator('.taskchute-view-root .navigation-nav-item[data-section="projects"]').click()
  await page.locator(".project-board-card", { hasText: "Course site" }).click()
  await expect(page.locator(".project-screen__title")).toHaveText("📁 Course site")
}

test("what a task's chat wrote is on top of the materials, and its card opens the chat", async ({ obsidian, home }, testInfo) => {
  const { page, vaultDir } = obsidian
  const agent = writeFakeAgent(home!, {
    turns: [[...writes(path.join(vaultDir, "Headlines.md"), "1. Start today\n"), ...writes(path.join(home!, "outside.md"), "x"), reply("Written.")], [reply("Again."), "until-stopped"]],
  })
  await enableAiTasks(page, agent.cli)
  await setUp(page)
  await openTaskChute(page)
  await taskRow(page, TASK).locator(".play-stop-button").click()
  await expect(page.locator(".ai-chat__reply")).toHaveText("Written.", { timeout: 20_000 })

  const kept = () => fs.readdirSync(path.join(vaultDir, CHATS)).map((name) => fs.readFileSync(path.join(vaultDir, CHATS, name), "utf8"))
  await expect.poll(() => kept().join()).toContain('"succeeded"')
  expect(kept()).toHaveLength(1)
  // Neither what was said nor where this computer keeps things.
  expect(kept()[0]).not.toContain("Written.")
  expect(kept()[0]).not.toContain(vaultDir)
  expect(kept()[0]).not.toContain("outside")

  await openProject(page)
  await page.locator('.project-screen__tabs [data-tab="materials"]').click()
  const rows = page.locator(".project-materials__row")
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText("HeadlinesDraft the page · Made by Claude Code")
  await page.locator(".project-materials__header button").click()
  await page.locator(".menu-item", { hasText: "Made by AI" }).click()
  await expect(rows).toHaveCount(1)
  await page.screenshot({ path: testInfo.outputPath("outputs.png") })

  await page.locator('.project-screen__tabs [data-tab="tasks"]').click()
  await page.locator(".project-screen__card", { hasText: "Draft the page" }).click()
  const pill = page.locator(".task-card-dialog__pill")
  await expect(pill).toHaveText(/^Claude Code · Today \d+:\d\d Succeeded$/)
  await page.screenshot({ path: testInfo.outputPath("card.png") })
  await page.evaluate(() => (window.app as unknown as { workspace: { detachLeavesOfType(type: string): void } }).workspace.detachLeavesOfType("taskchute-ai-chat"))
  await pill.click()
  await expect(page.locator(".task-card-dialog")).toHaveCount(0)
  await expect(page.locator(".ai-chat__name")).toHaveText("Draft the page")

  // While it answers, the card says so.
  await page.locator(".ai-chat__input").fill("More")
  await page.locator(".ai-chat__input").press("Enter")
  await expect(page.locator(".ai-chat__reply").last()).toHaveText("Again.")
  await page.locator(".project-screen__card", { hasText: "Draft the page" }).click()
  await expect(pill).toHaveText("Claude Code · Running")
})

test("a chat of another computer is listed, and shows the files it wrote", async ({ obsidian, home }, testInfo) => {
  const { page, vaultDir } = obsidian
  const agent = writeFakeAgent(home!)
  await enableAiTasks(page, agent.cli)
  await setUp(page)
  await createNotes(page, { "Docs/Prices.md": "---\nyear: 2026\n---\n10\n" })
  await openTaskChute(page)
  await openProject(page)
  await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
  await page.locator(".ai-chat__list-tab", { hasText: "📁 Course site" }).click()
  await expect(page.locator(".ai-chat__list-message")).toHaveText("“📁 Course site” has no chats yet.")

  // As a sync puts it there.
  fs.mkdirSync(path.join(vaultDir, CHATS), { recursive: true })
  const at = Date.now() - 3_600_000
  fs.writeFileSync(
    path.join(vaultDir, CHATS, "elsewhere.json"),
    JSON.stringify({ version: 1, id: "elsewhere", host: "codex", name: "Compare the prices", startedAt: at, updatedAt: at, project: PROJECT, status: "succeeded", outputs: [{ path: "Docs/Prices.md", at }] }),
  )
  const row = page.locator(".ai-chat__row:visible", { hasText: "Compare the prices" })
  await expect(row.locator(".ai-chat__elsewhere-tag")).toHaveText("Another computer", { timeout: 20_000 })
  await page.screenshot({ path: testInfo.outputPath("list.png") })
  await row.click()
  await expect(page.locator(".ai-chat__name")).toHaveText("Compare the prices")
  await expect(page.locator(".ai-chat__card")).toContainText("This chat was started on another computer")
  await expect(page.locator(".ai-chat__input")).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath("elsewhere.png") })
  await page.locator(".ai-chat__output", { hasText: "Prices" }).click()
  await expect
    .poll(() => page.evaluate(() => (window.app.workspace as unknown as { getActiveFile(): { path: string } | null }).getActiveFile()?.path))
    .toBe("Docs/Prices.md")

  // Back at the list, what is written of another chat does not bring it up again.
  await page.locator(".ai-chat__back").click()
  fs.writeFileSync(
    path.join(vaultDir, CHATS, "second.json"),
    JSON.stringify({ version: 1, id: "second", host: "codex", name: "Count the seats", startedAt: at, updatedAt: at, project: PROJECT, outputs: [] }),
  )
  await expect(page.locator(".ai-chat__row:visible", { hasText: "Count the seats" })).toBeVisible({ timeout: 20_000 })
  await expect(row).toBeVisible()
  await page.locator(".ai-chat__list-tab", { hasText: "All" }).click()
  await expect(page.locator('.ai-chat__group[data-note="Projects/Course site.md"]')).toContainText("Compare the prices")
  await page.locator(".ai-chat__list-nav").getByRole("button", { name: "Search" }).click()
  await page.locator(".ai-chat__list-search input").fill("prices")
  await expect(row).toBeVisible()
  await page.locator(".ai-chat__list-search input").fill("nothing like it")
  await expect(row).toHaveCount(0)
})
