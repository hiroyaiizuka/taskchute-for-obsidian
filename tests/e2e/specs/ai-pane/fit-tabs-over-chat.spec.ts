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
    const selected = tabs.locator(".ai-chat__open-tab.is-active")
    await pane.evaluate(async (el) => {
      const marker = document.createComment("pane")
      el.replaceWith(marker)
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      marker.replaceWith(el)
    })
    await expect(pane).toBeVisible()
    for (const width of [645, 630, 680]) {
      await resize(width)
      await expect(pane).toHaveCSS("width", width + "px")
      if (width < 640) await expect(list).toBeHidden()
      else await expect(list).toBeVisible()
      await expect(selected).toHaveText("Launch")
      await expect.soft(selected).toBeInViewport({ ratio: 1, timeout: 1500 })
      await expect(chat.locator(".ai-chat__user-text")).toHaveText("Launch")
    }
    await pane.screenshot({ path: testInfo.outputPath("chats.png") })

    const bounds = (element: typeof pane) => element.evaluate((el) => {
      const { top, bottom, left, right, width } = el.getBoundingClientRect()
      return { top, bottom, left, right, width }
    })
    const column = await bounds(chat)
    const sidebar = await bounds(list)
    expect(sidebar.width).toBe(280)
    expect(sidebar.right).toBe(column.left)
    expect(sidebar.top).toBe((await bounds(pane)).top)
    expect(sidebar.bottom).toBe(column.bottom)
    await expect(list).toHaveCSS("border-inline-end-width", "1px")
    expect(await bounds(tabs)).toMatchObject({ left: sidebar.right, right: column.right, bottom: column.top })
    const button = await bounds(add)
    expect(button.right).toBeLessThanOrEqual(column.right)
    expect(button.left).toBeGreaterThanOrEqual(column.left)

    await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
    await expect(chat).toBeHidden()
    await expect.soft(pane.locator(".ai-chat__back")).toBeHidden({ timeout: 1000 })
    expect(await bounds(list)).toEqual(sidebar)
    expect((await bounds(tabs)).left).toBe(sidebar.right)
    await tabs.getByRole("tab").last().click()
    await expect(chat.locator(".ai-chat__user-text")).toHaveText("Launch")
    await expect(selected).toBeInViewport({ ratio: 1 })

    await add.click()
    await page.locator(".menu-item", { hasText: "New terminal" }).click()
    const terminal = pane.locator(".ai-chat__terminal")
    await expect(terminal).toBeVisible()
    expect(await bounds(terminal)).toMatchObject({ left: column.left, right: column.right, top: column.top })
    await tabs.getByRole("tab").first().click()
    await expect(terminal).toBeHidden()
    await expect(chat.locator(".ai-chat__user-text")).toHaveText(topics[0])
  })
})
