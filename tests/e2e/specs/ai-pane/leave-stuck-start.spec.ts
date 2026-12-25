import { execFileSync } from "node:child_process"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import type { ObsidianSession } from "../../obsidian/launch"
import { TASK_FOLDER, aiRuns, enableAiTasks, openTaskChute, readRunningTaskPaths, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { reply, writeFakeAgent, type FakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

// LEV-763: an AI that never answers its start leaves the chat at "Starting
// Claude". The person gets out of it with Stop and Continue, or by stopping the
// task and writing in the same chat, and no message is lost or sent twice.

const TASK = `${TASK_FOLDER}/Draft the page.md`

const box = (page: Page) => page.locator(".ai-chat__input")
const stop = (page: Page) => page.locator(".ai-chat__send[aria-label='Stop']")
const waiting = (page: Page) => page.locator(".ai-chat__queued-text")
const labels = (page: Page) => page.locator(".ai-chat__queued-label")
const said = (page: Page) => page.locator(".ai-chat__user-text")
const answer = (page: Page, text: string) => page.locator(".ai-chat__reply", { hasText: text })
const sendNow = (page: Page) => page.locator(".ai-chat__queue-send").getByRole("button", { name: "Send now" })

/** How many processes of the AI there are, as the system lists them. Windows has no `ps`. */
async function expectAgents(home: string, count: number): Promise<void> {
  if (process.platform === "win32") return
  const script = path.join(home, ".local", "bin", "claude-agent-acp.js")
  const agents = () => execFileSync("ps", ["-A", "-ww", "-o", "args="], { encoding: "utf8" }).split("\n").filter((args) => args.includes(script))
  await expect.poll(() => agents().length).toBe(count)
}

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
  await expectAgents(home, 1)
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
async function expectOneRun({ page, vaultDir }: ObsidianSession, home: string): Promise<void> {
  await expect.poll(() => readRunningTaskPaths(vaultDir)).toEqual([TASK])
  await expect.poll(async () => (await aiRuns(page)).filter(({ status }) => status === "running").map(({ taskPath }) => taskPath)).toEqual([TASK])
  await expectAgents(home, 1)
}

test.describe("Leave a chat whose AI does not finish starting", () => {
  test("after Stop and Continue, the first message is answered once and the other one waits until it is sent", async ({ obsidian, home }) => {
    const { page } = obsidian
    const agent = await startStuck(obsidian, home!)
    await say(page, "Keep it short.")
    await expect(waiting(page)).toHaveText("Keep it short.")
    await stop(page).click()
    await expect(page.locator(".ai-chat__card")).toContainText("It stopped on the way")
    await expect(page.locator(".ai-chat__card")).not.toContainText("The connection was lost")
    await expect(labels(page)).toHaveText("Not sent")
    await expectAgents(home!, 0)

    heal(home!)
    await page.locator(".ai-chat__card").getByRole("button", { name: "Continue" }).click()
    await expect(answer(page, "First answer.")).toBeVisible({ timeout: 20_000 })
    await expect(sendNow(page)).toBeVisible()
    await expect(waiting(page)).toHaveText("Keep it short.")
    await expect(labels(page)).toHaveText("Not sent")
    await expect(said(page)).toHaveText(["Draft it."])
    expect(agent.messages()).toEqual(["Draft it."])
    await expectOneRun(obsidian, home!)

    await sendNow(page).click()
    await expect(answer(page, "Second answer.")).toBeVisible()
    expect(agent.messages()).toEqual(["Draft it.", "Keep it short."])
  })

  test("after the task was stopped, a message in the same chat starts it again and comes after the first one", async ({ obsidian, home }) => {
    const { page } = obsidian
    const agent = await startStuck(obsidian, home!)
    await say(page, "Keep it short.")
    await expect(waiting(page)).toHaveText("Keep it short.")
    await stopTask(page)
    await expect(labels(page)).toHaveText("Not sent")
    await expectAgents(home!, 0)

    heal(home!)
    await say(page, "Add a table.")
    await expect(answer(page, "Second answer.")).toBeVisible({ timeout: 20_000 })
    await expect(sendNow(page)).toBeVisible()
    await expect(waiting(page)).toHaveText("Keep it short.")
    await expect(labels(page)).toHaveText("Not sent")
    await expect(said(page)).toHaveText(["Draft it.", "Add a table."])
    expect(agent.messages()).toEqual(["Draft it.", "Add a table."])
    await expect(page.locator(".ai-chat__open-tab-button")).toHaveCount(1)
    await expectOneRun(obsidian, home!)

    await sendNow(page).click()
    await expect(answer(page, "Third answer.")).toBeVisible()
    expect(agent.messages()).toEqual(["Draft it.", "Add a table.", "Keep it short."])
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
    await expect(waiting(page)).toHaveText("Keep it short.")
    await expect(box(page)).toBeVisible()
    await expect(box(page)).toHaveValue("Add a")
    expect(agent.messages()).toEqual([])

    await page.locator(".ai-chat__queued").getByRole("button", { name: "Edit" }).click()
    await expect(waiting(page)).toHaveCount(0)
    await expect(box(page)).toBeVisible()
    await expect(box(page)).toHaveValue("Keep it short.\nAdd a")
    await box(page).press("Enter")
    await expect(answer(page, "Second answer.")).toBeVisible({ timeout: 20_000 })
    expect(agent.messages()).toEqual(["Draft it.", "Keep it short.\nAdd a"])
  })

  test("a new chat in which nothing was sent has no Stop while its AI starts", async ({ obsidian, home }) => {
    const { page } = obsidian
    const agent = await startStuck(obsidian, home!)
    await expect(stop(page)).toBeVisible()
    await openAnotherChat(page)
    await expect.poll(() => agent.received().filter(({ method }) => method === "initialize").length, { timeout: 30_000 }).toBe(2)
    await expect(page.locator(".ai-chat__send")).toHaveAttribute("aria-label", "Send")
    await expect(stop(page)).toHaveCount(0)

    await say(page, "Compare the two plans.")
    await expect(stop(page)).toBeVisible()
  })
})
