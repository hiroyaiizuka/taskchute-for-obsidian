import type { TaskInstance } from '@/types'
import { readEstimateMinutes } from './estimateMinutes'

/**
 * LEV-500: when today ends, worked out from the estimates alone (no AI).
 *
 *   end = now + what is left of the running task + every remaining estimate
 *
 * A task with a start time keeps its time: when the cursor reaches it early,
 * the cursor jumps to the start time instead of pulling the task forward.
 */
export interface DayForecast {
  endAt: Date
  /** Minutes of estimates still ahead (running remainder included). */
  remainingMinutes: number
  /** Remaining tasks that have an estimate. */
  estimatedCount: number
  /** Tasks still to do without an estimate; they count as 0. */
  unestimatedCount: number
  /** Minutes past the desired end time, 0 when it fits or none is set. */
  overflowMinutes: number
}

export interface ForecastInput {
  /** The person's tasks of the day, in the order the list shows them. */
  instances: ReadonlyArray<Pick<TaskInstance, 'task' | 'state' | 'startTime'>>
  now: Date
  /** The day the list is for; scheduled times are on it. */
  day?: Date
  desiredEnd: Date | null
}

const MINUTE = 60_000

/** A clock time, or one past midnight written on from 24 (`25:00`, up to `29:59`). */
export const DESIRED_END = /^([01]?\d|2\d):([0-5]\d)$/u

export function computeDayForecast({ instances, now, day = now, desiredEnd }: ForecastInput): DayForecast {
  let cursor = now.getTime()
  let remaining = 0
  let estimated = 0
  let unestimated = 0

  for (const inst of instances) {
    if (inst.state !== 'running') continue
    const est = readEstimateMinutes(inst)
    if (est === null) {
      unestimated++
      continue
    }
    estimated++
    const elapsed = inst.startTime ? (now.getTime() - inst.startTime.getTime()) / MINUTE : 0
    const left = Math.max(0, est - elapsed)
    remaining += left
    cursor += left * MINUTE
  }

  for (const inst of instances) {
    if (inst.state !== 'idle') continue
    const scheduled = scheduledAt(inst.task.scheduledTime, day)
    if (scheduled !== null && scheduled > cursor) cursor = scheduled
    const est = readEstimateMinutes(inst)
    if (est === null) {
      unestimated++
      continue
    }
    estimated++
    remaining += est
    cursor += est * MINUTE
  }

  const endAt = new Date(Math.round(cursor / MINUTE) * MINUTE)
  const overflowMinutes = desiredEnd
    ? Math.max(0, Math.round((endAt.getTime() - desiredEnd.getTime()) / MINUTE))
    : 0
  return {
    endAt,
    remainingMinutes: Math.round(remaining),
    estimatedCount: estimated,
    unestimatedCount: unestimated,
    overflowMinutes,
  }
}

function scheduledAt(value: unknown, day: Date): number | null {
  if (typeof value !== 'string') return null
  const m = /^(\d{1,2}):(\d{2})/u.exec(value.trim())
  if (!m) return null
  const d = new Date(day)
  d.setHours(Number(m[1]), Number(m[2]), 0, 0)
  return d.getTime()
}

/**
 * The desired end time for `day` from the settings: one `HH:MM` per weekday
 * (index 0 = Sunday, as `Date#getDay`). `25:00` is 1:00 the next morning. An
 * empty entry means "not set".
 */
export function desiredEndFor(day: Date, perWeekday: ReadonlyArray<string | undefined> | undefined): Date | null {
  const raw = perWeekday?.[day.getDay()]
  if (!raw) return null
  const m = DESIRED_END.exec(raw.trim())
  if (!m) return null
  const d = new Date(day)
  d.setHours(Number(m[1]), Number(m[2]), 0, 0)
  return d
}
