import fs from "node:fs"
import path from "node:path"
import type { SessionUpdate } from "@agentclientprotocol/sdk"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"

// LEV-743: the replies of a long chat are drawn together, and its end is followed once for them.

const SESSION = "77777777-7777-4777-8777-777777777777"
const EXCHANGES = 60
const lines = (text: string) => Array.from({ length: 40 }, (_, index) => `${text}, line ${index + 1}.`).join("\n\n")

const past = Array.from({ length: EXCHANGES }, (_, index): SessionUpdate[] => [
  { sessionUpdate: "user_message_chunk", content: { type: "text", text: `Question ${index + 1}` } },
  { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Checking" } },
  { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Answer ${index + 1}\n\n- one\n- two\n- three` } },
]).flat()

/** Puts the conversation where the list of chats finds those of Claude Code. */
function writeSession(home: string, vault: string): void {
  const folder = path.join(home, ".claude", "projects", "p")
  fs.mkdirSync(folder, { recursive: true })
  const said = [
    { type: "user", cwd: vault, message: { role: "user", content: "Question 1" } },
    { type: "ai-title", aiTitle: "A long chat" },
  ]
  fs.writeFileSync(path.join(folder, `${SESSION}.jsonl`), said.map((line) => `${JSON.stringify(line)}\n`).join(""))
}

const messages = (page: Page) => page.locator(".ai-chat__messages")
const replies = (page: Page) => page.locator(".ai-chat__reply")

const belowTheScreen = (page: Page) => messages(page).evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight))

/** Scrolls, and waits until the chat was told of it. */
const scrollTo = (page: Page, share: number) =>
  messages(page).evaluate(
    (el, to) =>
      new Promise<number>((resolve) => {
        el.addEventListener("scroll", () => resolve(el.scrollTop), { once: true })
        el.scrollTop = to * el.scrollHeight
      }),
    share,
  )

/** Where it is scrolled to once the frames that follow a reply have passed. */
const settledAt = (page: Page) =>
  messages(page).evaluate(
    (el) => new Promise<number>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(el.scrollTop)))),
  )

test.describe("Read a long chat while the AI writes", () => {
  test("a long chat opens at its end, stays where it is read, and follows the replies again from its end", async ({ obsidian, home }) => {
    const { page } = obsidian
    const vault = await page.evaluate(() => (window.app.vault.adapter as unknown as { getBasePath(): string }).getBasePath())
    writeSession(home!, vault)
    const agent = writeFakeAgent(home!, {
      steers: true,
      past: { [SESSION]: past },
      turns: [[reply("Adding up."), "until-stopped", reply(lines("While reading")), { ask: "Write the summary" }, reply(lines("At the end"))]],
    })
    await enableAiTasks(page, agent.cli)
    await openTaskChute(page)
    await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
    await page.locator(".ai-chat__row[data-session]", { hasText: "A long chat" }).click()

    await expect(replies(page)).toHaveCount(EXCHANGES, { timeout: 20_000 })
    await expect(messages(page).locator(".ai-chat__work:not([open])")).toHaveCount(EXCHANGES)
    await expect(replies(page).last().locator("li")).toHaveText(["one", "two", "three"])
    expect(await messages(page).evaluate((el) => el.scrollHeight / el.clientHeight), "the chat is longer than the screen").toBeGreaterThan(2)
    await expect.poll(() => belowTheScreen(page)).toBeLessThan(2)
    await expect(replies(page).last()).toBeInViewport()

    // A message that waits lets the reply come when the test wants it.
    const input = page.locator(".ai-chat__input")
    const fiveLines = "one\ntwo\nthree\nfour\nfive"
    await input.fill(fiveLines)
    await settledAt(page)
    await expect.poll(() => belowTheScreen(page)).toBeLessThan(2)
    await input.fill("Add them up")
    await settledAt(page)
    await expect.poll(() => belowTheScreen(page)).toBeLessThan(2)
    await input.press("Enter")
    await expect(replies(page).last()).toHaveText("Adding up.", { timeout: 20_000 })
    await input.fill("Go on")
    await input.press("Enter")
    const goOn = page.locator(".ai-chat__queued").getByRole("button", { name: "Send now" })
    await expect(goOn).toBeVisible()
    await expect.poll(() => belowTheScreen(page)).toBeLessThan(2)

    const readAt = await scrollTo(page, 0.5)
    await input.fill(fiveLines)
    expect(await settledAt(page)).toBe(readAt)
    await input.fill("")
    expect(await settledAt(page)).toBe(readAt)
    await goOn.click()
    await expect(replies(page).last()).toContainText("While reading, line 40.")
    const allow = page.locator(".ai-chat__card").getByRole("button", { name: "Allow", exact: true })
    await expect(allow).toBeVisible()
    expect(await settledAt(page), "what is read stays where it is").toBe(readAt)

    const end = await scrollTo(page, 1)
    await expect.poll(() => belowTheScreen(page)).toBeLessThan(2)
    await allow.click()
    await expect(replies(page).last()).toContainText("At the end, line 40.")
    await expect.poll(() => belowTheScreen(page)).toBeLessThan(2)
    expect(await settledAt(page), "the new reply was scrolled to").toBeGreaterThan(end)
  })
})
