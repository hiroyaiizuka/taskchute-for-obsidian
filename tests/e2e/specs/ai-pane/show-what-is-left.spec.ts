import type { QuotaPool } from "@agentclientprotocol/sdk/unstable"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { enableAiTasks } from "../../helpers/aiTask"
import { botView, makeBot, makePatrolDue } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"

// What is left of the AI's plan is shown where the AI is used, once it is low.

test.use({ isolatedHome: true })

const weekly = (poolId: string, label: string, usedPercent: number): QuotaPool => ({
  poolId,
  label,
  state: "available",
  meters: [{ meterId: `${poolId}-weekly`, window: "P7D", usedPercent, resetsAt: new Date(Date.now() + 26 * 3_600_000).toISOString() }],
})

async function talk(page: Page): Promise<void> {
  await botView(page).getByRole("button", { name: "Talk" }).click()
  await page.locator(".ai-chat textarea").fill("Hello")
  await page.locator(".ai-chat textarea").press("Enter")
}

test("little left is told over the message box and beside the Bot, with the AI's logo", async ({ obsidian, home }, testInfo) => {
  const { page } = obsidian
  const agent = writeFakeAgent(home!, { turns: [[reply('{"cards":[],"suggestions":[]}')]], quota: [weekly("plan", "Plan", 88), weekly("seven_day_sonnet", "Sonnet weekly", 97)] })
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  const besideBot = botView(page).locator(".bot-section__right .ai-quota")
  const overBox = page.locator(".ai-chat__quota .ai-quota")
  await expect(botView(page).locator(".ai-quota")).toHaveCount(0)

  await botView(page).locator('[data-job="patrol"] .bot-row__run').click()
  await expect(besideBot).toContainText("12% left · resets")
  await expect(besideBot.locator('[data-ai-icon="claude"] svg')).toBeVisible()

  // The chat is next to it, and says it instead.
  await talk(page)
  await expect(overBox).toContainText("12% left · resets")
  await expect(overBox.locator('[data-ai-icon="claude"] svg')).toBeVisible()
  await expect(besideBot).toBeHidden()
  // The runs of the day are few.
  await expect(botView(page).locator(".bot-runs-today")).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath("low.png") })
})

test("with nothing left, a job at its time is left out and says why", async ({ obsidian, home }, testInfo) => {
  const { page } = obsidian
  const agent = writeFakeAgent(home!, { turns: [[reply("Hello.")]], quota: [weekly("plan", "Plan", 100)] })
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  await talk(page)
  await expect(page.locator(".ai-chat__quota")).toContainText("0% left")

  await makePatrolDue(page)
  await expect(botView(page).locator(".bot-run")).toContainText("Did not run, nothing was left of the AI’s plan")
  await page.screenshot({ path: testInfo.outputPath("used-up.png") })
  expect(agent.messages()).toHaveLength(1)
})
