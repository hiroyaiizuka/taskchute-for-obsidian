import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { installAndReload, releasedMainJs } from "../../helpers/pluginUpdate"
import { pluginArtifactsDir } from "../../obsidian/paths"

// Only measures: what an update that does not reload the window leaves of a Bot's chat.
test.use({ isolatedHome: true })
const DRAFT = "Half written before the update"
const WAITS = "Sent while the AI works"
const chat = (page: Page) => botView(page).locator(".ai-chat")
const input = (page: Page) => chat(page).locator("textarea.ai-chat__input")
const manager = (page: Page) =>
  page.evaluate((id) => (window.app.plugins.plugins[id] as { aiTaskManager?: { runtimeApiVersion?: number } }).aiTaskManager?.runtimeApiVersion, PLUGIN_ID)

async function openBot(page: Page): Promise<void> {
  await openTaskChute(page)
  await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  await botView(page).locator(".bot-view__row[data-bot]", { hasText: "Course site" }).locator(".bot-view__open").click()
}

for (const works of [false, true]) {
  test(`from beta.20, ${works ? "the AI works and a message waits" : "only a draft"}`, async ({ obsidian, home }, testInfo) => {
    test.setTimeout(180_000)
    const { page, vaultDir } = obsidian
    const turns = works ? [[{ waitMs: 25_000 }, reply("First answer")], [reply("Second answer")]] : [[reply("First answer")]]
    const agent = writeFakeAgent(home!, { readable: true, turns })
    await installAndReload(page, vaultDir, await releasedMainJs("3.2.0-beta.20"))
    await enableAiTasks(page, agent.cli)
    const before = await manager(page)
    await makeBot(page)
    await page.evaluate(async (id) => {
      await (window.app.plugins.plugins[id] as unknown as { bots: { runner: { stopHere(): Promise<void> } } }).bots.runner.stopHere()
    }, PLUGIN_ID)
    await page.setViewportSize({ width: 1920, height: 900 })
    await chat(page).locator(".ai-chat__new").click()
    await page.locator(".menu .menu-item-title").filter({ hasText: /^Claude$/ }).first().click()
    await input(page).fill("How are things?")
    await input(page).press("Enter")
    if (works) {
      await expect.poll(() => agent.messages().length, { timeout: 20_000 }).toBe(1)
      await input(page).fill(WAITS)
      await input(page).press("Enter")
      await expect(input(page)).toHaveValue("")
    } else {
      await expect(chat(page).locator(".ai-chat__reply")).toHaveText("First answer", { timeout: 20_000 })
    }
    await input(page).fill(DRAFT)
    const starts = agent.starts().length

    let reloads = 0
    page.on("domcontentloaded", () => {
      reloads += 1
    })
    await installAndReload(page, vaultDir, path.join(pluginArtifactsDir(), "main.js"))
    await enableAiTasks(page, agent.cli)
    await page.waitForTimeout(3_000)
    await openBot(page)
    await page.waitForTimeout(3_000)
    const inputs = await input(page).count()
    const value = inputs === 1 ? await input(page).inputValue() : null
    const shown = await page.getByText(DRAFT).filter({ visible: true }).count()
    await page.screenshot({ path: testInfo.outputPath("after-update.png") })
    if (works) await page.waitForTimeout(35_000)
    const replies = await chat(page).locator(".ai-chat__reply").allTextContents()
    await page.screenshot({ path: testInfo.outputPath("later.png") })
    const waitsShown = await page.getByText(WAITS).filter({ visible: true }).count()
    const tabs = await chat(page).locator(".ai-chat__tab").allTextContents()
    console.log(
      "[upd20] " +
        JSON.stringify({ works, before, after: await manager(page), reloads, inputs, value, shown, replies, messages: agent.messages(), startedAgain: agent.starts().length - starts, waitsShown, tabs }),
    )
  })
}
