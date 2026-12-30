import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { reply, writeFakeAgent, type FakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

// LEV-733: messages that wait for the AI are neither lost nor sent by
// themselves once the person has stopped it.

const TASK = `${TASK_FOLDER}/Draft the page.md`
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

const waiting = (page: Page) => page.locator(".ai-chat__queued-text")
const labels = (page: Page) => page.locator(".ai-chat__queued-label")
const answer = (page: Page, text: string) => page.locator(".ai-chat__reply", { hasText: text })
const sendNow = (page: Page) => page.locator(".ai-chat__queued").getByRole("button", { name: "Send now" })

async function say(page: Page, text: string): Promise<void> {
  const input = page.locator(".ai-chat__input")
  await input.fill(text)
  await input.press("Enter")
}

/** The AI of a task works on its prompt until it is stopped; what comes after is answered. */
async function startWorking(page: Page, home: string): Promise<FakeAgent> {
  const agent = writeFakeAgent(home, {
    turns: [[reply("Working on it."), "until-stopped"], [reply("First answer.")], [reply("Second answer.")], [reply("Third answer.")]],
  })
  await enableAiTasks(page, agent.cli)
  await createNotes(page, {
    [TASK]: ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Draft it.", ""].join("\n"),
  })
  await openTaskChute(page)
  await taskRow(page, TASK).locator(".play-stop-button").click()
  await expect(answer(page, "Working on it.")).toBeVisible({ timeout: 20_000 })
  return agent
}

async function stopTask(page: Page): Promise<void> {
  await taskRow(page, TASK).locator(".play-stop-button").click()
  await expect.poll(() => rowState(taskRow(page, TASK))).toBe("done")
}

/** Chats of a task do not start again until what this returns is called: on a slow device the person has the time for more. */
async function holdStarts(page: Page): Promise<() => Promise<void>> {
  await page.evaluate((id) => {
    type Start = (...args: unknown[]) => Promise<unknown>
    const { aiTaskManager: manager } = window.app.plugins.plugins[id] as { aiTaskManager: { prepareSessionRun: Start } }
    const start = manager.prepareSessionRun.bind(manager)
    const isLetGo = new Promise<void>((resolve) => window.addEventListener("e2e:start", () => resolve(), { once: true }))
    manager.prepareSessionRun = async (...args) => {
      await isLetGo
      return start(...args)
    }
  }, PLUGIN_ID)
  return () => page.evaluate(() => void window.dispatchEvent(new Event("e2e:start")))
}

async function openAnotherChat(page: Page): Promise<void> {
  await page.locator(".ai-chat__new").click()
  await page.locator(".menu .menu-item", { hasText: "Claude" }).click()
  await expect(page.locator(".ai-chat__open-tab-button")).toHaveCount(2)
  await expect(waiting(page)).toHaveCount(0)
}

test.describe("Stop the AI while messages wait for it", () => {
  test("after Stop, another message is answered and the waiting one stays until it is sent", async ({ obsidian, home }) => {
    const { page } = obsidian
    const agent = await startWorking(page, home!)
    await say(page, "Publish the page")
    await expect(waiting(page)).toHaveText("Publish the page")
    await page.locator(".ai-chat__send").click()
    await expect(sendNow(page)).toBeVisible()

    await say(page, "Fix the title first")
    await expect(answer(page, "First answer.")).toBeVisible({ timeout: 20_000 })
    // It is there only while the AI is free and something still waits.
    await expect(sendNow(page)).toBeVisible()
    await expect(waiting(page)).toHaveText("Publish the page")
    await expect(labels(page)).toHaveText("Not sent")
    expect(agent.messages()).toEqual(["Draft it.", "Fix the title first"])

    await sendNow(page).click()
    await expect(answer(page, "Second answer.")).toBeVisible()
    await expect(waiting(page)).toHaveCount(0)
    expect(agent.messages()).toEqual(["Draft it.", "Fix the title first", "Publish the page"])
  })

  test("after Stop with two waiting, Send now sends the one it is beside, and the other waits until it is chosen", async ({ obsidian, home }) => {
    const { page } = obsidian
    const agent = await startWorking(page, home!)
    await say(page, "Fix the title")
    await say(page, "Publish the page")
    await expect(waiting(page)).toHaveText(["Fix the title", "Publish the page"])
    await page.locator(".ai-chat__send").click()
    await expect(sendNow(page)).toHaveCount(2)
    await sendNow(page).first().click()
    await expect(answer(page, "First answer.")).toBeVisible({ timeout: 20_000 })
    await expect(sendNow(page)).toBeVisible()
    await expect(waiting(page)).toHaveText("Publish the page")
    await expect(labels(page)).toHaveText("Not sent")
    expect(agent.messages()).toEqual(["Draft it.", "Fix the title"])

    await sendNow(page).click()
    await expect(answer(page, "Second answer.")).toBeVisible()
    await expect(waiting(page)).toHaveCount(0)
    expect(agent.messages()).toEqual(["Draft it.", "Fix the title", "Publish the page"])
  })

  test("after ■, the chat goes on with the new message and the waiting one stays with its picture", async ({ obsidian, home }) => {
    const { page } = obsidian
    const agent = await startWorking(page, home!)
    await page.locator(".ai-chat__file-input").setInputFiles({ name: "sketch.png", mimeType: "image/png", buffer: Buffer.from(PIXEL, "base64") })
    await expect(page.locator(".ai-chat__attachments")).toBeVisible()
    await say(page, "Also add a table")
    await expect(waiting(page)).toHaveText("Also add a table")
    await stopTask(page)
    await expect(waiting(page)).toHaveText("Also add a table")

    await say(page, "Make it shorter")
    await expect(answer(page, "First answer.")).toBeVisible({ timeout: 20_000 })
    await expect(sendNow(page)).toBeVisible()
    await expect(waiting(page)).toHaveText("Also add a table")
    await expect(labels(page)).toHaveText("Not sent")
    expect(agent.messages()).toEqual(["Draft it.", "Make it shorter"])

    await sendNow(page).click()
    await expect(answer(page, "Second answer.")).toBeVisible()
    expect(agent.messages()).toEqual(["Draft it.", "Make it shorter", "Also add a table"])
    const { prompt } = agent.received().filter(({ method }) => method === "session/prompt").at(-1)!.params as { prompt: { type: string; data?: string }[] }
    expect(prompt.filter(({ type }) => type === "image").map(({ data }) => data)).toEqual([PIXEL])
  })

  test("after ■, the waiting message is still there when the person comes back from another chat", async ({ obsidian, home }) => {
    const { page } = obsidian
    const agent = await startWorking(page, home!)
    await say(page, "Also add a table")
    await expect(waiting(page)).toHaveText("Also add a table")
    await stopTask(page)
    await openAnotherChat(page)
    await page.locator(".ai-chat__open-tab-button").first().click()
    await expect(waiting(page)).toHaveText("Also add a table")

    await say(page, "Make it shorter")
    await expect(answer(page, "First answer.")).toBeVisible({ timeout: 20_000 })
    await expect(sendNow(page)).toBeVisible()
    await expect(waiting(page)).toHaveText("Also add a table")
    expect(agent.messages()).toEqual(["Draft it.", "Make it shorter"])
  })

  test("after ■, the waiting message is still there when the person was in another chat while this one started again", async ({ obsidian, home }) => {
    const { page } = obsidian
    const agent = await startWorking(page, home!)
    await say(page, "Also add a table")
    await expect(waiting(page)).toHaveText("Also add a table")
    await stopTask(page)
    const letGo = await holdStarts(page)
    await say(page, "Make it shorter")
    await openAnotherChat(page)
    await page.locator(".ai-chat__open-tab-button").first().click()
    await expect(waiting(page)).toHaveText("Also add a table")
    expect(agent.messages()).toEqual(["Draft it."])

    await letGo()
    await expect(answer(page, "First answer.")).toBeVisible({ timeout: 20_000 })
    await expect(sendNow(page)).toBeVisible()
    await expect(waiting(page)).toHaveText("Also add a table")
    await expect(labels(page)).toHaveText("Not sent")
    expect(agent.messages()).toEqual(["Draft it.", "Make it shorter"])
  })
})
