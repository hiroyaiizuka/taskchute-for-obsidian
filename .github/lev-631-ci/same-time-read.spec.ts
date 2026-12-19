import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures"
import { PLUGIN_ID, openTaskChute, todayKey } from "../helpers/aiTask"

// Two saves of different days of one month that both start before either
// read of the month returns, the way a view and a task reuse can, both keep
// their day in the real vault.

const statePath = (vaultDir: string, monthKey: string) =>
  path.join(vaultDir, "TaskChute", "Logs", `${monthKey}-state.json`)

const monthAhead = (today: string, years: number) => `${Number(today.slice(0, 4)) + years}${today.slice(4, 7)}`

type SavedDay = { comments?: Array<{ text: string }> }

function commentsByDay(file: string): Record<string, string[]> | string {
  if (!fs.existsSync(file)) return "no file"
  try {
    const days = (JSON.parse(fs.readFileSync(file, "utf8")) as { days: Record<string, SavedDay> }).days
    return Object.fromEntries(
      Object.entries(days)
        .filter(([, day]) => (day.comments ?? []).length > 0)
        .map(([key, day]) => [key, (day.comments ?? []).map((c) => c.text)]),
    )
  } catch {
    return "unreadable"
  }
}

/** Saves a comment on the 2nd and one on the 5th of the month in one turn, as `TaskReuseService` saves a day. */
async function saveTwoDaysAtOnce(page: Page, monthKey: string) {
  await page.evaluate(
    async ([id, month]) => {
      type DayState = Record<string, unknown>
      const plugin = window.app.plugins.plugins[id] as {
        dayStateService: { saveDay(date: Date, state: DayState): Promise<void> }
      }
      const [year, monthNumber] = month.split("-").map(Number)
      const day = (text: string): DayState => ({
        hiddenRoutines: [],
        deletedInstances: [],
        duplicatedInstances: [],
        slotOverrides: {},
        orders: {},
        comments: [{ id: text, at: 2000, text, updatedAt: 2000 }],
      })
      await Promise.all([
        plugin.dayStateService.saveDay(new Date(year, monthNumber - 1, 2), day("on the 2nd")),
        plugin.dayStateService.saveDay(new Date(year, monthNumber - 1, 5), day("on the 5th")),
      ])
    },
    [PLUGIN_ID, monthKey] as const,
  )
}

test("two saves into a month with no file yet both keep their day", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  const monthKey = monthAhead(await todayKey(page), 1)
  await openTaskChute(page)
  expect(fs.existsSync(statePath(vaultDir, monthKey))).toBe(false)

  await saveTwoDaysAtOnce(page, monthKey)

  await expect
    .poll(() => commentsByDay(statePath(vaultDir, monthKey)))
    .toEqual({ [`${monthKey}-02`]: ["on the 2nd"], [`${monthKey}-05`]: ["on the 5th"] })
})

test("two saves into a month whose file they read whole both keep their day and the other days", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  const monthKey = monthAhead(await todayKey(page), 2)
  const content = JSON.stringify(
    {
      days: {
        [`${monthKey}-01`]: {
          hiddenRoutines: [],
          deletedInstances: [],
          duplicatedInstances: [],
          slotOverrides: {},
          orders: {},
          comments: [{ id: "c-1", at: 1000, text: "kept comment", updatedAt: 1000 }],
        },
      },
      metadata: { version: "1.0", lastUpdated: "2026-01-01T00:00:00.000Z" },
    },
    null,
    2,
  )
  fs.mkdirSync(path.dirname(statePath(vaultDir, monthKey)), { recursive: true })
  fs.writeFileSync(statePath(vaultDir, monthKey), content)
  await page.waitForFunction(
    ([p, size]) => {
      const vault = window.app.vault as unknown as { getAbstractFileByPath(path: string): { stat?: { size: number } } | null }
      return vault.getAbstractFileByPath(p)?.stat?.size === size
    },
    [`TaskChute/Logs/${monthKey}-state.json`, Buffer.byteLength(content)] as const,
  )
  await openTaskChute(page)

  await saveTwoDaysAtOnce(page, monthKey)

  await expect
    .poll(() => commentsByDay(statePath(vaultDir, monthKey)))
    .toEqual({
      [`${monthKey}-01`]: ["kept comment"],
      [`${monthKey}-02`]: ["on the 2nd"],
      [`${monthKey}-05`]: ["on the 5th"],
    })
})
