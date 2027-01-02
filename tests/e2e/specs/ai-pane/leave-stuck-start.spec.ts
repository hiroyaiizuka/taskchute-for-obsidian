import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import type { ObsidianSession } from "../../obsidian/launch"
import { PLUGIN_ID, TASK_FOLDER, aiRuns, enableAiTasks, openTaskChute, processAlive, readRunningTaskPaths, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { reply, writeFakeAgent, type FakeAgent } from "../../helpers/fakeAgent"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"

// LEV-763: an AI that never answers its start leaves the chat at "Starting
// Claude". The person gets out of it with Stop and Continue, or by stopping the
// task and writing in the same chat, and no message is lost or sent twice.
// What was stopped, the task's own request too, waits until it is sent.

const TASK = `${TASK_FOLDER}/Draft the page.md`

const box = (page: Page) => page.locator(".ai-chat__input")
const stop = (page: Page) => page.locator(".ai-chat__send[aria-label='Stop']")
const waiting = (page: Page) => page.locator(".ai-chat__queued-text")
const labels = (page: Page) => page.locator(".ai-chat__queued-label")
const said = (page: Page) => page.locator(".ai-chat__user-text")
const answer = (page: Page, text: string) => page.locator(".ai-chat__reply", { hasText: text })
const sendNow = (page: Page) => page.locator(".ai-chat__queued").getByRole("button", { name: "Send now" })
/** How many of the AI's processes are still there. */
const working = (agent: FakeAgent) => agent.received().filter(({ method, params }) => method === "started" && processAlive(Number(params.pid))).length

async function say(page: Page, text: string): Promise<void> {
  await box(page).fill(text)
  await box(page).press("Enter")
}

/** The AI of a task was started and does not answer. */
async function startStuck({ page }: ObsidianSession, home: string): Promise<FakeAgent> {
  const agent = writeFakeAgent(home, { startsWith: path.join(home, "never") })
  await enableAiTasks(page, agent.cli)
  await createNotes(page, {
    [TASK]: ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Draft it.", ""].join("\n"),
  })
  await openTaskChute(page)
  await taskRow(page, TASK).locator(".play-stop-button").click()
  await expect.poll(() => agent.received().filter(({ method }) => method === "initialize").length, { timeout: 30_000 }).toBe(1)
  await expect(page.locator(".ai-chat__working")).toBeVisible()
  await expect(page.locator(".ai-chat__work")).toHaveCount(0)
  expect(working(agent)).toBe(1)
  return agent
}

/** From its next start on, the AI answers. */
const heal = (home: string): FakeAgent =>
  writeFakeAgent(home, { turns: [[reply("First answer.")], [reply("Second answer.")], [reply("Third answer.")]] })

async function stopTask(page: Page): Promise<void> {
  await taskRow(page, TASK).locator(".play-stop-button").click()
  await expect.poll(() => rowState(taskRow(page, TASK))).toBe("done")
}

async function openAnotherChat(page: Page): Promise<void> {
  await page.locator(".ai-chat__new").click()
  await page.locator(".menu .menu-item", { hasText: "Claude" }).click()
  await expect(page.locator(".ai-chat__open-tab-button")).toHaveCount(2)
  await expect(waiting(page)).toHaveCount(0)
}

/** One timer and one AI, of the task. */
async function expectOneRun({ page, vaultDir }: ObsidianSession, agent: FakeAgent): Promise<void> {
  await expect.poll(() => readRunningTaskPaths(vaultDir)).toEqual([TASK])
  await expect.poll(async () => (await aiRuns(page)).filter(({ status }) => status === "running").map(({ taskPath }) => taskPath)).toEqual([TASK])
  await expect.poll(() => working(agent)).toBe(1)
}

test.describe("Leave a chat whose AI does not finish starting", () => {
  test("after Stop and Continue, both messages wait, and each is answered once when it is sent", async ({ obsidian, home }) => {
    const { page } = obsidian
    const agent = await startStuck(obsidian, home!)
    await say(page, "Keep it short.")
    await expect(waiting(page)).toHaveText("Keep it short.")
    await stop(page).click()
    await expect(page.locator(".ai-chat__card")).toContainText("It stopped on the way")
    await expect(page.locator(".ai-chat__card")).not.toContainText("The connection was lost")
    await expect(waiting(page)).toHaveText(["Draft it.", "Keep it short."])
    await expect(labels(page)).toHaveText(["Not sent", "Not sent"])
    await expect.poll(() => working(agent)).toBe(0)

    heal(home!)
    await page.locator(".ai-chat__card").getByRole("button", { name: "Continue" }).click()
    await expect(sendNow(page)).toHaveCount(2, { timeout: 20_000 })
    expect(agent.messages()).toEqual([])
    await sendNow(page).first().click()
    await expect(answer(page, "First answer.")).toBeVisible({ timeout: 20_000 })
    await expect(sendNow(page)).toBeVisible()
    await expect(waiting(page)).toHaveText("Keep it short.")
    await expect(labels(page)).toHaveText("Not sent")
    await expect(said(page)).toHaveText(["Draft it."])
    expect(agent.messages()).toEqual(["Draft it."])
    await expectOneRun(obsidian, agent)

    await sendNow(page).click()
    await expect(answer(page, "Second answer.")).toBeVisible()
    expect(agent.messages()).toEqual(["Draft it.", "Keep it short."])
  })

  test("after the task was stopped, a message in the same chat starts it again and goes out alone, and the others wait until they are sent", async ({ obsidian, home }) => {
    const { page } = obsidian
    const agent = await startStuck(obsidian, home!)
    await say(page, "Keep it short.")
    await expect(waiting(page)).toHaveText("Keep it short.")
    await stopTask(page)
    await expect(waiting(page)).toHaveText(["Draft it.", "Keep it short."])
    await expect(labels(page)).toHaveText(["Not sent", "Not sent"])
    await expect.poll(() => working(agent)).toBe(0)

    heal(home!)
    await say(page, "Add a table.")
    await expect(answer(page, "First answer.")).toBeVisible({ timeout: 20_000 })
    await expect(sendNow(page)).toHaveCount(2)
    await expect(waiting(page)).toHaveText(["Draft it.", "Keep it short."])
    await expect(labels(page)).toHaveText(["Not sent", "Not sent"])
    await expect(said(page)).toHaveText(["Draft it.", "Add a table."])
    expect(agent.messages()).toEqual(["Add a table."])
    await expect(page.locator(".ai-chat__open-tab-button")).toHaveCount(1)
    await expectOneRun(obsidian, agent)

    await sendNow(page).first().click()
    await expect(answer(page, "Second answer.")).toBeVisible()
    await expect(waiting(page)).toHaveText("Keep it short.")
    await sendNow(page).click()
    await expect(answer(page, "Third answer.")).toBeVisible()
    expect(agent.messages()).toEqual(["Add a table.", "Draft it.", "Keep it short."])
    await expect(said(page)).toHaveText(["Draft it.", "Add a table.", "Keep it short."])
  })

  test("after the task was stopped, the chat keeps its messages and the half-written one while another chat is looked at", async ({ obsidian, home }) => {
    const { page } = obsidian
    const agent = await startStuck(obsidian, home!)
    await say(page, "Keep it short.")
    await expect(waiting(page)).toHaveText("Keep it short.")
    await stopTask(page)
    await expect.poll(async () => (await aiRuns(page)).length).toBe(0)
    await box(page).fill("Add a")
    heal(home!)
    await openAnotherChat(page)

    await page.locator(".ai-chat__open-tab-button", { hasText: "Draft the page" }).click()
    await expect(said(page)).toHaveText(["Draft it."])
    await expect(waiting(page)).toHaveText(["Draft it.", "Keep it short."])
    await expect(box(page)).toBeVisible()
    await expect(box(page)).toHaveValue("Add a")
    expect(agent.messages()).toEqual([])

    await page.locator(".ai-chat__queued", { hasText: "Keep it short." }).getByRole("button", { name: "Edit" }).click()
    await expect(waiting(page)).toHaveText("Draft it.")
    await expect(box(page)).toBeVisible()
    await expect(box(page)).toHaveValue("Keep it short.\nAdd a")
    await box(page).press("Enter")
    await expect(answer(page, "First answer.")).toBeVisible({ timeout: 20_000 })
    expect(agent.messages()).toEqual(["Keep it short.\nAdd a"])
    await expect(waiting(page)).toHaveText("Draft it.")
  })

  test("after Obsidian was closed on it and opened again, Continue goes on with the same timer and the first message is answered once", async ({ obsidian, home }) => {
    test.setTimeout(180_000)
    const agent = await startStuck(obsidian, home!)
    const starts = async () => {
      const timers = await readJsonFile<{ taskPath: string; startTime: string }[]>(path.join(obsidian.vaultDir, "TaskChute", "Logs", "running-task.json"))
      return timers.map(({ taskPath, startTime }) => [taskPath, startTime])
    }
    await expect.poll(() => readRunningTaskPaths(obsidian.vaultDir)).toEqual([TASK])
    const before = await starts()

    await obsidian.reopen()
    const { page } = obsidian
    heal(home!)
    await enableAiTasks(page, agent.cli)
    await openTaskChute(page)
    await expect.poll(() => rowState(taskRow(page, TASK)), { timeout: 20_000 }).toBe("running")
    await expect.poll(() => aiRuns(page)).toEqual([{ taskPath: TASK, status: "interrupted" }])
    await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
    await page.locator(".ai-chat__row[data-run]", { hasText: "Draft the page" }).click()
    await expect(said(page)).toHaveText(["Draft it."])
    await page.getByRole("button", { name: "Continue", exact: true }).click()

    await expect(answer(page, "First answer.")).toBeVisible({ timeout: 20_000 })
    await expect(said(page)).toHaveText(["Draft it."])
    expect(agent.messages()).toEqual(["Draft it."])
    await expectOneRun(obsidian, agent)
    expect(await starts()).toEqual(before)
  })

  test("a new chat in which nothing was sent has no Stop while its AI starts", async ({ obsidian, home }) => {
    const { page } = obsidian
    const agent = await startStuck(obsidian, home!)
    await expect(stop(page)).toBeVisible()
    await openAnotherChat(page)
    // Its AI starts with the first character, not with the tab.
    await box(page).fill("C")
    await box(page).fill("")
    await expect.poll(() => agent.received().filter(({ method }) => method === "initialize").length, { timeout: 30_000 }).toBe(2)
    await expect(page.locator(".ai-chat__send")).toHaveAttribute("aria-label", "Send")
    await expect(stop(page)).toHaveCount(0)

    await say(page, "Compare the two plans.")
    await expect(stop(page)).toBeVisible()
  })
})
