import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { reply, writeFakeAgent, type FakeStep } from "../../helpers/fakeAgent"
import { NoonClock } from "../../helpers/noonClock"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"

// What #535 and #537 do on a real screen where no spec of the repository looks: the address handed
// to Google Calendar, and a chat of an earlier day that is still needed. Google is never reached.
// Lives on ci/verify-map only.

const say = (name: string, what: unknown) => console.log(`PROBE ${JSON.stringify({ name, what })}`)

test("the calendar gets the weekdays and the end date of the list", async ({ obsidian }) => {
  test.setTimeout(180_000)
  const { page } = obsidian
  const day = await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    plugin.settings.googleCalendar = { ...(plugin.settings.googleCalendar as object), enabled: true }
    const opened: string[] = []
    ;(window as unknown as { openedAddresses: string[] }).openedAddresses = opened
    window.open = ((url: string) => {
      opened.push(String(url))
      return null
    }) as typeof window.open
    const pad = (n: number) => String(n).padStart(2, "0")
    const key = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    const now = new Date()
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 60, 23, 59, 59)
    return {
      today: key(now),
      weekday: now.getDay(),
      nth: Math.ceil(now.getDate() / 7),
      end: key(end),
      until: end.toISOString().replace(/[-:]|\.000/g, ""),
      starts: new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9).toISOString().replace(/[-:]|\.000/g, ""),
    }
  }, PLUGIN_ID)
  const codes = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"]
  const code = codes[day.weekday]
  const yesterday = (day.weekday + 6) % 7
  const other = (day.weekday + 2) % 7
  const biweekly = [...new Set([0, day.weekday, 3])].sort()
  const byDay = (days: number[]) => days.map((d) => codes[d]).join(",")
  const note = (lines: string[]) =>
    ["---", "tags: [task]", "isRoutine: true", "routine_enabled: true", `routine_start: "${day.today}"`, 'scheduled_time: "09:00"', ...lines, "---", ""].join("\n")
  const cases: Record<string, { lines: string[]; rule: string }> = {
    "Monthly one weekday": {
      lines: ["routine_type: monthly", "routine_interval: 1", `routine_week: ${day.nth}`, `routine_weekday: ${day.weekday}`],
      rule: `FREQ=MONTHLY;INTERVAL=1;BYDAY=${day.nth}${code}`,
    },
    "Weekly once monthly": {
      lines: ["routine_type: weekly", "routine_interval: 1", `routine_weekday: ${day.weekday}`, "routine_weeks: [2]", `routine_weekdays: [${other}]`],
      rule: `FREQ=WEEKLY;INTERVAL=1;BYDAY=${code}`,
    },
    "Weekly with an end": {
      lines: ["routine_type: weekly", "routine_interval: 1", `weekdays: [${yesterday}, ${day.weekday}]`, `routine_end: "${day.end}"`],
      rule: `FREQ=WEEKLY;INTERVAL=1;BYDAY=${byDay([yesterday, day.weekday])};UNTIL=${day.until}`,
    },
    "Every two weeks with Sunday": {
      lines: ["routine_type: weekly", "routine_interval: 2", `weekdays: [${biweekly.join(", ")}]`],
      rule: `FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=${byDay(biweekly)}`,
    },
    "Daily with an end": {
      lines: ["routine_type: daily", "routine_interval: 1", `routine_end: "${day.end}"`],
      rule: `FREQ=DAILY;INTERVAL=1;UNTIL=${day.until}`,
    },
  }
  await createNotes(page, Object.fromEntries(Object.entries(cases).map(([name, { lines }]) => [`${TASK_FOLDER}/${name}.md`, note(lines)])))
  await openTaskChute(page)
  let count = 0
  for (const [name, { rule }] of Object.entries(cases)) {
    await taskRow(page, `${TASK_FOLDER}/${name}.md`).locator(".settings-task-button").click()
    await page.locator(".task-settings-tooltip .tooltip-item", { hasText: "Register calendar" }).click()
    const dialog = page.locator(".taskchute-calendar-export-modal")
    await expect(dialog).toBeVisible()
    const setting = (label: string) => dialog.locator(".setting-item", { hasText: label }).first().locator(".setting-item-description")
    await expect(setting("Recurrence")).not.toHaveText("")
    const shown = { recurrence: await setting("Recurrence").innerText(), date: await setting("Date").innerText() }
    await dialog.getByRole("button", { name: "Open calendar" }).click()
    count += 1
    await expect.poll(() => page.evaluate(() => (window as unknown as { openedAddresses: string[] }).openedAddresses.length)).toBe(count)
    const address = new URL(await page.evaluate(() => (window as unknown as { openedAddresses: string[] }).openedAddresses.at(-1)!))
    say(name, { ...shown, recur: address.searchParams.get("recur"), dates: address.searchParams.get("dates") })
    expect.soft(address.hostname).toBe("calendar.google.com")
    expect.soft(address.searchParams.get("recur"), name).toBe(`RRULE:${rule}`)
    expect.soft(address.searchParams.get("dates")?.split("/")[0], name).toBe(day.starts)
    expect.soft(shown.date, name).toBe(day.today)
  }
})

