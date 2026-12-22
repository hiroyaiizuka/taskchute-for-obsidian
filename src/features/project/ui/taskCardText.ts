import { getCurrentLocale, t } from '@/i18n'
import { formatDate, formatTime } from '@/utils/date'
import { formatDue } from '@/features/goal/GoalTreeModel'
import type { LoggedRun } from '@/features/log/services/ExecutionLogService'
import { lastRun, type TaskCard, type TaskColumn } from '../board/taskBoardModel'

export function columnLabel(column: TaskColumn): string {
  switch (column) {
    case 'todo':
      return t('projectScreen.column.todo', 'To do')
    case 'today':
      return t('projectScreen.column.today', 'Today')
    case 'running':
      return t('projectScreen.column.running', 'In progress')
    case 'done':
      return t('projectScreen.column.done', 'Done')
  }
}

/** "10:28", from "10:28:00". */
const clock = (time: string): string => time.slice(0, 5)

/** How long a timer has run: "25:01", or "1:05:09" from an hour on. */
export function elapsed(since: string, now: Date): string {
  const seconds = Math.max(0, Math.floor((now.getTime() - Date.parse(since)) / 1000))
  const two = (value: number) => String(value).padStart(2, '0')
  const [hours, minutes] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60]
  return hours > 0 ? `${hours}:${two(minutes)}:${two(seconds % 60)}` : `${two(minutes)}:${two(seconds % 60)}`
}

/** Today and yesterday by name, another day as "12/18". */
export function dayName(day: string, now: Date): string {
  if (day === formatDate(now)) return t('projectScreen.today', 'Today')
  if (day === formatDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) {
    return t('projectScreen.yesterday', 'Yesterday')
  }
  return formatDue(day, now)
}

/** "12/18 (Fri)". */
export function dayWithWeekday(day: string, now: Date): string {
  const [year, month, date] = day.split('-').map(Number)
  const weekday = new Date(year, month - 1, date).toLocaleDateString(getCurrentLocale(), { weekday: 'short' })
  return t('projectScreen.dayWithWeekday', '{day} ({weekday})', { day: formatDue(day, now), weekday })
}

/** "18 min", or "1 h 5 min". */
export function spent(run: Pick<LoggedRun, 'start' | 'stop'>): string {
  const minutes = (time: string) => {
    const [hour, minute] = time.split(':').map(Number)
    return hour * 60 + minute
  }
  const total = (minutes(run.stop) - minutes(run.start) + 24 * 60) % (24 * 60)
  const rest = t('projectScreen.minutes', '{count} min', { count: total % 60 })
  return total < 60 ? rest : `${t('projectScreen.hours', '{count} h', { count: Math.floor(total / 60) })} ${rest}`
}

/** The time a card shows: how long it has run, when it was started, or the day it is set for. */
export function cardTime(card: TaskCard, now: Date): string {
  if (card.column === 'running') return card.runningSince ? elapsed(card.runningSince, now) : ''
  if (card.column === 'done') {
    const run = lastRun(card)
    if (!run?.start) return ''
    const started = t('projectScreen.startedAt', 'Started {time}', { time: clock(run.start) })
    return run.date === formatDate(now) ? started : `${dayName(run.date, now)} ${started}`
  }
  return card.column === 'todo' && card.targetDate && !card.isRoutine ? formatDue(card.targetDate, now) : ''
}

/** What "Record" in a card's dialog says of its run; nothing for a task not done yet. */
export function runRecord(card: TaskCard, now: Date): Array<{ label: string; text: string; since?: string }> {
  const started = t('projectScreen.dialog.started', 'Started')
  if (card.column === 'running' && card.runningSince) {
    const start = new Date(card.runningSince)
    return [
      { label: started, text: `${dayName(formatDate(start), now)} ${formatTime(start)}` },
      { label: t('projectScreen.dialog.elapsed', 'Elapsed'), text: elapsed(card.runningSince, now), since: card.runningSince },
    ]
  }
  const run = card.column === 'done' ? lastRun(card) : null
  if (!run?.start) return []
  const day = dayName(run.date, now)
  const record = [{ label: started, text: `${day} ${clock(run.start)}` }]
  if (!run.stop) return record
  // Past midnight, it ended the day after.
  const [year, month, date] = run.date.split('-').map(Number)
  const end = run.stop < run.start ? dayName(formatDate(new Date(year, month - 1, date + 1)), now) : day
  return [
    ...record,
    { label: t('projectScreen.dialog.ended', 'Ended'), text: `${end} ${clock(run.stop)}` },
    { label: t('projectScreen.dialog.spent', 'Time spent'), text: spent(run) },
  ]
}

/** Moves the clocks inside `root` on: whatever carries when its timer started. */
export function tickElapsed(root: HTMLElement): void {
  const now = new Date()
  root.querySelectorAll<HTMLElement>('[data-since]').forEach((el) => el.setText(elapsed(el.dataset.since ?? '', now)))
}
