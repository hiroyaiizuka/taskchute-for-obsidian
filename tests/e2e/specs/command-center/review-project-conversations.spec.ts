import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"

// LEV-423 + LEV-422 with the real Claude Code: an AI started from a project's
// + in the command center leaves a thread note; when it ends, its
// conversation is asked (reply-only, in a copy) for a summary and what to
// remember, and the workspace lists it under past conversations.
// Skipped where `claude` is not installed.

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

function threadNotes(vaultDir: string): { file: string; text: string }[] {
  const folder = path.join(vaultDir, "TaskChute", "AI", "Threads")
  if (!fs.existsSync(folder)) return []
  return fs.readdirSync(folder).map((file) => ({ file, text: fs.readFileSync(path.join(folder, file), "utf8") }))
}

test("a project's AI leaves a thread with a summary, listed in the workspace", async ({ obsidian }) => {
  test.setTimeout(300_000)
  const claude = findClaude()
  test.skip(process.env.TASKCHUTE_E2E_REAL_CLAUDE !== "1", "set TASKCHUTE_E2E_REAL_CLAUDE=1 to run against the real CLI")
  test.skip(!claude, "Claude Code is not installed")
  const { page, vaultDir } = obsidian
  await enableAiTasks(page, claude, "terminal")
  await page.evaluate(async () => {
    const plugin = window.app.plugins.plugins["taskchute-plus"] as {
      settings: { projectsFolder?: string }
      saveSettings(): Promise<void>
    }
    plugin.settings.projectsFolder = "Projects"
    await plugin.saveSettings()
  })
  await createNote(page, "Projects/Site.md", "---\nstatus: in-progress\n---\n\n## 目的\n\nSell more\n")
  await page.evaluate(() => window.app.commands.executeCommandById("taskchute-plus:open-command-center"))
  const center = page.locator(".tc-command-center")
  const project = center.locator(".tc-cc__item--project").filter({ hasText: "Site" })
  await project.hover()
  await project.getByTestId("tc-cc-project-plus").click()
  await expect(center.getByTestId("tc-cc-crumb")).toContainText("Site")

  await expect.poll(() => threadNotes(vaultDir).length, { timeout: 30_000 }).toBe(1)
  // Let Claude Code answer its first message, then end the conversation.
  const runId = await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as {
      aiTaskManager: { getRuns(): { id: string; projectPath?: string; sessionId?: string }[] }
    }
    return plugin.aiTaskManager.getRuns().find((run) => run.projectPath === "Projects/Site.md")?.id ?? ""
  }, PLUGIN_ID)
  expect(runId).not.toBe("")
  await page.waitForTimeout(25_000)
  await page.evaluate(
    ([id, run]) => {
      const plugin = window.app.plugins.plugins[id] as { aiTaskManager: { stopRun(runId: string): void } }
      plugin.aiTaskManager.stopRun(run)
    },
    [PLUGIN_ID, runId] as const,
  )

  await expect
    .poll(() => /summary: (?!"")\S/u.test(threadNotes(vaultDir)[0]?.text ?? ""), { timeout: 150_000 })
    .toBe(true)
  const note = threadNotes(vaultDir)[0].text
  expect(note).toContain(`run_id: ${runId}`)
  expect(note).toContain('project: "[[Projects/Site]]"')
  expect(note).not.toMatch(/session_id|sessionId|\/Users\//u)

  await center.locator(".tc-cc__item--project").filter({ hasText: "Site" }).click()
  await expect(center.getByTestId("tc-pw-thread")).toHaveCount(1)
})
