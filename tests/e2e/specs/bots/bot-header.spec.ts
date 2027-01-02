import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { writeFakeAgent } from "../../helpers/fakeAgent"

test.use({ isolatedHome: true })

test("chat tabs start at the top of the selected Bot", async ({ obsidian, home }) => {
  const { page } = obsidian
  await enableAiTasks(page, writeFakeAgent(home!).cli)
  await makeBot(page)
  const view = botView(page)
  const tabs = view.locator(".ai-chat__tabs")
  await expect(tabs).toBeVisible()
  const main = await view.locator(".bot-view__main").boundingBox()
  expect((await tabs.boundingBox())!.y - main!.y).toBe(0)
  const selected = view.locator('.bot-view__row[data-bot].is-shown [aria-current="page"]')
  await expect(selected).toHaveText("🤖 Course site")
  await expect(view.locator(".bot-view__main").getByRole("heading", { name: "🤖 Course site" })).toHaveCount(0)

  await page.evaluate(() => (window.app.workspace as unknown as { leftSplit: { collapse(): void } }).leftSplit.collapse())
  await page.setViewportSize({ width: 540, height: 768 })
  const close = view.getByRole("button", { name: "Close the list" })
  const open = tabs.getByRole("button", { name: "Open the list" })
  const side = tabs.getByRole("button", { name: "Open the right column" })
  await close.click()
  await expect(selected).toBeHidden()
  await expect(open).toBeFocused()
  await expect(side).toBeVisible()
  const row = (await tabs.locator(".ai-chat__tab-row").boundingBox())!
  const left = (await open.boundingBox())!
  expect(left.x + left.width).toBeLessThanOrEqual(row.x)
  expect(row.x + row.width).toBeLessThanOrEqual((await side.boundingBox())!.x)

  await page.setViewportSize({ width: 360, height: 768 })
  await expect(tabs.getByRole("button", { name: "Open chats" })).toBeVisible()
  await expect(open).toBeFocused()
  await open.press("Enter")
  await expect(close).toBeFocused()
  await expect(selected).toBeVisible()
  await close.press("Enter")
  await side.click()
  const drawer = view.locator(".bot-view__side")
  await expect(drawer).toBeVisible()
  await drawer.getByRole("button", { name: "Close the right column" }).press("Escape")
  await expect(drawer).toBeHidden()
  await expect(side).toBeFocused()
  await open.click()
  await expect(selected).toBeVisible()
})

test("the list still opens when chat becomes unavailable", async ({ obsidian, home }) => {
  const { page } = obsidian
  await enableAiTasks(page, writeFakeAgent(home!).cli)
  await makeBot(page)
  const view = botView(page)
  await view.getByRole("button", { name: "Close the list" }).click()
  const setChat = (enabled: boolean) => page.evaluate(({ id, enabled }) => {
    const plugin = window.app.plugins.plugins[id] as { settings: { aiTaskEnabled: boolean } }
    plugin.settings.aiTaskEnabled = enabled
    const leaf = window.app.workspace.getLeavesOfType("taskchute-bot")[0] as { view: { onAiTaskSettingsChanged(): void } }
    leaf.view.onAiTaskSettingsChanged()
  }, { id: PLUGIN_ID, enabled })
  await setChat(false)
  await expect(view.locator(".ai-chat")).toHaveCount(0)
  const open = view.getByRole("button", { name: "Open the list" })
  await expect(open).toBeFocused()
  await open.click()
  await expect(view.locator('.bot-view__row[data-bot] [aria-current="page"]')).toHaveText("🤖 Course site")
  await view.getByRole("button", { name: "Close the list" }).click()
  await setChat(true)
  await expect(view.locator(".ai-chat__tabs")).toBeVisible()
  await expect(open).toBeFocused()
  await open.click()
  await expect(view.locator(".bot-view__list")).toBeVisible()
})