const TASK = `${TASK_FOLDER}/Morning briefing.md`

async function setUp(page: Page, vaultDir: string, home: string, turn: FakeStep[], startTime?: string) {
  const clock = new NoonClock()
  await clock.set(page)
  const agent = writeFakeAgent(home, { turns: [turn, [reply("Done.")]] })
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
    timers: async () => (await readJsonFile<{ date: string; startTime: string }[]>(path.join(logs, "running-task.json"))).map(({ date }) => date),
    logged: async () => {
      const file = path.join(logs, `${firstDay.slice(0, 7)}-tasks.json`)
      if (!fs.existsSync(file)) return []
      const { taskExecutions } = await readJsonFile<{ taskExecutions?: Record<string, { durationSec: number }[]> }>(file)
      return (taskExecutions?.[firstDay] ?? []).map(({ durationSec }) => durationSec)
    },
    check: () => page.evaluate(() => window.dispatchEvent(new Event("focus"))),
    nextDay: async () => {
      await clock.set(page, { days: 1 })
      await page.locator(".taskchute-view-root .date-nav-arrow").last().click()
      await expect.poll(() => rowState(taskRow(page, TASK))).toBe("idle")
    },
  }
}

test("a start time typed into the row ends yesterday's chat that waits, and starts today's AI", async ({ obsidian, home }) => {
  test.setTimeout(120_000)
  const { page, vaultDir } = obsidian
  const days = await setUp(page, vaultDir, home!, [reply("Three things today.")])
  const row = taskRow(page, TASK)
  await row.locator(".play-stop-button").click()
  await expect(page.locator(".ai-chat__reply")).toHaveText("Three things today.", { timeout: 20_000 })
  await expect.poll(days.timers).toEqual([days.firstDay])
  await days.nextDay()
  await row.locator(".task-time-start").click()
  await page.locator(".taskchute-time-popup-input").fill("11:30")
  await page.locator(".taskchute-time-popup-input").press("Enter")
  await expect.poll(days.asked, { timeout: 20_000 }).toBe(2)
  await expect.poll(() => rowState(row)).toBe("running")
  const seen = { timers: await days.timers(), logged: await days.logged(), time: await row.locator(".task-time-start").innerText() }
  say("typed start time", { ...seen, notices: await page.locator(".notice").allInnerTexts() })
  expect(seen.timers).toEqual([await todayKey(page)])
  expect(seen.time).toBe("11:30")
  expect(seen.logged).toHaveLength(1)
  expect(seen.logged[0]).toBeLessThan(600)
})

