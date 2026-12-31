import { expect, test } from "../../fixtures"
import { enableAiTasks } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { writeFakeAgent } from "../../helpers/fakeAgent"
test.use({ isolatedHome: true })
test("original Bot tabs", async ({ obsidian: { page }, home }) => {
  await enableAiTasks(page, writeFakeAgent(home!).cli)
  await makeBot(page)
  const pane = botView(page).locator(".ai-chat")
  await pane.getByRole("button", { name: "Talk to the bot" }).click()
  await pane.locator(".ai-chat__input").fill("Outline the first lesson")
  await pane.locator(".ai-chat__input").press("Enter")
  await expect(pane.locator(".ai-chat__reply")).toHaveText("Done.")
  await expect(pane.getByRole("button", { name: "Past chats" })).toBeVisible()
  await page.screenshot({ path: test.info().outputPath("before.png") })
})
