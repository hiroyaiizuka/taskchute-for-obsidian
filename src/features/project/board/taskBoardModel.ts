import type { LoggedRun } from '@/features/log/services/ExecutionLogService'
import type { TreeTaskNode } from '@/features/goal/GoalTreeModel'

/** The project screen's columns (LEV-424), in the order they are shown. */
export const TASK_COLUMNS = ['todo', 'today', 'running', 'done'] as const
export type TaskColumn = (typeof TASK_COLUMNS)[number]

/** When a finished task was put back by hand (ISO): runs before it no longer make it done. */
export const REOPENED_AT_KEY = 'reopened_at'

/** What a card's place is worked out from. */
export interface TaskCardFacts {
  isRoutine: boolean
  /** Whether it is on today's list. */
  isToday: boolean
  /** Its day (`target_date`), or null. */
  targetDate: string | null
  /** The state set by hand in the goal tree's "Edit", or null. */
  handStatus: 'todo' | 'in-progress' | 'done' | null
  /** `reopened_at`, or null. */
  reopenedAt: string | null
  /** The start of the timer running now (ISO), or null. */
  runningSince: string | null
  runs: readonly LoggedRun[]
}

/** The run a card stands for: the one going on, or the last one finished. */
export interface CardRun {
  instanceId: string
  /** The day it is recorded on, which its comments are kept on too. */
  date: string
  /** What was written about it afterwards. */
  comment: string
}

export interface TaskCard extends TaskCardFacts {
  task: TreeTaskNode
  column: TaskColumn
  run: CardRun | null
  /** Its comments, those written while it ran and the one after. */
  commentCount: number
}

/** What the "Done" column shows: tasks started today, in the last seven days, or every one. */
export const DONE_FILTERS = ['today', 'week', 'all'] as const
export type DoneFilter = (typeof DONE_FILTERS)[number]

/** A run's end on the clock of the day it started; the start when it has no end. */
function runEnd(run: LoggedRun): number {
  const start = new Date(`${run.date}T${run.start || '00:00:00'}`).getTime()
  if (!run.stop) return start
  const stop = new Date(`${run.date}T${run.stop}`)
  if (stop.getTime() < start) stop.setDate(stop.getDate() + 1)
  return stop.getTime()
}

/** The finished runs that still count: those since the task was last put back. */
export function countingRuns(facts: Pick<TaskCardFacts, 'runs' | 'reopenedAt'>): LoggedRun[] {
  const reopened = facts.reopenedAt ? Date.parse(facts.reopenedAt) : NaN
  return facts.runs.filter((run) => run.completed && !(runEnd(run) <= reopened))
}

/** The run that ended last among those that count, or null. */
export function lastRun(facts: Pick<TaskCardFacts, 'runs' | 'reopenedAt'>): LoggedRun | null {
  return countingRuns(facts).reduce<LoggedRun | null>(
    (last, run) => (last === null || runEnd(run) >= runEnd(last) ? run : last),
    null,
  )
}

/**
 * The column a task is in. A routine is done only on the day it was run; a
 * one-off task stays done until it is put back, given a later day, or marked by
 * hand as not done.
 */
export function columnOf(facts: TaskCardFacts, today: string): TaskColumn {
  if (facts.runningSince !== null) return 'running'
  const last = lastRun(facts)
  if (last?.date === today) return 'done'
  if (facts.handStatus === 'done') return 'done'
  if (facts.isToday) return 'today'
  if (facts.isRoutine || !last || facts.handStatus !== null) return 'todo'
  return facts.targetDate !== null && facts.targetDate > last.date ? 'todo' : 'done'
}

/** Whether the "Done" column shows the card. One marked done by hand has no run, so only "all" does. */
export function passesDoneFilter(facts: TaskCardFacts, filter: DoneFilter, today: string): boolean {
  if (filter === 'all') return true
  const date = lastRun(facts)?.date
  if (!date) return false
  if (filter === 'today') return date === today
  const [year, month, day] = today.split('-').map(Number)
  const from = new Date(year, month - 1, day - 6)
  const [y, m, d] = date.split('-').map(Number)
  return new Date(y, m - 1, d) >= from
}

/** A column's cards in order: running oldest first, done newest first, the others as they come. */
export function cardsIn(cards: readonly TaskCard[], column: TaskColumn): TaskCard[] {
  const inColumn = cards.filter((card) => card.column === column)
  if (column === 'running') {
    return inColumn.sort((a, b) => Date.parse(a.runningSince ?? '') - Date.parse(b.runningSince ?? '') || 0)
  }
  if (column === 'done') {
    const end = (card: TaskCard) => {
      const run = lastRun(card)
      return run ? runEnd(run) : 0
    }
    return inColumn.sort((a, b) => end(b) - end(a))
  }
  return inColumn
}
