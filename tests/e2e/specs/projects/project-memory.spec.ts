import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

// LEV-422: what is learned in one AI task of a project is given to the next.
test.use({ isolatedHome: true })

const FIRST = `${TASK_FOLDER}/Draft the page.md`
const SECOND = `${TASK_FOLDER}/Write the prices.md`
const ROOM = "TaskChute/AI/Projects/Course site"
const LEARNED = "Prices are shown without tax."

interface VaultApp {
  vault: { getFileByPath(path: string): { stat: { size: number } } | null }
  workspace: { getActiveFile(): { path: string } | null }
}

async function setUp(page: Page): Promise<void> {
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
    Object.assign(plugin.settings, { projectsFolder: "Projects" })
    await plugin.saveSettings()
  }, PLUGIN_ID)
  const today = await todayKey(page)
  const task = ["---", "tags: [task]", `target_date: "${today}"`, 'project: "[[Course site]]"', "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Do it.", ""].join("\n")
  await createNotes(page, { "Projects/Course site.md": "---\nstatus: todo\n---\n", [FIRST]: task, [SECOND]: task })
}

test("the second AI task of a project is given what was learned in the first", async ({ obsidian, home }, testInfo) => {
  const { page, vaultDir } = obsidian
  const agent = writeFakeAgent(home!, {
    turns: [[reply("Done. The prices are without tax.")]],
    answersTo: { "You look after the memory": JSON.stringify({ lines: [LEARNED] }) },
  })
  await enableAiTasks(page, agent.cli)
  await setUp(page)
  await openTaskChute(page)
  const button = (task: string) => taskRow(page, task).locator(".play-stop-button")
  await button(FIRST).click()
  await expect(page.locator(".ai-chat__reply")).toHaveText("Done. The prices are without tax.", { timeout: 20_000 })
  expect(agent.messages()[0]).not.toContain("# Project memory")
  const memory = path.join(vaultDir, ROOM, "MEMORY.md")
  expect(fs.existsSync(memory)).toBe(false)

  await button(FIRST).click()

  const notice = page.locator(".notice", { hasText: 'Added 1 line(s) to the memory of "Course site"' })
  await expect(notice).toBeVisible({ timeout: 20_000 })
  await page.screenshot({ path: testInfo.outputPath("added.png") })
  expect(fs.readFileSync(memory, "utf8")).toBe(`## Added by AI\n\n- ${LEARNED}\n`)
  expect(agent.messages()[1]).toContain("AI: Done. The prices are without tax.")

  // A line of the user's own goes along with it, and stays.
  fs.writeFileSync(memory, `Written by hand.\n\n${fs.readFileSync(memory, "utf8")}`)
  await expect.poll(() => page.evaluate((at) => (window.app as unknown as VaultApp).vault.getFileByPath(at)?.stat.size, `${ROOM}/MEMORY.md`)).toBe(fs.statSync(memory).size)
  await button(SECOND).click()
  await expect.poll(() => agent.messages().length, { timeout: 20_000 }).toBe(3)
  expect(agent.messages()[2]).toContain("# Project memory")
  expect(agent.messages()[2]).toContain(`- ${LEARNED}`)
  expect(agent.messages()[2]).toContain("Written by hand.")

  await notice.click()
  await expect.poll(() => page.evaluate(() => (window.app as unknown as VaultApp).workspace.getActiveFile()?.path)).toBe(`${ROOM}/MEMORY.md`)
})
