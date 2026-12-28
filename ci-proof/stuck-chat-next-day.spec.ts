import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import type { ObsidianSession } from "../../obsidian/launch"
import { PLUGIN_ID, TASK_FOLDER, aiRuns, enableAiTasks, openTaskChute, processAlive, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { reply, writeFakeAgent, type FakeAgent } from "../../helpers/fakeAgent"
import { NoonClock } from "../../helpers/noonClock"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"

// LEV-763 beside LEV-706: a chat whose AI never started, on the next day. Only on the branch that has both.

const TASK = `${TASK_FOLDER}/Morning briefing.md`

const box = (page: Page) => page.locator(".ai-chat__input")
const said = (page: Page) => page.locator(".ai-chat__user-text")
const waiting = (page: Page) => page.locator(".ai-chat__queued-text")
const tabs = (page: Page) => page.locator(".ai-chat__open-tab-button")
const goOn = (page: Page) => page.locator(".ai-chat__card").getByRole("button", { name: "Continue", exact: true })
const play = (page: Page) => taskRow(page, TASK).locator(".play-stop-button")
const working = (agent: FakeAgent) => agent.received().filter(({ method, params }) => method === "started" && processAlive(Number(params.pid))).length
const running = async (page: Page) => (await aiRuns(page)).filter(({ status }) => status === "running").map(({ taskPath }) => taskPath)
const check = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("focus")))
const heal = (home: string) => writeFakeAgent(home, { turns: [[reply("First answer.")], [reply("Second answer.")]] })
const timedDays = async ({ vaultDir }: ObsidianSession) =>
  (await readJsonFile<{ date: string }[]>(path.join(vaultDir, "TaskChute", "Logs", "running-task.json"))).map(({ date }) => date).sort()

async function openChat(page: Page): Promise<void> {
  await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
  await page.locator(".ai-chat__row[data-run]", { hasText: "Morning briefing" }).click()
  await expect(said(page)).toHaveText(["Brief me."])
}

/** The daily task is started by hand, its AI does not answer, one message waits and one is half written. */
async function startStuck({ page }: ObsidianSession, home: string, clock: NoonClock) {
  await clock.set(page)
  const agent = writeFakeAgent(home, { startsWith: path.join(home, "never") })
  await enableAiTasks(page, agent.cli)
  const firstDay = await todayKey(page)
  await createNotes(page, {
    [TASK]: [
      "---", "tags: [task]", "isRoutine: true", "routine_type: daily", "routine_interval: 1", "routine_enabled: true", `routine_start: "${firstDay}"`,
      "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Brief me.", "",
    ].join("\n"),
  })
  await openTaskChute(page)
  await play(page).click()
  await expect.poll(() => agent.received().filter(({ method }) => method === "initialize").length, { timeout: 30_000 }).toBe(1)
  await box(page).fill("Keep it short.")
  await box(page).press("Enter")
  await expect(waiting(page)).toHaveText("Keep it short.")
  await box(page).fill("Half a thought")
  return { agent, firstDay }
}

async function reopenNextDay(obsidian: ObsidianSession, clock: NoonClock, agent: FakeAgent): Promise<Page> {
  await obsidian.reopen()
  const { page } = obsidian
  await clock.set(page, { days: 1 })
  await enableAiTasks(page, agent.cli)
  await openTaskChute(page)
  // The list was opened before the clock was set: it is at the day before, with the timer that was left.
  await expect.poll(() => rowState(taskRow(page, TASK)), { timeout: 20_000 }).toBe("running")
  await page.locator(".taskchute-view-root .date-nav-arrow").last().click()
  await expect.poll(() => rowState(taskRow(page, TASK)), { timeout: 20_000 }).toBe("idle")
  return page
}

/** What the person still sees of what was not sent. */
const report = async (page: Page, at: string) =>
  console.log(`SEEN ${JSON.stringify({ at, waits: await waiting(page).allTextContents(), box: await box(page).inputValue(), said: await said(page).allTextContents() })}`)

test.describe("A chat whose AI never started, on the next day", () => {
  test("A. closed and opened again: Continue goes on with the timer that was left", async ({ obsidian, home }) => {
    test.setTimeout(180_000)
    const clock = new NoonClock()
    const { agent, firstDay } = await startStuck(obsidian, home!, clock)
    heal(home!)
    const page = await reopenNextDay(obsidian, clock, agent)
    await openChat(page)
    await report(page, "A. opened again")
    await goOn(page).click()
    await expect(page.locator(".ai-chat__reply")).toHaveText(["First answer."], { timeout: 20_000 })
    expect(agent.messages()).toEqual(["Brief me."])
    expect(await timedDays(obsidian)).toEqual([firstDay])
    expect(await running(page)).toEqual([TASK])
    expect(working(agent)).toBe(1)
  })

  test("B. closed and opened again, and today's is started first: the chat of the day before starts nothing and keeps what is written", async ({ obsidian, home }) => {
    test.setTimeout(180_000)
    const clock = new NoonClock()
    const { agent, firstDay } = await startStuck(obsidian, home!, clock)
    heal(home!)
    const page = await reopenNextDay(obsidian, clock, agent)
    await openChat(page)
    await play(page).click()
    await expect(page.locator(".ai-chat__reply")).toHaveText(["First answer."], { timeout: 20_000 })
    await expect(tabs(page)).toHaveCount(2)
    const days = await timedDays(obsidian)
    console.log(`SEEN ${JSON.stringify({ at: "B. today's was started", days })}`)

    await tabs(page).first().click()
    await goOn(page).click()
    await expect(page.locator(".notice", { hasText: "An AI run is already in progress" })).toBeVisible()
    await box(page).fill("And the rest?")
    await box(page).press("Enter")
    await expect(box(page)).toHaveValue("And the rest?")
    await report(page, "B. refused")
    expect(await timedDays(obsidian)).toEqual(days)
    expect(days).toContain(firstDay)
    expect(agent.messages()).toEqual(["Brief me."])
    expect(await running(page)).toEqual([TASK])
    expect(working(agent)).toBe(1)
  })

  test("D. Obsidian stays open, and the AI was stopped: ▶ of the next day starts nothing, and Continue goes on", async ({ obsidian, home }) => {
    test.setTimeout(180_000)
    const clock = new NoonClock()
    const { agent, firstDay } = await startStuck(obsidian, home!, clock)
    const { page } = obsidian
    await box(page).fill("")
    await page.locator(".ai-chat__send[aria-label='Stop']").click()
    await expect(goOn(page)).toBeVisible()
    await box(page).fill("Half a thought")
    heal(home!)
    await clock.set(page, { days: 1 })
    await page.locator(".taskchute-view-root .date-nav-arrow").last().click()
    await expect.poll(() => rowState(taskRow(page, TASK))).toBe("idle")
    await play(page).click()
    await expect(page.locator(".notice", { hasText: '"Morning briefing" was not started.' })).toBeVisible()
    await check(page)
    await report(page, "D. held")
    expect(await timedDays(obsidian)).toEqual([firstDay])
    expect(working(agent)).toBe(0)

    await goOn(page).click()
    await expect(page.locator(".ai-chat__reply")).toHaveText(["First answer."], { timeout: 20_000 })
    await report(page, "D. gone on")
    await expect(waiting(page)).toHaveText("Keep it short.")
    await expect(box(page)).toHaveValue("Half a thought")
    expect(agent.messages()).toEqual(["Brief me."])
    expect(await timedDays(obsidian)).toEqual([firstDay])
    expect(working(agent)).toBe(1)
  })
})
