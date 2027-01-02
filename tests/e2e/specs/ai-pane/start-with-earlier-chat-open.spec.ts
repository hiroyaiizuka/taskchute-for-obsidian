import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { reply, writeFakeAgent, type FakeStep } from "../../helpers/fakeAgent"
import { NoonClock } from "../../helpers/noonClock"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"

// LEV-706, LEV-726: the day changes with the chat of a daily AI task left open.

const TASK = `${TASK_FOLDER}/Morning briefing.md`

interface Setting {
  page: Page
  vaultDir: string
  home: string
  turn: FakeStep[]
  /** For the AI to start by itself. */
  startTime?: string
}

async function setUp({ page, vaultDir, home, turn, startTime }: Setting) {
  const clock = new NoonClock()
  await clock.set(page)
  const agent = writeFakeAgent(home, { turns: [turn] })
  await enableAiTasks(page, agent.cli)
  const firstDay = await todayKey(page)
  await createNotes(page, {
    [TASK]: [
      "---", "tags: [task]", "isRoutine: true", "routine_type: daily", "routine_interval: 1", "routine_enabled: true",
      `routine_start: "${firstDay}"`, ...(startTime ? [`scheduled_time: "${startTime}"`] : []), "ai_task: true", "ai_task_host: claude",
      "---", "", "## Prompt", "", "Brief me.", "",
    ].join("\n"),
  })
  await openTaskChute(page)
  const logs = path.join(vaultDir, "TaskChute", "Logs")
  return {
    firstDay,
    asked: () => agent.messages().length,
    timedDays: async () => (await readJsonFile<{ date: string }[]>(path.join(logs, "running-task.json"))).map(({ date }) => date),
    /** The seconds of each time the task is in the log of the first day. */
    loggedOnFirstDay: async () => {
      const file = path.join(logs, `${firstDay.slice(0, 7)}-tasks.json`)
      if (!fs.existsSync(file)) return []
      const { taskExecutions } = await readJsonFile<{ taskExecutions?: Record<string, { durationSec: number }[]> }>(file)
      return (taskExecutions?.[firstDay] ?? []).map(({ durationSec }) => durationSec)
    },
    /** The clock goes on a day, and the arrow takes the list there. */
    nextDay: async () => {
      await clock.set(page, { days: 1 })
      await page.locator(".taskchute-view-root .date-nav-arrow").last().click()
    },
  }
}

test.describe("Start a daily AI task whose chat of the day before is still open", () => {
  test("its start time ends the chat that has replied, as of that reply, and starts the AI of the new day", async ({ obsidian, home }) => {
    test.setTimeout(120_000)
    const { page, vaultDir } = obsidian
    const days = await setUp({ page, vaultDir, home: home!, turn: [reply("Three things today.")], startTime: "00:00" })
    // The scheduler checks every minute, and whenever the window gets focus.
    const check = () => page.evaluate(() => window.dispatchEvent(new Event("focus")))
    await check()
    await expect.poll(() => rowState(taskRow(page, TASK)), { timeout: 20_000 }).toBe("running")
    await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
    await page.locator(".ai-chat__row[data-run]", { hasText: "Morning briefing" }).click()
    await expect(page.locator(".ai-chat__reply")).toHaveText("Three things today.", { timeout: 20_000 })
    await page.locator(".ai-chat__input").fill("Half a thought")
    expect(days.asked()).toBe(1)

    await days.nextDay()
    await check()
    await expect.poll(days.asked, { timeout: 20_000, message: "messages to the AI on the second day" }).toBe(2)
    await expect.poll(() => rowState(taskRow(page, TASK))).toBe("running")
    expect(await days.timedDays()).toEqual([await todayKey(page)])
    await expect.poll(async () => (await days.loggedOnFirstDay()).length).toBe(1)
    expect((await days.loggedOnFirstDay())[0]).toBeLessThan(10 * 60)
    await expect(page.locator(".ai-chat__input")).toHaveValue("Half a thought")
    await expect(page.locator(".notice", { hasText: "has not started" })).toHaveCount(0)
  })

  test("the start button says why it starts nothing while that AI works, and starts the AI of the new day once it waits", async ({ obsidian, home }) => {
    test.setTimeout(120_000)
    const { page, vaultDir } = obsidian
    const days = await setUp({ page, vaultDir, home: home!, turn: [{ update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Checking" } } }, reply("Three things today."), "until-stopped"] })
    const start = taskRow(page, TASK).locator(".play-stop-button")
    await start.click()
    await expect(page.locator(".ai-chat__reply")).toHaveText("Three things today.", { timeout: 20_000 })
    await expect.poll(days.timedDays).toEqual([days.firstDay])
    await page.locator(".ai-chat__toggle-list").click()
    await expect(page.locator(".ai-chat__reply")).toBeHidden()

    await days.nextDay()
    await expect.poll(() => rowState(taskRow(page, TASK))).toBe("idle")
    await start.click()
    await expect(page.locator(".ai-chat__work > .ai-chat__working")).toBeVisible()
    await expect(page.locator(".notice", { hasText: '"Morning briefing" was not started. Its AI from an earlier day is still working.' })).toBeVisible()
    await expect(page.locator(".ai-chat__reply")).toBeVisible()
    expect(await rowState(taskRow(page, TASK))).toBe("idle")
    expect(await days.timedDays()).toEqual([days.firstDay])
    expect(days.asked()).toBe(1)

    await page.locator(".ai-chat__send").click()
    await expect(page.locator(".ai-chat__working")).toHaveCount(0)
    await start.click()
    await expect.poll(days.asked, { timeout: 20_000 }).toBe(2)
    expect(await rowState(taskRow(page, TASK))).toBe("running")
    expect(await days.timedDays()).toEqual([await todayKey(page)])
  })
})
