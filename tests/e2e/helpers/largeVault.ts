import { TASK_FOLDER } from "./aiTask"
import type { IndexedFolder } from "./noteIndex"

// A thousand made-up task notes, forty of them of today.

export const NOTES = 1000
export const TODAY_TASKS = 40

const pathOf = (i: number) => `${TASK_FOLDER}/Made-up task ${String(i).padStart(4, "0")}.md`
const ALL_PATHS = Array.from({ length: NOTES }, (_, i) => pathOf(i))

export const LARGE_FOLDER: IndexedFolder = { folder: TASK_FOLDER, paths: ALL_PATHS, today: ALL_PATHS.slice(0, TODAY_TASKS) }

const pad = (n: number) => String(n).padStart(2, "0")
export function dayFromNow(days: number): string {
  const day = new Date()
  day.setDate(day.getDate() + days)
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`
}

/** Forty tasks of today, half of them routines. Of the others half are routines of other weekdays, half of other dates. `round` tells one writing of them from the next. */
export function thousandNotes(round?: number): Record<string, string> {
  const notes: Record<string, string> = {}
  for (let i = 0; i < NOTES; i++) {
    const isToday = i < TODAY_TASKS
    const lines = ["---", "tags:", "  - task", `taskId: tc-e2e-large-${i}`]
    if (i % 2 === 0) {
      lines.push("isRoutine: true", "routine_interval: 1", "routine_enabled: true", `routine_start: "${dayFromNow(-60)}"`)
      if (isToday) lines.push("routine_type: daily")
      else lines.push("routine_type: weekly", `routine_weekday: ${(new Date().getDay() + 2 + (i % 4)) % 7}`)
    } else {
      lines.push(`target_date: "${isToday ? dayFromNow(0) : dayFromNow((i % 3 === 0 ? 1 : -1) * (2 + (i % 28)))}"`)
    }
    // The last slot is never past, so no task moves to another one.
    if (i % 4 < 2) lines.push(`scheduled_time: "${20 + (i % 4)}:${pad((i * 7) % 60)}"`)
    if (round !== undefined) lines.push(`made_up_round: ${round}`)
    lines.push("---", "", "A made-up note.", "")
    notes[pathOf(i)] = lines.join("\n")
  }
  return notes
}
