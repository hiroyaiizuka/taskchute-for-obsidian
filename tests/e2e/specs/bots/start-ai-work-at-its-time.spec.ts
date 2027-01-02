import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"
import { BotTask, DUE, TASK_NAME, TASK_PROMPT, chatsBegun, modesOfMessages, taskRuns } from "../../helpers/botTasks"
import { botView } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { reloadWindow } from "../../helpers/reloadWindow"

// LEV-848: a schedule of a Bot that does the work begins a chat at its time.

const TURN = [{ ask: "Move the old notes" }, reply("Moved three notes.")]

test.describe("A Bot does the work of a schedule at its time", () => {
  test("it starts once, waits until it is allowed, and then says what it did", async ({ obsidian, home }, testInfo) => {
    test.setTimeout(120_000)
    const { page, vaultDir } = obsidian
    const agent = writeFakeAgent(home!, { turns: [TURN] })
    const task = await BotTask.make(page, agent, "manual")
    expect(await task.state()).toBeNull()
    expect(chatsBegun(agent)).toBe(0)

    await task.lookAt(DUE + 1)
    const schedule = botView(page).locator(`[data-job="${task.jobId}"]`)
    await expect(schedule).toContainText(TASK_NAME)
    await expect(schedule.locator(".bot-row__state")).toHaveText("Needs permission", { timeout: 20_000 })
    const waiting = botView(page).locator(".tc-bot-item-row[data-chat]")
    await expect(waiting).toContainText("Move the old notes")
    const run = botView(page).locator(".bot-run")
    await expect(run).toHaveClass(/is-waiting/)
    const [message] = agent.messages()
    expect(message).toContain(TASK_PROMPT)
    expect(message).toContain("started automatically at a scheduled time")
    await page.screenshot({ path: testInfo.outputPath("waiting.png") })

    // Seen again and again while it waits.
    expect(await task.lookAt(DUE + 3)).toBe("waiting")
    expect(await task.lookAt(DUE + 5)).toBe("waiting")
    expect(agent.answers()).toEqual([])
    expect(taskRuns(vaultDir)).toEqual(["running"])

    await waiting.click()
    await botView(page).locator(".ai-chat__card", { hasText: "Move the old notes" }).getByRole("button", { name: "Allow", exact: true }).click()
    await expect(run).toHaveClass(/is-done/)
    await expect(run).toContainText("Moved three notes.")
    await expect(waiting).toHaveCount(0)
    await expect(schedule.locator(".bot-row__state")).toHaveCount(0)
    expect(agent.answers()).toEqual(["allow"])
    await page.screenshot({ path: testInfo.outputPath("done.png") })
    expect(await task.lookAt(DUE + 7)).toBeNull()

    // Nor is it made up for after Obsidian was opened again.
    await reloadWindow(page)
    await page.waitForFunction((id) => window.app?.workspace?.layoutReady === true && !!window.app.plugins.plugins[id], PLUGIN_ID, { timeout: 60_000 })
    await task.clock.set(page, { minutes: DUE + 9 })
    await enableAiTasks(page, agent.cli)
    expect(await task.look()).toBeNull()
    // What is due is left for a minute after Obsidian opened.
    expect(await task.lookAt(DUE + 11)).toBeNull()
    expect(agent.messages()).toHaveLength(1)
    expect(chatsBegun(agent)).toBe(1)
    expect(taskRuns(vaultDir)).toEqual(["done"])
  })

  for (const [permission, mode] of [
    ["manual", "default"],
    ["auto", "auto"],
  ] as const) {
    test(`set to ${permission}, it still asks when the user's own Claude Code never does`, async ({ obsidian, home }) => {
      const { page, vaultDir } = obsidian
      const agent = writeFakeAgent(home!, { turns: [TURN], mode: "bypassPermissions" })
      const task = await BotTask.make(page, agent, permission)

      await task.lookAt(DUE + 1)
      await expect.poll(() => task.state(), { timeout: 20_000 }).toBe("waiting")
      expect(modesOfMessages(agent)).toEqual([mode])
      expect(agent.chosen("mode")).not.toContain("bypassPermissions")

      // Nobody allows it in place of the user.
      expect(await task.lookAt(DUE + 3)).toBe("waiting")
      expect(agent.answers()).toEqual([])
      expect(taskRuns(vaultDir)).toEqual(["running"])
    })
  }

  test("the user talks to the Bot while the AI of a schedule starts, and each has its own chat", async ({ obsidian, home }) => {
    const { page, vaultDir } = obsidian
    const canStart = path.join(home!, "can-start")
    const QUESTION = "What is left this week?"
    const agent = writeFakeAgent(home!, { startsWith: canStart, turns: [[reply("Moved three notes.")]], answersTo: { [QUESTION]: "Two tasks." } })
    const task = await BotTask.make(page, agent, "manual")

    expect(await task.lookAt(DUE + 1)).toBe("running")
    await expect.poll(() => agent.received().filter(({ method }) => method === "initialize").length, { timeout: 20_000 }).toBe(1)

    await botView(page).locator(".ai-chat__input").click()
    const chat = botView(page).locator(".ai-chat")
    await chat.locator("textarea").fill(QUESTION)
    await chat.locator("textarea").press("Enter")
    expect(agent.messages()).toEqual([])
    fs.writeFileSync(canStart, "")

    await expect(chat.locator(".ai-chat__reply")).toHaveText("Two tasks.", { timeout: 20_000 })
    await expect(chat.locator('[data-kind="user"]')).toHaveText(QUESTION)
    await expect(chat.locator(".ai-chat-mode__trigger")).toHaveText("Auto")
    await expect.poll(() => taskRuns(vaultDir), { timeout: 20_000 }).toEqual(["done"])
    // The answer of the schedule's chat is in its run, and the user's is not.
    await expect(botView(page).locator(".bot-run")).toContainText("Moved three notes.")
    expect(chatsBegun(agent)).toBe(2)
    // Each was sent once, in the mode of its own chat.
    expect(agent.messages()).toHaveLength(2)
    expect(modesOfMessages(agent).sort()).toEqual(["auto", "default"])
    const ofSchedule = agent.messages().filter((message) => message.includes("started automatically at a scheduled time"))
    expect(ofSchedule).toHaveLength(1)
    expect(ofSchedule[0]).not.toContain(QUESTION)
  })
})
