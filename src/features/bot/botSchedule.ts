import { formatTime, parseTime } from '@/utils/date'
import { BOT_JOBS, type BotJob } from './botTypes'

export interface JobSchedule {
  on: boolean
  /** 0 = Sunday. In order, each once. */
  days: readonly number[]
  /** "HH:mm". In order, each once. */
  times: readonly string[]
}

export type BotSchedule = Record<BotJob, JobSchedule>

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6]
const MAX_TIMES = 12

export const DEFAULT_BOT_SCHEDULE: BotSchedule = {
  patrol: { on: true, days: [1, 2, 3, 4, 5], times: ['08:00', '12:00', '16:00', '20:00'] },
  meeting: { on: true, days: [1], times: ['09:00'] },
  memory: { on: false, days: EVERY_DAY, times: ['23:00'] },
}

/** One job's schedule from data an AI or a file gave; null when it is not one. */
export function readJobSchedule(value: unknown): JobSchedule | null {
  if (typeof value !== 'object' || value === null) return null
  const { on, days, times } = value as Record<string, unknown>
  if (typeof on !== 'boolean' || !Array.isArray(days) || !Array.isArray(times)) return null
  if (days.length === 0 || !days.every((day) => EVERY_DAY.includes(day as number))) return null
  const read = times.map((time) => (typeof time === 'string' ? parseTime(time) : null))
  if (read.length === 0 || read.length > MAX_TIMES || read.includes(null)) return null
  const written = read.flatMap((time) => (time ? formatTime(new Date(2000, 0, 1, time.hours, time.minutes)) : []))
  return {
    on,
    days: [...new Set(days as number[])].sort((a, b) => a - b),
    times: [...new Set(written)].sort(),
  }
}

/** `current` with the jobs `value` has; null when one of them cannot be read or there is none. */
export function readScheduleChange(value: unknown, current: BotSchedule): BotSchedule | null {
  if (typeof value !== 'object' || value === null) return null
  const given = BOT_JOBS.filter((job) => (value as Record<string, unknown>)[job] !== undefined)
  if (given.length === 0) return null
  const next = { ...current }
  for (const job of given) {
    const read = readJobSchedule((value as Record<string, unknown>)[job])
    if (!read) return null
    next[job] = read
  }
  return next
}

/** The first time after `from`, whether or not the job is on. */
export function nextTime(schedule: JobSchedule, from: Date): Date | null {
  return nearest(schedule, from, 1)
}

/** The last time up to and including `until`. */
export function lastTime(schedule: JobSchedule, until: Date): Date | null {
  return nearest(schedule, until, -1)
}

function nearest({ days, times }: JobSchedule, from: Date, step: 1 | -1): Date | null {
  // A week later the same day comes again.
  for (let offset = 0; offset <= 7; offset += 1) {
    const day = new Date(from.getFullYear(), from.getMonth(), from.getDate() + offset * step)
    if (!days.includes(day.getDay())) continue
    const at = times.flatMap((time) => {
      const read = parseTime(time)
      return read ? [new Date(day.getFullYear(), day.getMonth(), day.getDate(), read.hours, read.minutes)] : []
    })
    const found =
      step === 1 ? at.find((time) => time > from) : [...at].reverse().find((time) => time <= from)
    if (found) return found
  }
  return null
}

export function isSameSchedule(a: JobSchedule, b: JobSchedule): boolean {
  return a.on === b.on && a.days.join() === b.days.join() && a.times.join() === b.times.join()
}
