import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { enableAiTasks } from "../../helpers/aiTask"
import { botView, makeBot, showBots, waitUntilOnDisk } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"

// LEV-857: a message that is not sent is there once, however often Obsidian is opened again.

const FIRST = "Plan the first lesson"
/** Written twice on purpose: two messages, not one row too many. */
const TWICE = "Then check the links"
const LAST = "Then write the FAQ"
const UNSENT = [TWICE, TWICE, LAST]
/** Enough of an answer to know that the AI has the message. */
const ANSWER = "The first lesson is a tour of the course."

const chat = (page: Page) => botView(page).locator(".ai-chat")
const input = (page: Page) => chat(page).locator(".ai-chat__input")
const rows = (page: Page) => chat(page).locator(".ai-chat__queued-text")

/** Every message on screen: in a row that waits, as a line of the chat, or in the box. */
async function messagesOnScreen(page: Page): Promise<string[]> {
  const texts = [
    ...(await rows(page).allTextContents()),
    ...(await chat(page).locator('[data-kind="user"]').allTextContents()),
    await input(page).inputValue(),
  ]
  return texts.map((text) => text.trim()).filter(Boolean).sort()
}

async function say(page: Page, text: string): Promise<void> {
  await input(page).fill(text)
  await input(page).press("Enter")
}

/** All that Obsidian has saved by now is on the disk, so that killing it loses none of it. */
async function putOnDisk(page: Page, mark: string): Promise<void> {
  await page.evaluate((text) => {
    window.localStorage.setItem("taskchute-e2e-mark", text)
    const { remote } = (window as unknown as { require(id: "electron"): { remote: { getCurrentWebContents(): { session: { flushStorageData(): void } } } } }).require("electron")
    remote.getCurrentWebContents().session.flushStorageData()
  }, mark)
  await waitUntilOnDisk(test.info(), mark)
}

test.describe("Keep each message that was not sent to a Bot once", () => {
  for (const how of ["quit", "killed"] as const) {
    test(`after Obsidian is ${how} and opened again three times, each message is there once and none of them was sent`, async ({ obsidian, home }, testInfo) => {
      // Obsidian starts four times.
      test.setTimeout(180_000)
      // The first answer never ends, so what is written next has to wait.
      const agent = writeFakeAgent(home!, { turns: [[reply(ANSWER), "until-stopped"], [reply("Done.")]] })
      await enableAiTasks(obsidian.page, agent.cli)
      await makeBot(obsidian.page)
      await say(obsidian.page, FIRST)
      await expect(chat(obsidian.page).locator(".ai-chat__reply")).toHaveText(ANSWER)
      for (const [index, text] of UNSENT.entries()) {
        await say(obsidian.page, text)
        await expect(rows(obsidian.page)).toHaveCount(index + 1)
      }
      await expect(rows(obsidian.page)).toHaveText(UNSENT)
      const before = agent.messages()
      expect(before).toEqual([expect.stringContaining(FIRST)])

      const all = [FIRST, ...UNSENT].sort()
      for (const start of [1, 2, 3]) {
        if (how === "killed") await putOnDisk(obsidian.page, `before start ${start}`)
        await obsidian.reopen({ killed: how === "killed" })
        const { page } = obsidian
        await enableAiTasks(page, agent.cli)
        await showBots(page)
        await expect.poll(() => messagesOnScreen(page), { message: `each message once after start ${start}` }).toEqual(all)
        // Nothing says that no more is coming: time for a second row to be drawn, or for one to go out by itself.
        await page.waitForTimeout(3_000)
        expect(await messagesOnScreen(page), `each message once some time after start ${start}`).toEqual(all)
        await expect(rows(page)).toHaveText(UNSENT)
        await expect(chat(page).locator(".ai-chat__queued.has-warning")).toHaveCount(0)
        expect(agent.messages(), `sent after start ${start}`).toEqual(before)
        await page.screenshot({ path: testInfo.outputPath(`start-${start}.png`) })
      }
    })

    test(`after Obsidian is ${how} before the AI said anything, its message is marked as unconfirmed, and only the one that is chosen goes out`, async ({ obsidian, home }, testInfo) => {
      const agent = writeFakeAgent(home!, { turns: [["until-stopped"], [reply("Done.")]] })
      await enableAiTasks(obsidian.page, agent.cli)
      await makeBot(obsidian.page)
      await say(obsidian.page, FIRST)
      await expect.poll(() => agent.messages()).toEqual([expect.stringContaining(FIRST)])
      for (const [index, text] of [TWICE, LAST].entries()) {
        await say(obsidian.page, text)
        await expect(rows(obsidian.page)).toHaveCount(index + 1)
      }
      const before = agent.messages()
      if (how === "killed") await putOnDisk(obsidian.page, "before the start")
      await obsidian.reopen({ killed: how === "killed" })
      const { page } = obsidian
      await enableAiTasks(page, agent.cli)
      await showBots(page)
      await expect(rows(page)).toHaveText([FIRST, TWICE, LAST])
      const unconfirmed = chat(page).locator(".ai-chat__queued.has-warning")
      await expect(unconfirmed).toHaveCount(1)
      await expect(unconfirmed).toContainText(FIRST)
      await expect(unconfirmed).toContainText("Delivery unconfirmed")
      expect(await messagesOnScreen(page)).toEqual([FIRST, TWICE, LAST].sort())
      expect(agent.messages()).toEqual(before)
      await page.screenshot({ path: testInfo.outputPath("unconfirmed.png") })

      await chat(page).locator(".ai-chat__queued", { hasText: LAST }).getByRole("button", { name: "Send now" }).click()
      await expect.poll(() => agent.messages()).toEqual([...before, expect.stringContaining(LAST)])
      await expect(chat(page).locator(".ai-chat__reply").last()).toHaveText("Done.")
      // Time for another one to go out by itself.
      await page.waitForTimeout(3_000)
      expect(agent.messages()).toHaveLength(before.length + 1)
      await expect(rows(page)).toHaveText([FIRST, TWICE])
    })
  }
})