test("yesterday's chat that waits for an answer holds back the start by time, is told once, and × lets it start", async ({ obsidian, home }) => {
  test.setTimeout(180_000)
  const { page, vaultDir } = obsidian
  const days = await setUp(page, vaultDir, home!, [{ ask: "Send the mail" }, reply("Sent.")], "00:00")
  const row = taskRow(page, TASK)
  await days.check()
  await expect.poll(() => rowState(row), { timeout: 20_000 }).toBe("running")
  await expect.poll(days.asked, { timeout: 20_000 }).toBe(1)
  await page.waitForTimeout(3_000)
  await days.nextDay()
  await days.check()
  const told = page.locator(".notice", { hasText: "has not started" })
  await expect(told).toHaveCount(1, { timeout: 20_000 })
  const text = await told.innerText()
  await page.waitForTimeout(3_000)
  await days.check()
  await page.waitForTimeout(3_000)
  const held = { text, notices: await told.count(), row: await rowState(row), timers: await days.timers(), asked: days.asked() }
  say("held at the start time", held)
  expect.soft(held).toMatchObject({ notices: 1, row: "idle", timers: [days.firstDay], asked: 1 })
  expect.soft(text).toContain("is waiting for your answer")

  await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
  await page.locator(".ai-chat__row[data-run]", { hasText: "Morning briefing" }).click()
  await told.click()
  await page.locator(".ai-chat__open-tab", { hasText: "Morning briefing" }).locator(".ai-chat__open-tab-close").click()
  await page.locator(".taskchute-confirm-modal").getByRole("button", { name: "Stop and close" }).click()
  await expect.poll(days.timers).toEqual([])
  const closed = Date.now()
  // No focus event from here on: the check of every minute finds it.
  await expect.poll(days.asked, { timeout: 80_000 }).toBe(2)
  say("started after the close", { seconds: Math.round((Date.now() - closed) / 1000), row: await rowState(row), timers: await days.timers() })
  expect(await days.timers()).toEqual([await todayKey(page)])
})

test("start-ai says that the AI of a timer left by a closed Obsidian is over", async ({ obsidian, home }) => {
  test.setTimeout(180_000)
  const agent = writeFakeAgent(home!, { turns: [[reply("One.")]] })
  await enableAiTasks(obsidian.page, agent.cli)
  const today = await todayKey(obsidian.page)
  await createNotes(obsidian.page, {
    [TASK]: ["---", "tags: [task]", "taskId: tc-task-probe", `target_date: "${today}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Brief me.", ""].join("\n"),
  })
  await openTaskChute(obsidian.page)
  const ask = async (requestId: string) => {
    await obsidian.page.evaluate(
      (params) => (window as unknown as { OBS_ACT(params: Record<string, string>): void }).OBS_ACT(params),
      { action: "taskchute", op: "start-ai", taskId: "tc-task-probe", requestId },
    )
    const file = path.join(obsidian.vaultDir, "TaskChute/Logs/ai-requests", `${requestId}.json`)
    await expect.poll(() => fs.existsSync(file), { timeout: 30_000 }).toBe(true)
    const { ok, reason, runs, aiRunning } = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>
    return { ok, reason, runs: (runs as unknown[]).length, aiRunning }
  }
  await taskRow(obsidian.page, TASK).locator(".play-stop-button").click()
  await expect(obsidian.page.locator(".ai-chat__reply")).toHaveText("One.", { timeout: 20_000 })
  const running = await ask("probe-running")
  await obsidian.reopen()
  await enableAiTasks(obsidian.page, agent.cli)
  await openTaskChute(obsidian.page)
  await expect.poll(() => rowState(taskRow(obsidian.page, TASK)), { timeout: 20_000 }).toBe("running")
  const left = await ask("probe-left")
  say("start-ai", { running, left })
  expect(running).toEqual({ ok: true, reason: "already_running", runs: 1, aiRunning: undefined })
  expect(left).toEqual({ ok: true, reason: "already_running", runs: 0, aiRunning: false })
})
