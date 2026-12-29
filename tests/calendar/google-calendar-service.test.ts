import { GoogleCalendarService } from "@/features/calendar/services/GoogleCalendarService"
import { RoutineService } from "@/features/routine/services/RoutineService"
import type { TaskData, TaskInstance } from "@/types"

type InstanceOverrides = Omit<Partial<TaskInstance>, "task"> & {
  task?: Partial<TaskData>
}

const createInstance = (overrides: InstanceOverrides = {}): TaskInstance => {
  const baseTask = {
    path: "Tasks/sample.md",
    name: "Sample task",
    displayTitle: "Display title",
    frontmatter: { estimatedMinutes: 30 },
    isRoutine: false,
    file: { path: "Tasks/sample.md" } as unknown as import("obsidian").TFile,
  }

  const inst: TaskInstance = {
    instanceId: "inst-1",
    state: "idle",
    slotKey: "8:00-12:00",
    date: "2025-12-17",
    task: baseTask,
    ...overrides,
  } as TaskInstance

  if (overrides.task) {
    inst.task = { ...baseTask, ...overrides.task }
  }

  return inst
}

const createService = (noteBody = "Body text") => {
  const app = {
    vault: {
      getName: jest.fn(() => "VaultName"),
      read: jest.fn(async () => noteBody),
    },
  } as unknown as import("obsidian").App

  return {
    app,
    service: new GoogleCalendarService(app),
  }
}

const settings = {
  enabled: true,
  defaultDurationMinutes: 60,
}

