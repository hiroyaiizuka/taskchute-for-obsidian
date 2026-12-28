import { expect, test } from "../../fixtures"
import { enableAiTasks } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"

test.use({ isolatedHome: true })

test("compact project rows and bot chat tabs grow with the reading font", async ({ obsidian, home }) => {
  const { page } = obsidian
  await enableAiTasks(page, writeFakeAgent(home!, { turns: [[reply("Ready.")]] }).cli)
  await makeBot(page)
  const view = botView(page)
  const project = view.locator(".bot-view__row[data-project]").first()
  const bot = view.locator(".bot-view__row[data-bot]")
  const tabs = view.locator(".ai-chat__tabs")
  const job = view.locator('[data-job="patrol"]')
  await view.getByRole("button", { name: "Talk to the bot" }).click()
  const input = view.locator("textarea")
  await input.fill("Review the full course outline and prepare next week's exercises")
  await input.press("Enter")
  await expect(view.locator(".ai-chat__reply")).toHaveText("Ready.")

  for (const size of [16, 24]) {
    await view.evaluate((el, px) => el.style.setProperty("--font-text-size", px + "px"), size)
    await expect(view.locator(".ai-chat__messages")).toHaveCSS("font-size", size + "px")
    await expect(project.locator(".bot-view__name")).toHaveCSS("font-size", size === 16 ? "12px" : "18px")
    await expect(tabs.locator(".ai-chat__tab-name")).toHaveCSS("font-size", size === 16 ? "11px" : "16.5px")
    await expect(job.locator(".bot-row__name")).toHaveCSS("font-size", size === 16 ? "13px" : "19.5px")
    await expect(job.locator(".bot-row__when")).toHaveCSS("font-size", size === 16 ? "11px" : "16.5px")
    if (size === 16) {
      await expect(project).toHaveCSS("height", "26px")
      await expect(tabs).toHaveCSS("height", "30px")
    }
    await bot.hover()
    await bot.locator(".bot-view__more").click()
    await expect(page.locator(".menu-item", { hasText: "Rename" })).toBeVisible()
    await page.keyboard.press("Escape")
  }
  await tabs.getByRole("button", { name: "New chat or terminal", exact: true }).click()
  await page.locator(".menu .menu-item", { hasText: "Claude" }).click()
  await expect(tabs.getByRole("tab")).toHaveCount(2)
  await tabs.getByRole("tab").first().click()
  await expect(view.locator(".ai-chat__reply")).toHaveText("Ready.")
})
