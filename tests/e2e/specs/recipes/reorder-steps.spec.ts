import type { Locator } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { openTaskChute, PLUGIN_ID } from "../../helpers/aiTask"
import { turnOnMobileLayout } from "../../helpers/reloadWindow"

// LEV-416. Synthetic pointer events bypass the browser's decision to scroll.
const steps = ["Warm up", "Sit-ups", "Plank", "Squats", "Dance"]
const recipe = [
  "---",
  "taskchute_recipe: true",
  "taskchute_recipe_version: 2",
  "title: Exercise",
  "---",
  "<!-- taskchute-recipe:goal:start -->",
  "<!-- taskchute-recipe:goal:end -->",
  "<!-- taskchute-recipe:checklist:start -->",
  ...steps.map((text, i) => `- [ ] ${text} <!-- taskchute-step-id: step-${i + 1} -->`),
  "<!-- taskchute-recipe:checklist:end -->",
  "<!-- taskchute-recipe:quality-checklist:start -->",
  "<!-- taskchute-recipe:quality-checklist:end -->",
  "<!-- taskchute-recipe:constraints:start -->",
  "<!-- taskchute-recipe:constraints:end -->",
].join("\n")

test.describe("Reorder the steps of an existing recipe", () => {
  test.use({ isolatedHome: true, seedVault: { "TaskChute/Recipes/Exercise.md": recipe } })

  test("dragging a grip moves one step up and back down without scrolling on a phone", async ({ obsidian }) => {
    const { page } = obsidian
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("Emulation.setDeviceMetricsOverride", { mobile: true, width: 412, height: 916, deviceScaleFactor: 1 })
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 })
    await page.evaluate(async (id) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
      plugin.settings.recipeFeatureEnabled = true
      await plugin.saveSettings()
    }, PLUGIN_ID)
    await turnOnMobileLayout(page)
    await expect(page.locator("body")).toHaveClass(/is-phone/)
    await page.waitForFunction((id) => window.app?.workspace?.layoutReady && !!window.app.plugins?.plugins?.[id], PLUGIN_ID)
    await openTaskChute(page)
    await page.locator(".taskchute-view-root .drawer-toggle").click()
    await page.locator('.navigation-nav-item[data-section="recipes"]').click()
    await page.locator(".recipe-card-edit-button").click()

    const editor = page.locator(".recipe-modal-content .modal-content")
    const inputs = editor.locator(".recipe-step-input")
    const grips = editor.locator(".recipe-step-drag-handle")
    const order = () => inputs.evaluateAll((els: HTMLInputElement[]) => els.map((el) => el.value))
    await expect.poll(order).toEqual(steps)
    await editor.evaluate((el) => { el.scrollTop = 180 })
    await expect(editor).toHaveJSProperty("scrollTop", 180)

    async function swipe(elements: Locator, from: number, to: number, holdMs: number) {
      const center = (row: number) => elements.nth(row - 1).evaluate((el) => {
        const rect = el.getBoundingClientRect()
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      })
      // The phone modal slides into place. Wait for the row to settle before measuring either end.
      await elements.nth(from - 1).click({ trial: true, scroll: "none" })
      const { x, y } = await center(from)
      const end = await center(to)
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] })
      await page.waitForTimeout(holdMs)
      for (let i = 1; i <= 13; i++) {
        const point = { x, y: y + (end.y - y) * i / 13 }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [point] })
        await page.waitForTimeout(24)
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    }

    await swipe(grips, 4, 2, 650)
    expect(await order()).toEqual(["Warm up", "Squats", "Sit-ups", "Plank", "Dance"])
    await expect(editor).toHaveJSProperty("scrollTop", 180)
    await swipe(grips, 2, 4, 650)
    expect(await order()).toEqual(steps)
    await expect(editor).toHaveJSProperty("scrollTop", 180)

    await swipe(inputs, 4, 2, 60)
    await expect.poll(() => editor.evaluate((el) => el.scrollTop)).toBeGreaterThan(180)
    expect(await order()).toEqual(steps)
  })
})
