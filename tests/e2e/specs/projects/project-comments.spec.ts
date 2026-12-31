import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { readJsonFile } from "../../helpers/readJsonFile"

const settings = `.obsidian/plugins/${PLUGIN_ID}/data.json`
const project = "TaskChute/Projects/Course site.md"
const note = "---\nstatus: todo\n---\n"
const button = ".project-screen-frame > .taskchute-day-comments-button"
const panel = ".project-screen-frame > .taskchute-day-comments-window"

async function change(page: Page, key: "projectCommentsEnabled" | "dayCommentsEnabled", value: boolean) {
  const popout = page.context().waitForEvent("page", { timeout: 3000 }).catch(() => null)
  await page.evaluate((id) => {
    window.app.setting.open()
    window.app.setting.openTabById(id)
  }, PLUGIN_ID)
  const preferences = (await popout) ?? page
  await preferences.waitForLoadState()
  const row = (name: string) => preferences.locator(".setting-item").filter({ has: preferences.getByText(name, { exact: true }) })
  await row("Advanced settings").click()
  const name = key === "dayCommentsEnabled" ? "Comments for the day" : "Show the comment button on projects"
  const toggle = row(name).locator(".checkbox-container")
  await toggle.click()
  await expect.poll(() => page.evaluate(([id, field]) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    return plugin.settings[field]
  }, [PLUGIN_ID, key] as const)).toBe(value)
  if (value) await expect(toggle).toHaveClass(/is-enabled/)
  else await expect(toggle).not.toHaveClass(/is-enabled/)
  if (key === "projectCommentsEnabled") await expect(page.locator(button)).toHaveJSProperty("hidden", !value)
  // Closing the popout during its redraw can raise "illegal access" even after the setting is saved.
  await toggle.evaluate(async (el) => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    await Promise.all(el.getAnimations({ subtree: true }).map((animation) => animation.finished))
  })
  if (preferences !== page && process.platform === "linux") {
    const close = preferences.locator([
      ".titlebar-button.mod-close:visible",
      ".titlebar .mod-close:visible",
      '.titlebar [aria-label="Close window" i]:visible',
      '.titlebar [aria-label="Close" i]:visible',
    ].join(","))
    await close.click()
  } else {
    await page.evaluate(() => window.app.setting.close())
  }
  if (preferences !== page) await expect.poll(() => preferences.isClosed()).toBe(true)
}

async function openProject(page: Page) {
  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator('.navigation-nav-item[data-section="projects"]').click()
  await page.locator(".project-board-card", { hasText: "Course site" }).click()
  await expect(page.locator(".project-screen__title")).toHaveText("📁 Course site")
}

test.describe("project comments", () => {
  test.use({ seedVault: { [project]: note } })

  test("the switch hides the button and keeps a post and draft, independently of today", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    await openProject(page)
    const comments = page.locator(panel)
    await expect(page.locator(button)).toBeHidden()
    await change(page, "dayCommentsEnabled", true)
    await expect(page.locator(button)).toBeHidden()
    await change(page, "projectCommentsEnabled", true)
    await page.locator(button).click()
    await expect(comments.getByText("Today", { exact: true })).toBeVisible()
    await change(page, "dayCommentsEnabled", false)
    await expect(comments.getByText("Today", { exact: true })).toHaveCount(0)
    const input = comments.locator("textarea")
    await input.fill("The outline is ready")
    await input.press("Enter")
    await expect(comments.locator("li")).toContainText("The outline is ready")
    await input.fill("Next lesson")
    const saved = fs.readFileSync(path.join(vaultDir, project), "utf8")
    expect(saved).toContain("The outline is ready")
    await change(page, "projectCommentsEnabled", false)
    await expect(page.locator(button)).toBeHidden()
    await expect(comments).toHaveCount(0)
    await change(page, "projectCommentsEnabled", true)
    await page.locator(button).click()
    await expect(input).toHaveValue("Next lesson")
    await expect(comments.locator("li")).toContainText("The outline is ready")
    expect(fs.readFileSync(path.join(vaultDir, project), "utf8")).toBe(saved)
  })

  test("the switch also reaches the open project inside the command center", async ({ obsidian, home }) => {
    const { page } = obsidian
    await page.setViewportSize({ width: 1440, height: 900 })
    await enableAiTasks(page, writeFakeAgent(home!).cli)
    await openTaskChute(page)
    await page.locator('.taskchute-view-root [data-screen="bots"]').click()
    const row = page.locator(`.bot-view__row[data-project="${project}"]`)
    await row.locator(".bot-view__open").click()
    await expect(page.locator(".bot-view .project-conversation .ai-chat__input")).toBeVisible()
    await row.hover()
    await row.locator(".bot-view__more").click()
    await page.locator(".menu .menu-item-title", { hasText: /^Project details$/ }).click()
    const toggle = page.locator(".bot-view").locator(button)
    await expect(toggle).toHaveCount(1)
    await expect(toggle).toBeHidden()
    await change(page, "projectCommentsEnabled", true)
    await toggle.click()
    await page.locator(panel).locator("textarea").fill("Draft")
    await change(page, "projectCommentsEnabled", false)
    await expect(toggle).toBeHidden()
    await change(page, "projectCommentsEnabled", true)
    await toggle.click()
    await expect(page.locator(panel).locator("textarea")).toHaveValue("Draft")
  })
})

