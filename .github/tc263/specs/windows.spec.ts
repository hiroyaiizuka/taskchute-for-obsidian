import { test, expect } from "../../fixtures"
import { PLUGIN_ID } from "../../helpers/aiTask"
import { step, record } from "./trace"
import { data, project, note } from "./common"

test.use({ seedVault: { [project]: note, [data]: JSON.stringify({ defaultReminderMinutes: 37, dayCommentsEnabled: true }) } })
for (const launch of [1, 2, 3, 4]) {
  test("settings window launch " + launch, async ({ obsidian }) => {
    const { page } = obsidian
    for (let i = 1; i <= 5; i++) {
      step("opening:" + i)
      const popup = page.context().waitForEvent("page", { timeout: 5000 })
      await page.evaluate(id => {
        window.app.setting.open()
        window.app.setting.openTabById(id)
      }, PLUGIN_ID)
      const p = await popup
      expect(p !== page).toBe(true)
      await p.waitForLoadState()
      await page.waitForFunction(id => {
        const tab = window.app.setting.activeTab
        return tab?.id === id && tab.containerEl?.isConnected && tab.containerEl.querySelectorAll(".setting-item").length > 0
      }, PLUGIN_ID)
      step("closing:" + i)
      await page.evaluate(() => window.app.setting.close())
      await expect.poll(() => p.isClosed()).toBe(true)
      step("returned:" + i)
      record("cycle", { launch, cycle: i, closed: p.isClosed() })
    }
    const values = await page.evaluate(async id => {
      const p = window.app.plugins.plugins[id] as {loadData(): Promise<Record<string,unknown>>}
      const s = await p.loadData()
      return { minutes: s.defaultReminderMinutes, day: s.dayCommentsEnabled }
    }, PLUGIN_ID)
    record("reread", values)
    expect(values).toEqual({ minutes: 37, day: true })
  })
}
