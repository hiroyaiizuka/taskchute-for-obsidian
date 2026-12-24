import { MAX_ESTIMATE_MINUTES } from './estimateMinutes'

/** How many of the latest runs count: what a task took a year ago says little about today. */
const LATEST = 10

/** What a task took on average, in whole minutes; null when no run of it was measured. */
export function averageMinutes(runs: readonly { date: string; start: string; stop: string; completed: boolean }[]): number | null {
  const measured = runs
    .filter(({ completed }) => completed)
    .sort((left, right) => `${right.date} ${right.start}`.localeCompare(`${left.date} ${left.start}`))
    .flatMap(({ start, stop }) => {
      const from = secondsOf(start)
      const to = secondsOf(stop)
      if (from === null || to === null) return []
      // Stopped after midnight.
      return [to < from ? to + 24 * 3600 - from : to - from]
    })
    .slice(0, LATEST)
  if (measured.length === 0) return null
  const average = measured.reduce((sum, seconds) => sum + seconds, 0) / measured.length / 60
  return Math.min(MAX_ESTIMATE_MINUTES, Math.max(1, Math.round(average)))
}

function secondsOf(time: string): number | null {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/u.exec(time.trim())
  return match && Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] ?? 0)
}