test.describe("no previous project posts", () => {
  const previous = {
    dayCommentsEnabled: true,
    defaultReminderMinutes: 37,
    folderNames: { task: "Tasks", log: "Logs", review: "Reviews", project: "Projects", goal: "Goals" },
  }
  test.use({ seedVault: { [project]: note, [settings]: JSON.stringify(previous) } })

  test("an unset switch stays off across a plugin reload without a settings write", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    const check = async () => {
      await expect.poll(() => page.evaluate((id) => {
        const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
        const { projectCommentsEnabled, dayCommentsEnabled, defaultReminderMinutes } = plugin.settings
        return { projectCommentsEnabled, dayCommentsEnabled, defaultReminderMinutes }
      }, PLUGIN_ID)).toEqual({ projectCommentsEnabled: false, dayCommentsEnabled: true, defaultReminderMinutes: 37 })
      await openProject(page)
      await expect(page.locator(button)).toHaveJSProperty("hidden", true)
      expect(fs.readFileSync(path.join(vaultDir, settings), "utf8")).toBe(JSON.stringify(previous))
      expect(fs.readFileSync(path.join(vaultDir, project), "utf8")).toBe(note)
    }
    await check()
    const reloaded = await page.evaluate(async (id) => {
      window.app.workspace.detachLeavesOfType("taskchute-project")
      window.app.workspace.detachLeavesOfType("taskchute-view")
      const plugins = window.app.plugins as typeof window.app.plugins & { enablePlugin(id: string): Promise<void> }
      const original = plugins.plugins[id]
      await plugins.disablePlugin(id)
      await plugins.enablePlugin(id)
      return !!plugins.plugins[id] && plugins.plugins[id] !== original
    }, PLUGIN_ID)
    expect(reloaded).toBe(true)
    await check()
  })
})

test.describe("an upgrade with comments in the old project folder", () => {
  const before = note + "## Log\n- [[2026-01-05]]\n    - 💬 18:10 Opens on 1/31\n"
  const oldProject = "TaskChute/Project/Course site.md"
  test.use({ seedVault: { [oldProject]: before, [settings]: '{"dayCommentsEnabled":false}' } })

  test("keeps the button only until explicitly switched off, even across a restart", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    const saved = async () => (await readJsonFile<{ projectCommentsEnabled?: boolean }>(path.join(vaultDir, settings))).projectCommentsEnabled
    await expect.poll(() => page.evaluate((id) => {
      const plugin = window.app.plugins.plugins[id] as { settings: { projectCommentsEnabled?: boolean } }
      return plugin.settings.projectCommentsEnabled
    }, PLUGIN_ID)).toBe(true)
    expect(await saved()).toBeUndefined()
    await openProject(page)
    await page.locator(button).click()
    await expect(page.locator(panel)).toContainText("Opens on 1/31")
    await page.evaluate(async (id) => {
      const plugin = window.app.plugins.plugins[id] as { saveSettings(): Promise<void> }
      await plugin.saveSettings()
    }, PLUGIN_ID)
    await expect.poll(saved).toBe(true)
    await change(page, "projectCommentsEnabled", false)
    await expect.poll(saved).toBe(false)
    await obsidian.reopen()
    await openProject(obsidian.page)
    await expect(obsidian.page.locator(button)).toBeHidden()
    await expect.poll(saved).toBe(false)
    await change(obsidian.page, "projectCommentsEnabled", true)
    await obsidian.page.locator(button).click()
    await expect(obsidian.page.locator(panel)).toContainText("Opens on 1/31")
    expect(fs.readFileSync(path.join(vaultDir, oldProject), "utf8")).toBe(before)
  })
})
