import { formatDate } from '@/utils/date'

/** When a task is done: today, no day of its own, or a day picked. */
export type TaskDateChoice = { kind: 'today' } | { kind: 'none' } | { kind: 'date'; date: string }

/** A task's state set by hand in the goal tree ("Edit"), in place of what its records say. */
export const TASK_STATUS_KEY = 'status'

/**
 * Writes a task's day: today, a day picked, or none. A task without a day
 * shows on the day it was made, so one made today goes to tomorrow instead,
 * or it would stay on today's list.
 */
export function applyTaskDate(
  frontmatter: Record<string, unknown>,
  date: TaskDateChoice,
  createdAt: number,
  today: string,
): void {
  if (date.kind === 'today') {
    frontmatter['target_date'] = today
    return
  }
  if (date.kind === 'date') {
    frontmatter['target_date'] = date.date
    return
  }
  delete frontmatter['target_date']
  if (formatDate(new Date(createdAt)) === today) {
    const [year, month, day] = today.split('-').map(Number)
    frontmatter['target_date'] = formatDate(new Date(year, month - 1, day + 1))
  }
}
