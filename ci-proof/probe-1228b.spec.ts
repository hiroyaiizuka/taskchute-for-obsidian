import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import {
  PLUGIN_ID,
  TASK_FOLDER,
  aiRuns,
  createLinkedPair,
  enableAiTasks,
  openTaskChute,
  rowState,
  showBoard,
  taskRow,
  todayKey,
} from "../../helpers/aiTask"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { NoonClock } from "../../helpers/noonClock"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"

// Three things the review of the map read in the code. Each test says what the screen shows and
// passes when that is what the code says, right or wrong. Lives on ci/verify-map only.

const say = (name: string, what: unknown) => console.log(`PROBE ${JSON.stringify({ name, what })}`)

const timersOf = async (vaultDir: string) =>
  (await readJsonFile<{ date: string; taskPath: string }[]>(path.join(vaultDir, "TaskChute", "Logs", "running-task.json")))
    .map(({ date, taskPath }) => `${date} ${path.basename(taskPath, ".md")}`)
    .sort()

const toNextDay = async (page: Page, clock: NoonClock) => {
  await clock.set(page, { days: 1 })
  await page.locator(".taskchute-view-root .date-nav-arrow").last().click()
}

test("an action that starts an AI task whose chat of yesterday is open", async ({ obsidian, home }) => {
  test.setTimeout(150_000)
  const { page, vaultDir } = obsidian
  const clock = new NoonClock()
  await clock.set(page)
  const agent = writeFakeAgent(home!, { turns: [[reply("Three things today.")], [reply("Done.")]] })
  await enableAiTasks(page, agent.cli)
  await showBoard(page, "mixed")
  const firstDay = await todayKey(page)
  const AI = `${TASK_FOLDER}/Morning briefing.md`
  const HUMAN = `${TASK_FOLDER}/Open the day.md`
  const daily = ["tags: [task]", "isRoutine: true", "routine_type: daily", "routine_interval: 1", "routine_enabled: true", `routine_start: "${firstDay}"`]
  await createNotes(page, {
    [AI]: ["---", ...daily, "taskId: tc-task-briefing", "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Brief me.", ""].join("\n"),
    [HUMAN]: ["---", ...daily, "task_actions:", "  - type: run_ai_task", "    taskId: tc-task-briefing", "---", ""].join("\n"),
  })
  await openTaskChute(page)
  const ai = taskRow(page, AI)
  const human = taskRow(page, HUMAN)
  // Day 1: the action starts the AI.
  await human.locator(".play-stop-button").click()
  await expect.poll(() => rowState(ai), { timeout: 20_000 }).toBe("running")
  await expect(page.locator(".ai-chat__reply")).toHaveText("Three things today.", { timeout: 20_000 })
  await human.locator(".play-stop-button").click()
  await expect.poll(() => rowState(human)).toBe("done")
  const dayOne = { asked: agent.messages().length, timers: await timersOf(vaultDir) }

  await toNextDay(page, clock)
  await expect.poll(() => rowState(human)).toBe("idle")
  await page.evaluate(() => document.querySelectorAll<HTMLElement>(".notice").forEach((notice) => notice.click()))
  await expect(page.locator(".notice")).toHaveCount(0)
  await human.locator(".play-stop-button").click()
  await expect.poll(() => rowState(human)).toBe("running")
  await page.waitForTimeout(10_000)
  const action = {
    human: await rowState(human),
    ai: await rowState(ai),
    asked: agent.messages().length,
    timers: await timersOf(vaultDir),
    notices: await page.locator(".notice").allInnerTexts(),
  }
  // The same moment by hand: ▶️ of the AI task itself.
  await ai.locator(".play-stop-button").click()
  await expect.poll(() => agent.messages().length, { timeout: 20_000 }).toBe(2)
  await expect.poll(() => rowState(ai)).toBe("running")
  say("action with an earlier chat open", { firstDay, dayOne, action, byHand: { timers: await timersOf(vaultDir) } })
  expect(action).toMatchObject({ human: "running", ai: "idle", asked: 1 })
})

test("× on yesterday's chat of a linked AI task, with the list on today", async ({ obsidian, home }) => {
  test.setTimeout(120_000)
  const { page, vaultDir } = obsidian
  const clock = new NoonClock()
  await clock.set(page)
  await enableAiTasks(page, writeFakeAgent(home!, { turns: [[reply("Looks good.")]] }).cli)
  await showBoard(page, "mixed")
  const { aiPath } = await createLinkedPair(page)
  await openTaskChute(page)
  await taskRow(page, aiPath).locator(".play-stop-button").click()
  await expect.poll(async () => (await timersOf(vaultDir)).length, { timeout: 20_000 }).toBe(2)
  await expect(page.locator(".ai-chat__reply")).toHaveText("Looks good.", { timeout: 20_000 })
  const before = await timersOf(vaultDir)
  await toNextDay(page, clock)
  await expect.poll(() => rowState(taskRow(page, aiPath))).toBe("idle")
  await page.evaluate(() => document.querySelectorAll<HTMLElement>(".notice").forEach((notice) => notice.click()))
  await page.locator(".ai-chat__back").click()
  await page.locator(".ai-chat__row", { hasText: "AI review" }).getByRole("button", { name: "Stop and close" }).click()
  await page.locator(".modal-container .taskchute-confirm-modal").getByRole("button", { name: "Stop and close" }).click()
  await expect.poll(async () => (await aiRuns(page)).filter(({ status }) => status === "running").length, { timeout: 20_000 }).toBe(0)
  await page.waitForTimeout(5_000)
  const after = await timersOf(vaultDir)
  say("× with a linked human task", { before, after, notices: await page.locator(".notice").allInnerTexts() })
  expect(after).toEqual([before.find((timer) => timer.endsWith("Write report"))])
})

test("the calendar and a routine note in the old way of writing", async ({ obsidian }) => {
  test.setTimeout(120_000)
  const { page } = obsidian
  const today = await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    plugin.settings.googleCalendar = { ...(plugin.settings.googleCalendar as object), enabled: true }
    const opened: string[] = []
    ;(window as unknown as { openedAddresses: string[] }).openedAddresses = opened
    window.open = ((url: string) => {
      opened.push(String(url))
      return null
    }) as typeof window.open
    return new Date().getDay()
  }, PLUGIN_ID)
  const name = "Old daily check"
  const kind = today === 0 || today === 6 ? "weekends" : "weekdays"
  await createNotes(page, {
    [`${TASK_FOLDER}/${name}.md`]: ["---", "tags: [task]", "isRoutine: true", "routine_enabled: true", `routine_type: ${kind}`, 'routine_start: "2026-01-01"', 'scheduled_time: "09:00"', "---", ""].join("\n"),
  })
  await openTaskChute(page)
  const row = taskRow(page, `${TASK_FOLDER}/${name}.md`)
  await expect(row).toBeVisible()
  await row.locator(".settings-task-button").click()
  await page.locator(".task-settings-tooltip .tooltip-item", { hasText: "Register calendar" }).click()
  const dialog = page.locator(".taskchute-calendar-export-modal")
  await expect(dialog).toBeVisible()
  const shown = await dialog.innerText()
  await dialog.getByRole("button", { name: "Open calendar" }).click()
  const address = await expect
    .poll(() => page.evaluate(() => (window as unknown as { openedAddresses: string[] }).openedAddresses.length))
    .toBe(1)
    .then(() => page.evaluate(() => (window as unknown as { openedAddresses: string[] }).openedAddresses[0]))
  const recur = new URL(address).searchParams.get("recur")
  say("old way of writing", { kind, onTheList: true, recur, shown })
  expect(recur).toBeNull()
})
