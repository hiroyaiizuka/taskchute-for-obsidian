import fs from "node:fs"
import path from "node:path"
import { expect, type Locator, type Page, type TestInfo } from "@playwright/test"
import { PLUGIN_ID, openTaskChute } from "./aiTask"
import { createNotes } from "./vault"

export const botView = (page: Page): Locator => page.locator(".bot-view")
export const PROJECT = "Projects/Course site.md"
export const TASK = "TaskChute/Task/Add the FAQ.md"

/** A Bot that looks after one project, which has a task nothing has happened to since 12/15. */
export async function makeBot(page: Page): Promise<void> {
  // Wide enough for the chat beside what the Bot does.
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
    Object.assign(plugin.settings, { projectsFolder: "Projects" })
    await plugin.saveSettings()
  }, PLUGIN_ID)
  await createNotes(page, {
    [PROJECT]: "---\nstatus: in-progress\n---\nThe page of the course.\n",
    [TASK]: '---\ntags:\n  - task\nproject: "[[Course site]]"\ntarget_date: "2026-12-15"\n---\n',
    "TaskChute/Task/Collect questions.md": '---\ntags:\n  - task\nproject: "[[Course site]]"\nparent_task: "[[Add the FAQ]]"\n---\n',
  })
  await openTaskChute(page)
  await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  // Not in the window: that begins a chat as well.
  await page.evaluate(
    async ({ id, project }) => {
      const { bots } = window.app.plugins.plugins[id] as {
        bots: { store: { create: (name: string, projects: string[]) => Promise<unknown> }; runner: { runHere: () => Promise<void> } }
      }
      await bots.store.create("Course site", [project])
      await bots.runner.runHere()
    },
    { id: PLUGIN_ID, project: PROJECT },
  )
  const schedule = botView(page).locator('[data-section="schedule"] .bot-section__fold')
  await expect(schedule).toHaveAttribute("aria-expanded", "false")
  await schedule.click()
  await expect(botView(page).locator('[data-job="patrol"]')).toBeVisible()
}

/** Makes a Bot in the window, which is open. */
export async function createBot(page: Page, project: string, about = ""): Promise<void> {
  const modal = page.locator(".bot-create")
  if (project !== "All projects") await modal.getByLabel("Name").fill(project)
  await modal.getByLabel("Who it is").fill(about)
  await modal.getByRole("button", { name: "Link a project" }).click()
  await page.locator(".bot-projects .suggestion-item", { hasText: project }).click()
  await page.locator(".bot-projects__footer button").click()
  await expect(modal.locator(".bot-create__project")).toHaveText(project)
  await modal.locator(".form-button.create").click()
  await expect(modal).toBeHidden()
}

/** The first Bot's patrol had its time ten minutes ago, and Obsidian was open. */
export async function makePatrolDue(page: Page): Promise<void> {
  await page.evaluate(async (id) => {
    const { store } = (window.app.plugins.plugins[id] as {
      bots: { store: { bots: { id: string; jobs: unknown[] }[]; changeJob: (...args: unknown[]) => Promise<void> } }
    }).bots
    const at = new Date(Date.now() - 10 * 60_000)
    const pad = (value: number) => String(value).padStart(2, "0")
    await store.changeJob(store.bots[0], store.bots[0].jobs[0], { on: true, days: [at.getDay()], times: [`${pad(at.getHours())}:${pad(at.getMinutes())}`] })
    ;(window.app as unknown as { saveLocalStorage: (key: string, value: unknown) => void }).saveLocalStorage("taskchute-plus.bot-handled.v1", { [`${store.bots[0].id}:patrol`]: { at: at.getTime() - 60_000, times: `${at.getDay()} ${pad(at.getHours())}:${pad(at.getMinutes())}` } })
    window.dispatchEvent(new Event("focus"))
  }, PLUGIN_ID)
}

/** How many times it worked: only the last one is on the screen. */
export const runNotes = (vaultDir: string): number => fs.readdirSync(path.join(vaultDir, "TaskChute/AI/Bots/Course site/runs")).length

/** Starts the patrol from its menu. */
export async function runNow(page: Page): Promise<void> {
  await botView(page).locator('[data-job="patrol"]').getByRole("button", { name: "More" }).click()
  await page.locator(".menu-item", { hasText: "Run now" }).click()
}

/** The screen of the Bots after Obsidian opened again, whether or not it brought the screen back by itself. */
export async function showBots(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 })
  if (!(await botView(page).first().isVisible())) {
    await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-taskchute-view`)
    await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  }
  await expect(botView(page).locator(".ai-chat")).toBeVisible()
}

/**
 * Waits until what Obsidian keeps on this device (its local storage) has the text on the disk. Chromium writes it a few
 * seconds after it was saved, and an Obsidian that is killed before then loses it.
 */
export async function waitUntilOnDisk(testInfo: TestInfo, text: string): Promise<void> {
  const dir = testInfo.outputPath("run", "config", "Local Storage", "leveldb")
  // A value with a letter outside Latin-1 is there in two bytes each.
  const forms = [Buffer.from(text, "latin1"), Buffer.from(text, "utf16le")]
  const isThere = (): boolean =>
    fs.readdirSync(dir).filter((name) => /\.(log|ldb)$/.test(name)).some((name) => {
      const bytes = fs.readFileSync(path.join(dir, name))
      return forms.some((form) => bytes.includes(form))
    })
  await expect.poll(isThere, { message: `"${text}" on the disk`, timeout: 20_000 }).toBe(true)
}
