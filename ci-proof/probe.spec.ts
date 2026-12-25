import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, aiRuns, completedTaskPaths, enableAiTasks, openTaskChute, readRunningTaskPaths, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

// Looks at what no spec of the repository looks at yet. Lives on ci/verify-map only.
test.use({ isolatedHome: true })

const AI = `${TASK_FOLDER}/Morning summary.md`
const OTHER = `${TASK_FOLDER}/Inbox review.md`

async function twoTasks(page: Page, at: string): Promise<void> {
  const head = ["---", "tags:", "  - task", `target_date: "${await todayKey(page)}"`]
  await createNotes(page, {
    [AI]: [...head, `scheduled_time: "${at}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Summarize the notes.", ""].join("\n"),
    [OTHER]: [...head, "---", ""].join("\n"),
  })
}

/** The preparation is done, and hands over only `waitMs` later. */
async function slowPreparation(page: Page, waitMs: number, changed?: string): Promise<void> {
  await page.evaluate(([id, wait, other]) => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(path: string): unknown }
      fileManager: { processFrontMatter(file: unknown, change: (frontmatter: Record<string, unknown>) => void): Promise<void> }
    }
    const { aiTaskManager: manager } = window.app.plugins.plugins[id as string] as { aiTaskManager: { prepareRun(...args: unknown[]): Promise<unknown> } }
    const prepare = manager.prepareRun.bind(manager)
    manager.prepareRun = async (...args) => {
      manager.prepareRun = prepare
      const prepared = await prepare(...args)
      if (other) await app.fileManager.processFrontMatter(app.vault.getAbstractFileByPath(other as string), (frontmatter) => { frontmatter.scheduled_time = "10:00" })
      ;(window as unknown as { preparing: boolean }).preparing = true
      await new Promise((resolve) => window.setTimeout(resolve, wait as number))
      ;(window as unknown as { preparing: boolean }).preparing = false
      return prepared
    }
  }, [PLUGIN_ID, waitMs, changed ?? ""] as const)
}
const preparing = (page: Page) => page.evaluate(() => (window as unknown as { preparing?: boolean }).preparing)


for (const entry of ["play", "time"] as const) {
  test(`a task deleted while its AI is prepared (${entry})`, async ({ obsidian, home }, testInfo) => {
    const { page, vaultDir } = obsidian
    const agent = writeFakeAgent(home!, { turns: [["until-stopped"]] })
    await enableAiTasks(page, agent.cli)
    await twoTasks(page, entry === "play" ? "23:59" : "00:00")
    await slowPreparation(page, 8_000)
    await openTaskChute(page)
    if (entry === "play") await taskRow(page, AI).locator(".play-stop-button").click()
    else await page.evaluate(() => void window.dispatchEvent(new Event("focus")))
    await expect.poll(() => preparing(page), { timeout: 15_000 }).toBe(true)
    await taskRow(page, AI).click({ button: "right" })
    await page.locator(".menu .menu-item", { hasText: "Delete task" }).click()
    await page.locator(".modal-container .mod-warning").click()
    await expect(taskRow(page, AI)).toHaveCount(0)
    expect(await preparing(page)).toBe(true)
    await expect.poll(() => preparing(page), { timeout: 15_000 }).toBe(false)
    await page.waitForTimeout(5_000)
    const see = async () => ({
      runs: (await aiRuns(page)).map(({ status }) => status), row: await rowState(taskRow(page, AI)), messages: agent.messages().length,
      timers: await readRunningTaskPaths(vaultDir), note: fs.existsSync(path.join(vaultDir, AI)), logged: await completedTaskPaths(vaultDir),
    })
    await page.screenshot({ path: testInfo.outputPath("deleted.png") })
    console.log(`SEEN ${entry} after the deletion ${JSON.stringify(await see())}`)
    if ((await aiRuns(page)).length === 0) return
    await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
    await page.waitForTimeout(1_000)
    if (await page.locator(".ai-chat__back").isVisible()) await page.locator(".ai-chat__back").click()
    await page.screenshot({ path: testInfo.outputPath("list.png") })
    await page.locator(".ai-chat__row", { hasText: "Morning summary" }).getByRole("button", { name: "Stop and close" }).click()
    await page.locator(".modal-container .taskchute-confirm-modal").getByRole("button", { name: "Stop and close" }).click()
    await page.waitForTimeout(4_000)
    await page.screenshot({ path: testInfo.outputPath("closed.png") })
    console.log(`SEEN ${entry} after Stop and close ${JSON.stringify(await see())}`)
  })
}

test("how long the preparation takes by itself", async ({ obsidian, home }) => {
  const { page } = obsidian
  await enableAiTasks(page, writeFakeAgent(home!, { turns: [["until-stopped"]] }).cli)
  await twoTasks(page, "23:59")
  await openTaskChute(page)
  await page.evaluate((id) => {
    const { aiTaskManager: manager } = window.app.plugins.plugins[id] as { aiTaskManager: { prepareRun(...args: unknown[]): Promise<unknown> } }
    const prepare = manager.prepareRun.bind(manager)
    manager.prepareRun = async (...args) => {
      const from = performance.now()
      try { return await prepare(...args) } finally { (window as unknown as { took: number }).took = performance.now() - from }
    }
  }, PLUGIN_ID)
  await taskRow(page, AI).locator(".play-stop-button").click()
  await expect.poll(() => rowState(taskRow(page, AI))).toBe("running")
  console.log(`SEEN preparation ${await page.evaluate(() => (window as unknown as { took: number }).took)} ms`)
})
