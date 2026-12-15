import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, taskRow, todayKey, writeFakeClaude, showBoard } from "../../helpers/aiTask"

// LEV-432: without a license, AI entry points say "Upgrade to TaskChute Plus
// Pro" — in the add-task modal, the ⚙ "Change task type", and (closable) in
// the ⚡ Actions editor. With a license nothing changes; on a phone nothing
// shows.

const TASK = `${TASK_FOLDER}/Write.md`

async function setUp(page: Page): Promise<void> {
  await page.evaluate(
    async ([folder, file, today]) => {
      const vault = window.app.vault as unknown as {
        getAbstractFileByPath(path: string): unknown
        createFolder(path: string): Promise<unknown>
        create(path: string, data: string): Promise<unknown>
      }
      if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
      await vault.create(file, ["---", "tags:", "  - task", `target_date: "${today}"`, "---", ""].join("\n"))
    },
    [TASK_FOLDER, TASK, await todayKey(page)] as const,
  )
  await page.waitForFunction((p) => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: unknown } | null } }
    return !!app.metadataCache.getCache(p)?.frontmatter
  }, TASK)
  await openTaskChute(page)
  // No browser opens during the test; the URL is recorded instead.
  await page.evaluate(() => {
    const opened: string[] = []
    ;(window as unknown as { __opened: string[] }).__opened = opened
    window.open = (url?: string | URL) => {
      opened.push(String(url))
      return null
    }
  })
}

async function openAddTask(page: Page) {
  await page.locator(".taskchute-view-root .add-task-button").click()
  const modal = page.locator(".modal-container .modal").last()
  await expect(modal.locator(".task-name-input, input").first()).toBeVisible()
  return modal
}

async function openActions(page: Page) {
  await taskRow(page, TASK).locator(".settings-task-button").click()
  await page.locator(".task-settings-tooltip .task-actions-menu-item").click()
  const modal = page.locator(".modal.task-actions-modal")
  await expect(modal).toBeVisible()
  return modal
}

test("without a license, the AI entry points offer Pro instead", async ({ obsidian }) => {
  const { page } = obsidian
  await setUp(page)

  // Add task: "AI task" is shown, picking it explains Pro and switches nothing.
  const add = await openAddTask(page)
  const ai = add.locator(".task-type-option--pro")
  await expect(ai).toHaveText("AI task")
  await ai.click()
  const prompt = add.locator(".taskchute-pro-upgrade")
  await expect(prompt).toContainText("Upgrade to TaskChute Plus Pro")
  await expect(add.locator(".ai-task-section")).toHaveCount(0)
  await prompt.getByRole("button", { name: "About TaskChute Plus Pro" }).click()
  expect(await page.evaluate(() => (window as unknown as { __opened: string[] }).__opened)).toEqual([
    "https://obsidian.levers.co.jp/howto/pro-license",
  ])
  await page.keyboard.press("Escape")

  // ⚙ → Change task type opens the same prompt in a dialog.
  await taskRow(page, TASK).locator(".settings-task-button").click()
  await page.locator(".task-settings-tooltip .task-change-type-pro").click()
  const dialog = page.locator(".modal.taskchute-pro-upgrade-modal")
  await expect(dialog.locator(".taskchute-pro-upgrade")).toBeVisible()
  // "Enter a license code" opens TaskChute's settings at "Pro settings", where the code goes.
  const ownWindow = page.context().waitForEvent("page", { timeout: 5000 }).catch(() => null)
  await dialog.getByRole("button", { name: "Enter a license code" }).click()
  const settingsPage = (await ownWindow) ?? page
  await expect(settingsPage.locator(".taskchute-license-code-item input")).toBeVisible()
  await expect
    .poll(() =>
      page.evaluate(
        () => (window.app as unknown as { setting: { activeTab?: { id?: string } | null } }).setting.activeTab?.id ?? "",
      ),
    )
    .toBe(PLUGIN_ID)
  await page.evaluate(() => (window.app as unknown as { setting: { close(): void } }).setting.close())
  await page.keyboard.press("Escape")

  // ⚡ Actions: a closable note, which stays closed.
  let actions = await openActions(page)
  const note = actions.locator(".taskchute-pro-upgrade.is-dismissible")
  await expect(note).toContainText("To start an AI task from an action")
  await note.locator(".taskchute-pro-upgrade__dismiss").click()
  await expect(note).toHaveCount(0)
  await actions.getByRole("button", { name: "Cancel" }).click()
  actions = await openActions(page)
  await expect(actions.locator(".taskchute-pro-upgrade")).toHaveCount(0)

  // Nothing of the AI runtime was started.
  expect(
    await page.evaluate((id) => (window.app.plugins.plugins[id] as { aiTaskManager?: unknown }).aiTaskManager === undefined, PLUGIN_ID),
  ).toBe(true)
})

test("with a license, nothing changes", async ({ obsidian }, testInfo) => {
  const { page } = obsidian
  await enableAiTasks(page, writeFakeClaude(testInfo.outputPath("bin"), "runs-until-killed"))
  await setUp(page)
  const add = await openAddTask(page)
  await expect(add.locator(".task-type-option--pro")).toHaveCount(0)
  await expect(add.locator('.task-type-option[data-task-type="ai"]')).toBeVisible()
  await page.keyboard.press("Escape")
  await showBoard(page, "human")
  const actions = await openActions(page)
  await expect(actions.locator(".taskchute-pro-upgrade")).toHaveCount(0)
})

test("on a phone, no upgrade prompt shows", async ({ obsidian }) => {
  const { page } = obsidian
  await page.evaluate(() => {
    ;(window.app as unknown as { emulateMobile(on: boolean): void }).emulateMobile(true)
  })
  await page.waitForFunction(() => document.body.classList.contains("is-mobile"))
  await page.waitForFunction(
    (id) => !!(window.app.plugins.plugins[id] as { settings?: unknown } | undefined)?.settings,
    PLUGIN_ID,
  )
  await setUp(page)
  const add = await openAddTask(page)
  await expect(add.locator(".task-type-group")).toHaveCount(0)
  await expect(add.locator(".taskchute-pro-upgrade")).toHaveCount(0)
  await page.keyboard.press("Escape")
  const actions = await openActions(page)
  await expect(actions.locator(".taskchute-pro-upgrade")).toHaveCount(0)
})
