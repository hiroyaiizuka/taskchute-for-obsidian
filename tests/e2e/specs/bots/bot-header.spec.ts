import { expect, test } from "../../fixtures"
import { enableAiTasks } from "../../helpers/aiTask"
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
})
