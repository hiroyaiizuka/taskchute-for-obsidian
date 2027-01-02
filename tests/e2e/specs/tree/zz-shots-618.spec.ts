import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { menuRow } from "../../helpers/aiLaunchMenu"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

// Draws the menu right after an effort is chosen. Not merged.
test("the AI menu before and after an effort is chosen", async ({ obsidian: { page }, home }) => {
  const agent = writeFakeAgent(home!)
  await enableAiTasks(page, agent.cli)
  await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    Object.assign(plugin.settings, {
      goalFeatureEnabled: true,
      goalsFolder: "Goals",
      aiTaskEnabledHosts: ["claude"],
      aiTaskDefaultHost: "claude",
      aiTaskAgentDefaults: { claude: { modelId: "opus", effort: "high" } },
    })
  }, PLUGIN_ID)
  await createNotes(page, { "Goals/Publish the course.md": "---\nstatus: in-progress\n---\n" })
  await openTaskChute(page)
  await page.locator('.taskchute-view-root .taskchute-screen-buttons [data-screen="tree"]').click()
  const row = page.locator('.goal-tree__item[data-goal-path="Goals/Publish the course.md"] > .goal-tree__row')
  await row.hover()
  await row.locator(".goal-tree__ai").click()
  await menuRow(page, "Brainstorm").click()
  await expect(menuRow(page, "Claude Code")).not.toHaveClass(/is-disabled/)
  await menuRow(page, "Effort").click()
  await expect(menuRow(page, "Low")).toBeVisible()
  await page.waitForTimeout(500)
  await page.screenshot({ path: test.info().outputPath("1-levels.png") })
  await menuRow(page, "Low").click()
  await page.waitForTimeout(800)
  await page.screenshot({ path: test.info().outputPath("2-chosen.png") })
  const menus = await page.locator(".menu").count()
  if (menus > 0) await menuRow(page, "Claude Code").click()
  await page.waitForTimeout(5_000)
  await page.screenshot({ path: test.info().outputPath("3-after.png") })
  console.log(`[probe] menus after the choice: ${menus}, requests: ${agent.messages().length}, effort: ${agent.chosen("effort").join()}`)
})
