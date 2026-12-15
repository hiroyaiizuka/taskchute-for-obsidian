import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures"
import { openTaskChute } from "../helpers/aiTask"

// LEV-505: [司令塔 (n)] in today's header opens the command center; its badge
// counts the items waiting in TaskChute/AI/Items/; ↓ goes back to today.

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

test("today's header opens the command center, whose badge counts the items waiting", async ({ obsidian }) => {
  const { page } = obsidian
  await page.evaluate(async () => {
    const plugin = window.app.plugins.plugins["taskchute-plus"] as {
      settings: { projectsFolder?: string }
      saveSettings(): Promise<void>
    }
    plugin.settings.projectsFolder = "Projects"
    await plugin.saveSettings()
  })
  await createNote(page, "Projects/Site.md", "---\nstatus: in-progress\n---\n")
  await openTaskChute(page)

  const button = page.locator(".taskchute-view-root").getByTestId("tc-command-center-button")
  await expect(button).toBeVisible()
  // The board switch has no "Mixed" any more.
  await expect(page.locator('.ai-board-view-switch__segment[data-view="mixed"]')).toHaveCount(0)
  await expect(button.getByTestId("tc-command-center-badge")).toBeHidden()

  await createNote(
    page,
    "TaskChute/AI/Items/one.md",
    '---\nkind: card\nstatus: needs_you\nbot: manager\ntitle: "Do this week?"\nchoices: ["Yes", "No"]\ncreated: "2026-12-16T07:30:00.000Z"\n---\n',
  )
  await expect(button.getByTestId("tc-command-center-badge")).toHaveText("1")

  await button.click()
  const center = page.locator(".tc-command-center")
  await expect(center).toBeVisible()
  await expect(center.locator(".tc-cc__nav")).toContainText("Bots")
  await expect(center.locator(".tc-cc__item--project")).toContainText("Site")
  expect(await page.evaluate(() => window.app.workspace.getLeavesOfType("taskchute-view").length)).toBe(0)

  await center.getByTestId("tc-screen-down").click()
  await expect(page.locator(".taskchute-view-root")).toBeVisible()
  expect(await page.evaluate(() => window.app.workspace.getLeavesOfType("taskchute-command-center").length)).toBe(0)
})
