import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, openTaskChute } from "../../helpers/aiTask"
import { createNotes } from "../../helpers/vault"

// Why "on a phone the parent field keeps its label" failed once: the list came
// back in front of the goal screen. "Open TaskChute" is not awaited, and brings
// its tab to the front as its last step. Here that step comes `late` ms later.
// Only on ci/lev-763-sync-b8bc1b86.

async function openGoals(page: Page, late: number): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.evaluate(() => (window.app as unknown as { emulateMobile(on: boolean): void }).emulateMobile(true))
  await page.waitForFunction(
    (id) =>
      document.body?.classList.contains("is-mobile") &&
      window.app?.workspace?.layoutReady &&
      !!(window.app.plugins?.plugins?.[id] as { settings?: unknown } | undefined)?.settings,
    PLUGIN_ID,
  )
  await page.evaluate(
    ([id, late]) => {
      const { settings } = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      settings.goalFeatureEnabled = true
      settings.goalsFolder = "Goals"
      const workspace = window.app.workspace as unknown as { revealLeaf(leaf: { view: { getViewType(): string } }): Promise<void> }
      const reveal = workspace.revealLeaf.bind(workspace)
      workspace.revealLeaf = async (leaf) => {
        if (late > 0 && leaf.view.getViewType() === "taskchute-view") await new Promise((resolve) => setTimeout(resolve, late))
        await reveal(leaf)
      }
    },
    [PLUGIN_ID, late] as const,
  )
  await createNotes(page, { "Goals/Launch the course.md": "---\ndue: 2026-12-23\n---\n" })
  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator('.navigation-nav-item[data-section="goals"]').click()
  await expect(page.locator(".goals-view")).toBeVisible()
  await page.waitForTimeout(3_000)
}

test("in time, the goal screen stays in front", async ({ obsidian }) => {
  await openGoals(obsidian.page, 0)
  await expect(obsidian.page.locator(".goals-view__item")).toBeVisible()
  await expect(obsidian.page.locator(".taskchute-view-root")).toBeHidden()
})

test("late, the list is in front and the goal's row is hidden", async ({ obsidian }, testInfo) => {
  await openGoals(obsidian.page, 1_500)
  await obsidian.page.screenshot({ path: testInfo.outputPath("late.png") })
  await expect(obsidian.page.locator(".goals-view__item")).toHaveCount(1)
  await expect(obsidian.page.locator(".goals-view__item")).toBeHidden()
  await expect(obsidian.page.locator(".taskchute-view-root")).toBeVisible()
})
