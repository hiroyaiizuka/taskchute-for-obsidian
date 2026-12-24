import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"

test.use({ isolatedHome: true })
test.setTimeout(120_000)

const chat = (page: Page): Locator => page.locator(".ai-chat")

// What becomes of a message to a Bot after Obsidian reloads, by how long the user waits before it.
for (const pause of [0, 1_000, 5_000]) {
  test(`a message ${pause} ms after a reload`, async ({ obsidian, home }) => {
    const { page } = obsidian
    const agent = writeFakeAgent(home!, { turns: [[reply("Hello.")], [reply("Let me see.")]] })
    await enableAiTasks(page, agent.cli)
    await makeBot(page)
    await botView(page).getByRole("button", { name: "Talk to the bot" }).click()
    const input = chat(page).locator("textarea")
    const last = chat(page).locator(".ai-chat__reply").last()
    await input.fill("How are things?")
    await input.press("Enter")
    await expect(last).toHaveText("Hello.")
    await expect(chat(page).locator(".ai-chat__working")).toHaveCount(0)

    await page.evaluate(() => (window.app.workspace as unknown as { saveLayout(): Promise<void> }).saveLayout())
    const before = agent.received().length
    await page.reload()
    await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 })
    await page.evaluate(() => {
      const seen: string[] = []
      ;(window as unknown as { notices: string[] }).notices = seen
      new MutationObserver((changes) => {
        for (const { addedNodes } of changes) {
          addedNodes.forEach((node) => {
            const el = node as HTMLElement
            const notice = el.matches?.(".notice") ? el : el.querySelector?.(".notice")
            if (notice) seen.push(notice.textContent ?? "")
          })
        }
      }).observe(document.body, { childList: true, subtree: true })
    })
    await enableAiTasks(page, agent.cli)
    await expect(last).toHaveText("Hello.")
    await page.waitForTimeout(pause)

    const at = Date.now()
    await input.fill("And now?")
    await input.press("Enter")
    const isAnswered = (): Promise<boolean> => expect(last).toHaveText("Let me see.", { timeout: 10_000 }).then(() => true, () => false)
    const first = await isAnswered()
    const ms = Date.now() - at
    const left = first ? "" : await input.inputValue().catch(() => "no input")
    let second: boolean | undefined
    if (!first) {
      await input.press("Enter")
      second = await isAnswered()
    }
    const state = await page.evaluate((id) => {
      const manager = (window.app.plugins.plugins[id] as unknown as { aiTaskManager: { getRuns(): { status: string; mode: string; error?: string }[] } }).aiTaskManager
      return {
        runs: manager.getRuns().map(({ status, mode, error }) => [status, mode, error ?? ""]),
        notices: (window as unknown as { notices: string[] }).notices,
      }
    }, PLUGIN_ID)
    const asked = agent.received().slice(before).map(({ method }) => method)
    console.log(`SEEN ${JSON.stringify({ pause, first, ms, left, second, asked, ...state })}`)
  })
}
