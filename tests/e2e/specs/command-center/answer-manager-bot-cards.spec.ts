import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { enableAiTasks, todayKey } from "../../helpers/aiTask"

// LEV-502 with the real Claude Code: the manager bot's morning patrol leaves
// cards and next moves in TaskChute/AI/Items; a card's answer goes back to
// the bot's conversation (--resume) and its reply shows on the card; a next
// move becomes a task. Skipped where `claude` is not installed.

function findClaude(): string {
  try {
    return execFileSync("which", ["claude"], { encoding: "utf8" }).split(/\r?\n/)[0].trim()
  } catch {
    return ""
  }
}

async function createNote(page: Page, file: string, data: string): Promise<void> {
  await page.evaluate(
    async ([target, body]) => {
      const vault = window.app.vault as unknown as {
        getAbstractFileByPath(p: string): unknown
        createFolder(p: string): Promise<unknown>
        create(p: string, d: string): Promise<unknown>
      }
      const parts = target.split("/").slice(0, -1)
      for (let i = 1; i <= parts.length; i++) {
        const folder = parts.slice(0, i).join("/")
        if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
      }
      await vault.create(target, body)
    },
    [file, data] as const,
  )
}

test("the manager's patrol leaves cards and next moves; answers reach it; a move becomes a task", async ({ obsidian }) => {
  test.setTimeout(420_000)
  const claude = findClaude()
  test.skip(process.env.TASKCHUTE_E2E_REAL_CLAUDE !== "1", "set TASKCHUTE_E2E_REAL_CLAUDE=1 to run against the real CLI")
  test.skip(!claude, "Claude Code is not installed")
  const { page, vaultDir } = obsidian
  await enableAiTasks(page, claude)
  await page.evaluate(async () => {
    const plugin = window.app.plugins.plugins["taskchute-plus"] as {
      settings: { projectsFolder?: string }
      saveSettings(): Promise<void>
    }
    plugin.settings.projectsFolder = "Projects"
    await plugin.saveSettings()
  })
  const today = await todayKey(page)
  await createNote(page, "Projects/Site.md", "---\nstatus: in-progress\n---\n\n## 目的\n\nSell more\n")
  await createNote(page, "TaskChute/Tasks/Write FAQ.md", `---\ntags:\n  - task\ntarget_date: "2026-12-01"\nproject: "[[Site]]"\n---\n`)
  await createNote(page, "TaskChute/Tasks/Reply to Ken.md", `---\ntags:\n  - task\ntarget_date: "${today}"\n---\n`)

  await page.evaluate(() => window.app.commands.executeCommandById("taskchute-plus:open-command-center"))
  const home = page.getByTestId("tc-bot-home")
  await expect(home).toBeVisible()
  await home.getByTestId("tc-bot-make-mothership").click()
  await expect(home.getByTestId("tc-bot-make-mothership")).toHaveCount(0)

  await home.getByTestId("tc-bot-run-patrol").click()
  await expect(home.getByTestId("tc-bot-card").first()).toBeVisible({ timeout: 180_000 })
  const items = fs.readdirSync(path.join(vaultDir, "TaskChute", "AI", "Items"))
  expect(items.length).toBeGreaterThan(0)
  expect(fs.readdirSync(path.join(vaultDir, "TaskChute", "AI", "Bots", "manager", "runs")).length).toBe(1)

  // Answer the first card: the bot replies on it.
  const card = home.getByTestId("tc-bot-card").first()
  await card.getByTestId("tc-bot-choice").first().click()
  await expect(home.getByTestId("tc-bot-reply").first()).toBeVisible({ timeout: 150_000 })

  // A next move becomes a task.
  const suggestion = home.getByTestId("tc-bot-suggestion").first()
  if ((await suggestion.count()) > 0) {
    const before = fs.readdirSync(path.join(vaultDir, "TaskChute", "Tasks")).length
    await suggestion.getByTestId("tc-bot-make-task").click()
    await expect.poll(() => fs.readdirSync(path.join(vaultDir, "TaskChute", "Tasks")).length).toBe(before + 1)
  }
})