describe("GoogleCalendarService", () => {
  test("builds event from scheduled time and estimate", async () => {
    const { service } = createService("---\ntitle: test\n---\nBody text")
    const inst = createInstance({
      task: {
        path: "Tasks/sample.md",
        name: "Sample task",
        displayTitle: "Display title",
        frontmatter: { scheduled_time: "09:00", estimatedMinutes: 30 },
        isRoutine: false,
      },
      slotKey: "8:00-12:00",
    })

    const event = await service.buildEventFromTask(inst, settings, {
      viewDate: new Date("2025-12-17T00:00:00"),
      defaultDurationMinutes: 60,
    })

    expect(event.startTimeText).toBe("09:00")
    expect(event.endTimeText).toBe("09:30")
    expect(event.dateKey).toBe("2025-12-17")
    expect(event.description).toBe("Body text")
  })

  test("falls back to slot start when no scheduled time", async () => {
    const { service } = createService("")
    const inst = createInstance({
      task: {
        path: "Tasks/slot.md",
        name: "Slot task",
        displayTitle: "Slot task",
        frontmatter: { estimatedMinutes: 45 },
        isRoutine: false,
        file: { path: "Tasks/slot.md" } as unknown as import("obsidian").TFile,
      },
      slotKey: "12:00-16:00",
    })

    const event = await service.buildEventFromTask(inst, settings, {
      viewDate: new Date("2025-12-17T00:00:00"),
      defaultDurationMinutes: 45,
    })

    expect(event.startTimeText).toBe("12:00")
    expect(event.endTimeText).toBe("12:45")
    expect(event.description).toBe("")
  })

  test("buildEventUrl encodes title and details", async () => {
    const { service } = createService("")
    const inst = createInstance({
      task: {
        path: "Tasks/url.md",
        name: "URL Task",
        displayTitle: "URL Task",
        frontmatter: { scheduled_time: "10:00" },
        isRoutine: false,
      },
    })

    const event = await service.buildEventFromTask(inst, settings, {
      viewDate: new Date("2025-12-17T00:00:00"),
      defaultDurationMinutes: 60,
    })

    const url = service.buildEventUrl(event)
    expect(url).toContain("action=TEMPLATE")
    expect(url).toContain("text=URL+Task")
    expect(url).toContain("details=")
    expect(url).toContain("calendar.google.com")
  })

  test("adds RRULE for weekly routine", async () => {
    const { service } = createService("")
    const inst = createInstance({
      task: {
        path: "Tasks/routine.md",
        name: "Routine",
        displayTitle: "Routine",
        frontmatter: {
          routine_type: "weekly",
          routine_weekday: 0,
          routine_interval: 1,
          scheduled_time: "07:00",
        },
        isRoutine: true,
      },
      date: "2025-12-21",
    })

    const event = await service.buildEventFromTask(inst, settings, {
      viewDate: new Date("2025-12-21T00:00:00"),
      defaultDurationMinutes: 30,
    })

    const url = service.buildEventUrl(event)
    expect(url).toContain("recur=RRULE%3AFREQ%3DWEEKLY%3BINTERVAL%3D1%3BBYDAY%3DSU")
  })

  test.each<[string, Record<string, unknown>, string, string]>([
    [
      "one weekday, monthly weekdays left over",
      { routine_weekday: 1, routine_weeks: [2], routine_weekdays: [3] },
      "MO",
      "2025-12-22",
    ],
    [
      "several weekdays, monthly weekdays left over",
      { weekdays: [1, 5], routine_weekday: 1, routine_weekdays: [3] },
      "MO,FR",
      "2025-12-19",
    ],
    ["an empty weekday list", { weekdays: [], routine_weekday: 1 }, "MO", "2025-12-22"],
    ["several weekdays", { weekdays: [1, 3] }, "MO,WE", "2025-12-17"],
    ["only monthly weekdays", { routine_weekdays: [3] }, "WE", "2025-12-17"],
  ])("weekly RRULE uses the weekdays the task list shows: %s", async (_shape, fields, byDay, dateKey) => {
    const { service } = createService("")
    const inst = createInstance({
      task: {
        isRoutine: true,
        ...fields,
        frontmatter: { routine_type: "weekly", ...fields },
      },
    })

    const event = await service.buildEventFromTask(inst, settings, {
      viewDate: new Date("2025-12-17T00:00:00"),
      defaultDurationMinutes: 30,
    })

    expect(event.recurrenceRule).toBe(`FREQ=WEEKLY;INTERVAL=1;BYDAY=${byDay}`)
    expect(event.dateKey).toBe(dateKey)
  })

  test.each([
    ["weekdays", 1, "2025-12-20", "2025-12-22", "BYDAY=MO,TU,WE,TH,FR"],
    ["weekends", 1, "2025-12-19", "2025-12-20", "BYDAY=SU,SA"],
    ["weekends", 2, "2025-12-21", "2025-12-28", "WKST=SU;BYDAY=SU,SA"],
  ] as const)("exports legacy %s every %i week(s) from the first listed day", async (type, interval, date, first, days) => {
    const { service } = createService()
    const frontmatter = {
      isRoutine: true, routine_type: type, routine_interval: interval, routine_start: "2025-12-14",
      weekdays: [3], routine_weekday: 3,
    }
    const rule = RoutineService.parseFrontmatter(frontmatter)
    expect(RoutineService.isDue(date, rule)).toBe(false)
    expect(RoutineService.isDue(first, rule)).toBe(true)
    const inst = createInstance({
      date, task: { isRoutine: true, routine_type: "weekly", weekdays: [3], frontmatter },
    })
    const event = await service.buildEventFromTask(inst, settings, {
      viewDate: new Date(`${date}T00:00:00`), defaultDurationMinutes: 30,
    })

    expect(new URL(service.buildEventUrl(event)).searchParams.get("recur")).toBe(
      `RRULE:FREQ=WEEKLY;INTERVAL=${interval};${days}`,
    )
    expect(event.dateKey).toBe(first)
  })

  // Weeks start on Sunday, as in the task list: those of the 14th and the 28th have it.
  test.each([
    ["in the middle of its week", [1, 3, 5], "2025-12-17", "2025-12-17"],
    ["moved to a day after its last one", [1, 3], "2025-12-18", "2025-12-29"],
    ["moved into the week between", [1, 3], "2025-12-23", "2025-12-29"],
  ])("a routine of every two weeks begins in a week that has it: %s", async (_case, weekdays, date, dateKey) => {
    const { service } = createService("")
    const inst = createInstance({
      date,
      task: {
        isRoutine: true,
        frontmatter: {
          isRoutine: true, routine_type: "weekly", routine_interval: 2, routine_start: "2025-12-15", weekdays,
        },
      },
    })

    const event = await service.buildEventFromTask(inst, settings, {
      viewDate: new Date(`${date}T00:00:00`),
      defaultDurationMinutes: 30,
    })

    expect(event.dateKey).toBe(dateKey)
  })

  test.each<[string, Partial<TaskData>, string]>([
    ["one weekday on the task", { routine_week: 2, routine_weekday: 3 }, "2WE"],
    [
      "one weekday in frontmatter, last Sunday",
      { frontmatter: { routine_week: "last", routine_weekday: 0 } },
      "-1SU",
    ],
    [
      "several weekdays",
      { frontmatter: { routine_week: 2, routine_weekdays: [1, 3] } },
      "2MO,2WE",
    ],
    [
      "saved in the routine editor",
      {
        frontmatter: {
          routine_weeks: [2],
          routine_week: 2,
          routine_weekdays: [3],
          routine_weekday: 3,
        },
      },
      "2WE",
    ],
  ])("adds RRULE for monthly weekday routine: %s", async (_shape, task, byDay) => {
    const { service } = createService("")
    const inst = createInstance({
      task: { routine_type: "monthly", isRoutine: true, ...task },
    })

    const event = await service.buildEventFromTask(inst, settings, {
      viewDate: new Date("2025-12-17T00:00:00"),
      defaultDurationMinutes: 30,
    })

    const url = new URL(service.buildEventUrl(event))
    expect(url.searchParams.get("recur")).toBe(
      `RRULE:FREQ=MONTHLY;INTERVAL=1;BYDAY=${byDay}`,
    )
  })

  test("adds RRULE for monthly date routine", async () => {
    const { service } = createService("")
    const inst = createInstance({
      task: {
        path: "Tasks/routine-date.md",
        name: "Routine date",
        displayTitle: "Routine date",
        frontmatter: {
          routine_type: "monthly_date",
          routine_interval: 1,
          routine_monthdays: [1, 15, "last"],
          scheduled_time: "07:00",
        },
        isRoutine: true,
      },
      date: "2025-12-15",
    })

    const event = await service.buildEventFromTask(inst, settings, {
      viewDate: new Date("2025-12-15T00:00:00"),
      defaultDurationMinutes: 30,
    })

    const url = service.buildEventUrl(event)
    expect(url).toContain(
      "recur=RRULE%3AFREQ%3DMONTHLY%3BINTERVAL%3D1%3BBYMONTHDAY%3D1%2C15%2C-1",
    )
  })

  describe("routine_end", () => {
    const exportRoutine = async (
      fields: Record<string, unknown>,
      date: string,
      overrideStartTime = "09:00",
    ) => {
      const { service } = createService("")
      const inst = createInstance({
        date,
        task: { isRoutine: true, frontmatter: { isRoutine: true, ...fields } },
      })
      return service.buildEventFromTask(inst, settings, {
        viewDate: new Date(`${date}T00:00:00`),
        defaultDurationMinutes: 30,
        overrideStartTime,
      })
    }
    const endOfDayUtc = (date: string) =>
      new Date(`${date}T23:59:59`).toISOString().replace(/[-:]|\.000/g, "")

    const daily = { routine_type: "daily" }
    const monday = { routine_type: "weekly", routine_weekday: 1 }
    const monWedFri = { routine_type: "weekly", weekdays: [1, 3, 5] }
    const secondWednesday = { routine_type: "monthly", routine_week: 2, routine_weekday: 3 }
    const the17th = { routine_type: "monthly_date", routine_monthday: 17 }

    test.each<[string, Record<string, unknown>, string, string, string, string | null]>([
      ["daily", daily, "2026-03-31", "2025-12-17", "2025-12-17", "FREQ=DAILY;INTERVAL=1"],
      ["weekly", monWedFri, "2026-03-31", "2025-12-17", "2025-12-17", "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE,FR"],
      ["every two weeks with a Sunday", { routine_type: "weekly", routine_interval: 2, routine_start: "2025-12-14", weekdays: [0, 3] }, "2026-03-31", "2025-12-17", "2025-12-17", "FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=SU,WE"],
      ["monthly weekday", secondWednesday, "2026-03-31", "2025-12-10", "2025-12-10", "FREQ=MONTHLY;INTERVAL=1;BYDAY=2WE"],
      ["monthly date", the17th, "2026-03-31", "2025-12-17", "2025-12-17", "FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=17"],
      ["every two days, no start date", { ...daily, routine_interval: 2 }, "2026-03-31", "2025-12-17", "2025-12-17", "FREQ=DAILY;INTERVAL=2"],
      ["first event on the last day", daily, "2025-12-17", "2025-12-17", "2025-12-17", "FREQ=DAILY;INTERVAL=1"],
      ["first event moved up to the last day", monWedFri, "2025-12-22", "2025-12-20", "2025-12-22", "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE,FR"],
      ["days left before the end of the week", monWedFri, "2025-12-19", "2025-12-17", "2025-12-17", "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE,FR"],
      ["none of its days left", monWedFri, "2025-12-19", "2025-12-20", "2025-12-20", null],
      ["moved past the end, weekly", monday, "2025-12-15", "2025-12-17", "2025-12-17", null],
      ["moved past the end, monthly", secondWednesday, "2025-12-10", "2025-12-12", "2025-12-12", null],
    ])("ends the exported routine on its last day: %s", async (_case, fields, end, date, dateKey, rule) => {
      const event = await exportRoutine({ ...fields, routine_end: end }, date)

      expect(event.dateKey).toBe(dateKey)
      expect(event.recurrenceRule).toBe(rule && `${rule};UNTIL=${endOfDayUtc(end)}`)
    })

    test.each([
      ["missing", undefined, ""],
      ["empty", "", ""],
      ["not YYYY-MM-DD", "2026/03/31", ""],
      ["a day that does not exist", "2026-02-31", `;UNTIL=${endOfDayUtc("2026-03-03")}`],
    ])("reads the end date like the task list does: %s", async (_case, end, until) => {
      const event = await exportRoutine({ ...daily, routine_end: end }, "2025-12-17")

      expect(event.recurrenceRule).toBe(`FREQ=DAILY;INTERVAL=1${until}`)
    })

    test("keeps every start on the last day and none on the next day", async () => {
      const starts = await Promise.all(
        [["2025-12-17", "00:00"], ["2025-12-17", "09:00"], ["2025-12-17", "23:59"], ["2025-12-18", "00:00"]].map(
          async ([date, time]) => (await exportRoutine(daily, date, time)).start,
        ),
      )
      const { recurrenceRule } = await exportRoutine({ ...daily, routine_end: "2025-12-17" }, "2025-12-17")
      const [, ...parts] = /UNTIL=(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(recurrenceRule ?? "") ?? []
      const [year, month, day, hour, minute, second] = parts.map(Number)
      const until = new Date(Date.UTC(year, month - 1, day, hour, minute, second))

      expect(starts.map((start) => start <= until)).toEqual([true, true, true, false])
    })
  })
})
