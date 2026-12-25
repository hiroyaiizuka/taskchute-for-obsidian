import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, enableAiTasks, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"

// LEV-726: the day changes with the chat of a daily AI task left open.

const TASK = `${TASK_FOLDER}/Morning briefing.md`

/** Obsidian's clock goes on a day, and the arrow takes the list there. */
async function goToNextDay(page: Page): Promise<void> {
  await page.evaluate(() => {
    const Real = window.Date
    const now = () => Real.now() + 24 * 60 * 60 * 1000
    window.Date = new Proxy(Real, {
      construct: (target, args: unknown[], newTarget) => Reflect.construct(target, args.length === 0 ? [now()] : args, newTarget) as Date,
      apply: () => new Real(now()).toString(),
      get: (target, key) => (key === "now" ? now : Reflect.get(target, key)) as unknown,
    })
  })
  await page.locator(".taskchute-view-root .date-nav-arrow").last().click()
}

test.describe("Start a daily AI task whose chat of the day before is still open", () => {
  test("the start button times nothing, says why and shows that chat, and starts the AI once it is closed", async ({ obsidian, home }) => {
    test.setTimeout(120_000)
    const { page, vaultDir } = obsidian
    const agent = writeFakeAgent(home!, { turns: [[reply("Three things today.")]] })
    await enableAiTasks(page, agent.cli)
    const firstDay = await todayKey(page)
    await createNotes(page, {
      [TASK]: [
        "---", "tags: [task]", "isRoutine: true", "routine_type: daily", "routine_interval: 1", "routine_enabled: true",
        `routine_start: "${firstDay}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Brief me.", "",
      ].join("\n"),
    })
    const timedDays = async () =>
      (await readJsonFile<{ date: string }[]>(path.join(vaultDir, "TaskChute", "Logs", "running-task.json"))).map(({ date }) => date)
    const start = taskRow(page, TASK).locator(".play-stop-button")
    await openTaskChute(page)
    await start.click()
    await expect(page.locator(".ai-chat__reply")).toHaveText("Three things today.", { timeout: 20_000 })
    await expect.poll(timedDays).toEqual([firstDay])
    await page.locator(".ai-chat__back").click()
    await expect(page.locator(".ai-chat__reply")).toBeHidden()

    await goToNextDay(page)
    await expect.poll(() => rowState(taskRow(page, TASK))).toBe("idle")
    await start.click()
    await expect(page.locator(".notice", { hasText: '"Morning briefing" was not started.' })).toBeVisible()
    await expect(page.locator(".ai-chat__reply")).toBeVisible()
    expect(await rowState(taskRow(page, TASK))).toBe("idle")
    expect(await timedDays()).toEqual([firstDay])
    expect(agent.messages()).toHaveLength(1)

    await page.locator(".ai-chat__open-tab", { hasText: "Morning briefing" }).locator(".ai-chat__open-tab-close").click()
    await page.locator(".taskchute-confirm-modal").getByRole("button", { name: "Stop and close" }).click()
    await expect.poll(timedDays).toEqual([])
    await start.click()
    await expect.poll(() => agent.messages().length, { timeout: 20_000 }).toBe(2)
    expect(await rowState(taskRow(page, TASK))).toBe("running")
    expect(await timedDays()).toEqual([await todayKey(page)])
  })
})
