import { GoogleCalendarService } from "@/features/calendar/services/GoogleCalendarService"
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
      "2025-12-22",
    ],
    ["an empty weekday list", { weekdays: [], routine_weekday: 1 }, "MO", "2025-12-22"],
    ["several weekdays", { weekdays: [1, 3] }, "MO,WE", "2025-12-22"],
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
})
