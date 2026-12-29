import fs from "node:fs"
import os from "node:os"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"
import { NoonClock } from "../../helpers/noonClock"
import { createNotes } from "../../helpers/vault"

declare const activeWindow: Window
const sha = process.env.CALENDAR_SHA
const after = sha === "b7075252d5c2a9adf26bfa097b961318b6fffc70"
if (!after && sha !== "e980e0952905e92e485b3e99198cbc5a3fe26d7f") throw new Error("Unexpected product")
if (process.platform !== "linux" || process.env.CALENDAR_OFFLINE !== "1" ||
    Object.keys(os.networkInterfaces()).join() !== "lo") throw new Error("Expected loopback only")

type Captured = { path: string; action: string | null; text: string | null; dates: string | null; recur: string | null }
type Guard = { capture: typeof window.open; calls: Captured[] }
declare global { interface Window { calendarGuard: Guard } }

const friday = "2027-09-17"
const until = ";UNTIL=20271126T145959Z"
const routine = ["isRoutine: true", "routine_enabled: true", 'routine_start: "2027-09-17"']
const end = 'routine_end: "2027-11-26"'
const notes = {
  Weekdays: [...routine, "routine_type: weekdays"],
  Fortnight: [...routine, "routine_type: weekly", "weekdays: [0, 5]", "routine_interval: 2", end],
  Monthly: [...routine, "routine_type: monthly_date", "routine_monthday: 17", "routine_interval: 1", end],
  Once: ['target_date: "2027-09-17"'],
  Weekends: [...routine, "routine_type: weekends"],
}
const file = (name: string) => TASK_FOLDER + "/" + name + ".md"

for (const language of ["ja", "en"] as const) {
  test.describe("Calendar export in " + language, () => {
    test.use({ language })
    test("the preview and the intercepted address describe the same sample", async ({ obsidian }) => {
      test.setTimeout(150_000)
      const { page } = obsidian
      const ja = language === "ja"
      const days = await page.evaluate((id) => {
        if (activeWindow !== window) throw new Error("Wrong window")
        const calls: Captured[] = []
        const capture: typeof window.open = (address) => {
          const url = new URL(String(address))
          const params = url.searchParams
          calls.push({ path: url.origin + url.pathname, action: params.get("action"), text: params.get("text"),
            dates: params.get("dates"), recur: params.get("recur") })
          return null
        }
        Object.defineProperty(window, "open", { value: capture, writable: false, configurable: false })
        Object.defineProperty(window, "calendarGuard", { value: Object.freeze({ calls, capture }) })
        if (activeWindow.open !== capture) throw new Error("No interception")
        const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
        plugin.settings.googleCalendar = { enabled: true, defaultDurationMinutes: 60 }
        return Math.round((new Date(2027, 8, 17, 12).getTime() - new Date().setHours(12, 0, 0, 0)) / 86400000)
      }, PLUGIN_ID)
      await new NoonClock().set(page, { days })
      expect(await todayKey(page)).toBe(friday)
      await createNotes(page, Object.fromEntries(Object.entries(notes).map(([name, fields]) =>
        [file(name), ["---", "tags: [task]", 'scheduled_time: "09:00"', ...fields, "---", ""].join("\n")])))
      await openTaskChute(page)

      async function record(name: keyof typeof notes, label: string | null, rule: string | null) {
        const date = name === "Weekends" ? "2027-09-18" : friday
        const key = date.replaceAll("-", "")
        await taskRow(page, file(name)).locator(".settings-task-button").click()
        await page.locator(".task-settings-tooltip .tooltip-item", {
          hasText: ja ? "Googleカレンダーに登録" : "Register calendar",
        }).click()
        const dialog = page.locator(".taskchute-calendar-export-modal")
        await expect(dialog).toBeVisible()
        const setting = (title: string) => dialog.locator(".setting-item").filter({
          has: page.getByText(title, { exact: true }),
        })
        await expect(setting(ja ? "タスク" : "Task").locator(".setting-item-description")).toHaveText(name)
        await expect(setting(ja ? "開始時刻" : "Start time").locator("input")).toHaveValue("09:00")
        await expect(dialog.locator("input[type=number]")).toHaveValue("60")
        const dateRow = setting(ja ? "日付" : "Date")
        const when = name === "Once" ? await dateRow.locator("input").inputValue()
          : await dateRow.locator(".setting-item-description").innerText()
        expect(when).toBe(date)
        const recurrence = setting(ja ? "繰り返し" : "Recurrence").locator(".setting-item-description")
        const shown = await recurrence.isVisible() ? await recurrence.innerText() : null

        const stem = "proof/" + language + "-" + name
        const button = dialog.getByRole("button", { name: ja ? "カレンダーを開く" : "Open calendar", exact: true })
        await expect(button).toBeVisible()
        await dialog.screenshot({ path: stem + ".png" })
        await page.evaluate(() => {
          const { calls, capture } = window.calendarGuard
          const lock = Object.getOwnPropertyDescriptor(window, "open")
          if (activeWindow !== window || activeWindow.open !== capture || calls.length !== 0 ||
              !lock || lock.writable !== false || lock.configurable !== false) {
            throw new Error("Unsafe calendar click")
          }
        })
        await button.click()
        await expect(dialog).toBeHidden()
        const calls = await page.evaluate(() => window.calendarGuard.calls.splice(0))
        expect(calls).toHaveLength(1)
        fs.writeFileSync(stem + ".json", JSON.stringify({
          sha, language, name, date: when, recurrence: shown, intercepted: calls[0],
        }, null, 2))
        expect.soft(shown, name).toBe(label)
        expect.soft(calls[0], name).toEqual({
          path: "https://calendar.google.com/calendar/render", action: "TEMPLATE", text: name,
          dates: key + "T000000Z/" + key + "T010000Z", recur: rule && "RRULE:FREQ=" + rule,
        })
      }

      await record("Weekdays", after ? (ja ? "毎週: 月, 火, 水, 木, 金" : "Repeats weekly: Mon, Tue, Wed, Thu, Fri") : null,
        after ? "WEEKLY;INTERVAL=1;BYDAY=MO,TU,WE,TH,FR" : null)
      await record("Fortnight", after ? (ja ? "2週ごと: 日, 金（2027-11-26まで）" : "Every 2 weeks: Sun, Fri through 2027-11-26")
        : (ja ? "毎週: 日, 金" : "Repeats weekly: Sun, Fri"), "WEEKLY;INTERVAL=2;WKST=SU;BYDAY=SU,FR" + until)
      await record("Monthly", after ? (ja ? "毎月繰り返します（2027-11-26まで）" : "Repeats monthly through 2027-11-26")
        : (ja ? "毎月のルーチンとして登録します" : "Registers as a monthly routine"), "MONTHLY;INTERVAL=1;BYMONTHDAY=17" + until)
      await record("Once", null, null)
      await page.locator(".taskchute-view-root .date-nav-arrow").last().click()
      await record("Weekends", after ? (ja ? "毎週: 日, 土" : "Repeats weekly: Sun, Sat") : null,
        after ? "WEEKLY;INTERVAL=1;BYDAY=SU,SA" : null)
    })
  })
}
