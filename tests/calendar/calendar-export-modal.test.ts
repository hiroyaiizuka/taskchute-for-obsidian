import type { App } from "obsidian"
import { GoogleCalendarService } from "@/features/calendar/services/GoogleCalendarService"
import { CalendarExportModal } from "@/features/calendar/ui/CalendarExportModal"
import { t } from "@/i18n"
import { setObsidianLanguage } from "@tests/utils/locale"

const localTime = (time: string) => new Date(time).toISOString().replace(/[-:]|\.000/g, "")

async function exportFromDialog(fields: Record<string, unknown> | null) {
  const open = jest.spyOn(window, "open").mockReturnValue(null)
  const app = {} as App
  const isRoutine = fields !== null
  const modal = new CalendarExportModal({
    app, service: new GoogleCalendarService(app), isRoutine,
    instance: {
      instanceId: "sample", state: "idle", slotKey: "8:00-12:00", date: "2025-12-17",
      task: {
        name: "Sample", path: "Sample.md", file: null, isRoutine, scheduledTime: "09:00",
        frontmatter: { isRoutine, routine_start: "2025-12-17", ...fields },
      },
    },
    viewDate: new Date(2025, 11, 17), settings: { enabled: true },
    getDisplayTitle: (inst) => inst.task.name,
    tv: (key, fallback, vars) => t(`taskChuteView.${key}`, fallback, vars),
  })
  modal.open()
  await new Promise((resolve) => setTimeout(resolve, 0))
  const row = Array.from(modal.contentEl.querySelectorAll(".setting-item-info:not(.is-hidden)"))
    .find((el) => el.querySelector(".setting-item-name")?.textContent === t("taskChuteView.calendar.export.recurrence"))
  const label = row?.querySelector(".setting-item-description")?.textContent
  modal.contentEl.querySelector<HTMLButtonElement>("button.create")!.click()
  expect(open).toHaveBeenCalledTimes(1)
  const url = new URL(String(open.mock.calls[0][0]))
  expect(url.searchParams.get("dates")).toBe(
    `${localTime("2025-12-17T09:00:00")}/${localTime("2025-12-17T10:00:00")}`,
  )
  return { label, recur: url.searchParams.get("recur") }
}

afterEach(() => {
  jest.restoreAllMocks()
  setObsidianLanguage("en")
})

describe.each(["ja", "en"] as const)("calendar preview and outgoing address (%s)", (locale) => {
  beforeEach(() => setObsidianLanguage(locale))

  test.each<[Record<string, unknown>, string, string, string]>([
    [{ routine_type: "weekly", weekdays: [0, 3] }, "WEEKLY;INTERVAL=2;WKST=SU;BYDAY=SU,WE",
      "2週ごと: 日, 水", "Every 2 weeks: Sun, Wed"],
    [{ routine_type: "daily" }, "DAILY;INTERVAL=2", "2日ごと", "Every 2 days"],
    [{ routine_type: "monthly_date", routine_monthday: 17, routine_interval: 1 }, "MONTHLY;INTERVAL=1;BYMONTHDAY=17",
      "毎月繰り返します", "Repeats monthly"],
    [{ routine_type: "monthly_date", routine_monthday: 17 }, "MONTHLY;INTERVAL=2;BYMONTHDAY=17",
      "2か月ごと", "Every 2 months"],
  ])("shows the interval and inclusive local end for %j", async (fields, rule, ja, en) => {
    const result = await exportFromDialog({ routine_interval: 2, ...fields, routine_end: "2026-02-26" })
    expect(result.recur).toBe(`RRULE:FREQ=${rule};UNTIL=${localTime("2026-02-26T23:59:59")}`)
    expect(result.label).toBe(locale === "ja" ? `${ja}（2026-02-26まで）` : `${en} through 2026-02-26`)
  })

  test("shows the same weekdays as the legacy rule", async () => {
    expect(await exportFromDialog({ routine_type: "weekdays" })).toEqual({
      label: locale === "ja" ? "毎週: 月, 火, 水, 木, 金" : "Repeats weekly: Mon, Tue, Wed, Thu, Fri",
      recur: "RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TU,WE,TH,FR",
    })
  })

  test.each([
    null,
    { routine_type: "weekdays", routine_enabled: false },
    { routine_type: "weekends", routine_end: "2025-12-19" },
  ])("omits recurrence when there is no next occurrence: %j", async (fields) => {
    expect(await exportFromDialog(fields)).toEqual({ label: undefined, recur: null })
  })
})
