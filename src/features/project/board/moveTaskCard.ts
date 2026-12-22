import { TFile, type App } from 'obsidian'
import { formatDate } from '@/utils/date'
import { TASK_STATUS_KEY, applyTaskDate } from '@/features/goal/taskDate'
import type { TaskTimerChange, TaskTimerChangeOutcome } from '@/features/core/services/RequestedTaskChange'
import { REOPENED_AT_KEY, countingRuns, lastRun, type TaskCard, type TaskColumn } from './taskBoardModel'

export interface MoveTaskCardHost {
  app: Pick<App, 'vault' | 'fileManager'>
  changeTimer: (file: TFile, change: TaskTimerChange) => Promise<TaskTimerChangeOutcome>
}

/** A routine comes back by its rule, so it has no "not started" to go to. */
export function canMoveTo(card: Pick<TaskCard, 'isRoutine'>, to: TaskColumn): boolean {
  return !(card.isRoutine && to === 'todo')
}

/** Whether the move has to be told when the task was done. */
export function needsTimes(card: Pick<TaskCard, 'column'>, to: TaskColumn): boolean {
  return to === 'done' && card.column !== 'running' && card.column !== 'done'
}

/**
 * Makes the task what the column it was dropped on says, the way today's list
 * would: "running" starts its timer, "done" ends it (or records `times`), and
 * the two before undo a run of today. Throws when it could not be done.
 */
export async function moveTaskCard(
  host: MoveTaskCardHost,
  card: TaskCard,
  to: TaskColumn,
  now: Date,
  times?: { start: string; stop: string },
): Promise<void> {
  if (card.column === to || !canMoveTo(card, to)) return
  const file = host.app.vault.getAbstractFileByPath(card.task.path)
  if (!(file instanceof TFile)) throw new Error(`No task note at ${card.task.path}`)
  const today = formatDate(now)
  const change = async (wanted: TaskTimerChange) => {
    const outcome = await host.changeTimer(file, wanted)
    if (outcome !== 'changed' && outcome !== 'unchanged') throw new Error(`Could not ${wanted.kind} the task: ${outcome}`)
  }

  if (to === 'running') {
    await change({ kind: 'start' })
  } else if (to === 'done') {
    if (card.column === 'running') await change({ kind: 'stop' })
    else if (times) await change({ kind: 'complete', ...times })
    else throw new Error('A task that was not running needs its times')
  } else if (card.column === 'running' || lastRun(card)?.date === today) {
    await change({ kind: 'reset' })
  }

  const redate = to === 'todo' || (to === 'today' && !card.isToday)
  const reopened = (to === 'todo' || to === 'today') && staysDone(card, to, today)
  // Times given for earlier today would fall before it.
  const finished = to === 'done' && card.reopenedAt !== null
  if (card.handStatus === null && !reopened && !finished && !redate) return
  await host.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
    // The column says it now; a state set by hand would hold the card where it was.
    if (card.handStatus !== null) delete frontmatter[TASK_STATUS_KEY]
    if (finished) delete frontmatter[REOPENED_AT_KEY]
    if (reopened) frontmatter[REOPENED_AT_KEY] = now.toISOString()
    if (redate) applyTaskDate(frontmatter, { kind: to === 'todo' ? 'none' : 'today' }, file.stat.ctime, today)
  })
}

/** Whether runs the timer did not undo (an earlier day's, or another of today's) would still make the task done. */
function staysDone(card: TaskCard, to: TaskColumn, today: string): boolean {
  const last = lastRun(card)
  const undone = card.column !== 'running' && last?.date === today ? last : null
  return countingRuns(card).some((run) => run !== undone && (to === 'todo' || run.date === today))
}
