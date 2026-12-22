import { t } from '@/i18n'
import { formatDate, formatTime } from '@/utils/date'
import { formatDue } from '@/features/goal/GoalTreeModel'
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

/** The time a card shows: since when it runs, when it was done, or the day it is set for. */
export function cardTime(card: TaskCard, now: Date): string {
  if (card.column === 'running') {
    return card.runningSince
      ? t('projectScreen.since', 'Since {time}', { time: formatTime(new Date(card.runningSince)) })
      : ''
  }
  if (card.column === 'done') {
    const run = lastRun(card)
    if (!run) return ''
    const times = [run.start, run.stop].filter(Boolean).map((time) => time.slice(0, 5)).join(' - ')
    return run.date === formatDate(now) ? times : `${formatDue(run.date, now)} ${times}`
  }
  return card.column === 'todo' && card.targetDate && !card.isRoutine ? formatDue(card.targetDate, now) : ''
}
