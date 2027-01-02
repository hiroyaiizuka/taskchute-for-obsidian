import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { enableAiTasks } from "../../helpers/aiTask"
import { botView, makeBot, showBots, waitUntilOnDisk } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"

// LEV-857: a message that is not sent is there once, however often Obsidian is opened again.

const FIRST = "Plan the first lesson"
/** Written twice on purpose: two messages, not one row too many. */
const TWICE = "Then check the links"
const UNSENT = [TWICE, TWICE, "Then write the FAQ"]

const chat = (page: Page) => botView(page).locator(".ai-chat")
const input = (page: Page) => chat(page).locator(".ai-chat__input")
const rows = (page: Page) => chat(page).locator(".ai-chat__queued-text")

/** Every message on screen: in a row that waits, as a line of the chat, or in the box. A quit may keep one in any of them. */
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
      const agent = writeFakeAgent(home!, { turns: [[reply("Working on it."), "until-stopped"], [reply("Done.")]] })
      await enableAiTasks(obsidian.page, agent.cli)
      await makeBot(obsidian.page)
      await say(obsidian.page, FIRST)
      await expect(chat(obsidian.page).locator(".ai-chat__reply")).toHaveText("Working on it.")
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
        // Nothing closes a killed Obsidian in order: what waited is still a row.
        if (how === "killed") await expect(rows(page)).toHaveText(UNSENT)
        expect(agent.messages(), `sent after start ${start}`).toEqual(before)
        await page.screenshot({ path: testInfo.outputPath(`start-${start}.png`) })
      }
    })
  }
})
