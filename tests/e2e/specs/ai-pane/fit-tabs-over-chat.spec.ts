import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"

test.describe("Open several chats beside the chat list", () => {
  test("tabs and the new button stay above the conversation when switching to a terminal", async ({ obsidian, home }, testInfo) => {
    const { page } = obsidian
    await page.setViewportSize({ width: 1440, height: 900 })
    await enableAiTasks(page, writeFakeAgent(home!, { turns: [[reply("The outline is ready.")]] }).cli)
    await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
    const pane = page.locator(".mod-right-split .ai-chat")
    const add = pane.locator(".ai-chat__new")
    const tabs = pane.locator(".ai-chat__pane-tabs")
    const list = pane.locator(".ai-chat__list")
    const chat = pane.locator(".ai-chat__chat")
    const input = pane.locator(".ai-chat__input")
    await expect(add).toBeVisible()
    const resize = (width: number) => page.evaluate((px) => {
      const workspace = window.app.workspace as unknown as { rightSplit: { setSize(width: number): void } }
      workspace.rightSplit.setSize(px)
    }, width)
    await resize(630)
    await expect(pane).not.toHaveClass(/is-wide/)

    const topics = ["Planning", "Research", "Design", "Testing", "Launch"]
    for (const [i, topic] of topics.entries()) {
      await add.click()
      await page.locator(".menu-item", { hasText: "Claude" }).first().click()
      await expect(tabs.getByRole("tab")).toHaveCount(i + 1)
      await input.fill(topic)
      await input.press("Enter")
      await expect(chat.locator(".ai-chat__reply")).toHaveText("The outline is ready.")
    }
    const measure = async (label: string) => {
      await pane.screenshot({ path: testInfo.outputPath(label + ".png") })
      console.log(label, JSON.stringify(await pane.evaluate((el) => {
        const rect = (target: Element | null) => {
          if (!target) return null
          const { left, right, top, width, height } = target.getBoundingClientRect()
          return { left, right, top, width, height }
        }
        const at = (name: string) => rect(el.querySelector(".ai-chat__" + name))
        return { pane: rect(el), list: at("list"), chat: at("chat"), tabs: at("pane-tabs"), port: at("open-tabs"),
          selected: at("open-tab.is-active"), last: at("open-tab:last-child"), plus: at("new") }
      })))
    }
    await expect(tabs.locator(".is-active")).toHaveText("Launch")
    await measure("narrow")
    await resize(645)
    await expect(pane).toHaveClass(/is-wide/)
    await expect(list).toBeVisible()
    await measure("wide")
    await expect.soft(tabs.locator(".ai-chat__open-tab.is-active")).toBeInViewport({ ratio: 1, timeout: 1500 })
    await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
    await expect(chat).toBeHidden()
    await measure("history")
    await tabs.getByRole("tab").last().click()
    await expect(chat.locator(".ai-chat__user-text")).toHaveText("Launch")
    await measure("back")
  })
})
