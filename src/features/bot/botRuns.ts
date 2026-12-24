import { formatDate } from '@/utils/date'
import type { BotRun } from './botTypes'

/** The runs that count against the limit of the day. */
export function runsOfDay(runs: readonly BotRun[], now: Date): number {
  return runs.filter((run) => run.status !== 'skipped' && formatDate(new Date(run.startedAt)) === formatDate(now)).length
}
