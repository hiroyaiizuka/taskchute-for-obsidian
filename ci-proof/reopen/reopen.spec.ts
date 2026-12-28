import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, aiRuns, enableAiTasks, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"
import { reply, writeFakeAgent, type FakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

const task = TASK_FOLDER + "/Draft.md"
const input = (page: Page) => page.locator(".ai-chat__input")
const waiting = (page: Page) => page.locator(".ai-chat__queued-text")
const next = (page: Page) => page.locator(".ai-chat__card").getByRole("button", { name: "Continue", exact: true })

async function send(page: Page, text: string) {
  await input(page).fill(text)
  await input(page).press("Enter")
}

async function see(page: Page, agent: FakeAgent, at: string) {
  const screen = {
    said: await page.locator(".ai-chat__user-text").allTextContents(),
    waits: await waiting(page).allTextContents(),
    labels: await page.locator(".ai-chat__queued-label").allTextContents(),
    box: await input(page).inputValue(),
    card: await next(page).isVisible(),
    got: agent.messages(),
    sessions: agent.received().filter(row => row.method === "session/prompt").map(row => row.params.sessionId),
  }
  console.log(JSON.stringify({ at, screen }))
  return screen
}

for (const scenario of ["C reload", "A stop reload", "A stop stay"]) {
  test(scenario, async ({ obsidian, home }) => {
    test.setTimeout(150_000)
    const starting = scenario.startsWith("A")
    const agent = writeFakeAgent(home!, starting ? { startsWith: path.join(home!, "never") } : { turns: [["until-stopped"]] })
    let { page } = obsidian
    await enableAiTasks(page, agent.cli)
    await createNotes(page, {
      [task]: ["---", "tags: [task]", 'target_date: "' + await todayKey(page) + '"', "ai_task: true",
        "ai_task_host: " + path.basename(agent.cli), "---", "", "## Prompt", "", "first", ""].join("\n"),
    })
    await openTaskChute(page)
    await taskRow(page, task).locator(".play-stop-button").click()
    if (starting) await expect.poll(() => agent.received().some(row => row.method === "initialize"), { timeout: 30_000 }).toBe(true)
    else await expect.poll(() => agent.messages(), { timeout: 30_000 }).toEqual(["first"])
    await send(page, "before")
    await expect(waiting(page)).toHaveText("before")
    if (starting) {
      await page.locator(".ai-chat__send[aria-label='Stop']").click()
      await expect(next(page)).toBeVisible()
      await send(page, "after")
      await expect(waiting(page)).toHaveText(["before", "after"])
      await expect(page.locator(".ai-chat__queued-label")).toHaveText(["Not sent", "Send later"])
    }
    await input(page).fill("half")
    const before = await see(page, agent, "before")
    expect(before.box).toBe("half")
    expect(before.got).toEqual(starting ? [] : ["first"])
    if (scenario.endsWith("reload")) {
      await obsidian.reopen()
      page = obsidian.page
      await enableAiTasks(page, agent.cli)
      await openTaskChute(page)
      await expect.poll(() => aiRuns(page)).toEqual([{ taskPath: task, status: "interrupted" }])
      await page.evaluate(id => window.app.commands.executeCommandById(id), PLUGIN_ID + ":open-session-history")
      await page.locator(".ai-chat__row[data-run]", { hasText: "Draft" }).click()
    }
    await expect(next(page)).toBeVisible()
    await see(page, agent, "opened")
    writeFakeAgent(home!, { turns: [[reply("One.")], [reply("Two.")]], answersTo: { Continue: "Resumed." } })
    await next(page).click()
    const answer = starting ? (scenario.endsWith("stay") ? "Two." : "One.") : "Resumed."
    await expect(page.locator(".ai-chat__reply", { hasText: answer })).toBeVisible({ timeout: 25_000 })
    await expect(page.locator(".ai-chat__working")).toHaveCount(0)
    const result = await see(page, agent, "finished")
    expect(obsidian.errors).toEqual([])
    expect(new Set(result.sessions).size).toBe(1)
    const lost = (starting ? ["first", "before", "after", "half"] : ["first", "before", "half"])
      .filter(text => !result.got.includes(text) && !result.waits.includes(text) && !result.box.includes(text))
    expect(new Set(result.got).size).toBe(result.got.length)
    expect(result.got).not.toContain("half")
    if (starting) expect(result.got).not.toContain("before")
    expect(lost, "Missing from chat and agent: " + lost.join(",")).toEqual([])
  })
}
