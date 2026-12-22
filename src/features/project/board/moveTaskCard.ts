import { TFile, type App } from 'obsidian'
import { formatDate } from '@/utils/date'
import { TASK_STATUS_KEY, applyTaskDate } from '@/features/goal/taskDate'
import type { TaskTimerChange, TaskTimerChangeOutcome, UndoneRun } from '@/features/core/services/RequestedTaskChange'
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
 * Returns what takes the move back, or null when it cannot be.
 */
export async function moveTaskCard(
  host: MoveTaskCardHost,
  card: TaskCard,
  to: TaskColumn,
  now: Date,
  times?: { start: string; stop: string },
): Promise<(() => Promise<void>) | null> {
  if (card.column === to || !canMoveTo(card, to)) return null
  const file = host.app.vault.getAbstractFileByPath(card.task.path)
  if (!(file instanceof TFile)) throw new Error(`No task note at ${card.task.path}`)
  const today = formatDate(now)
  const change = async (wanted: TaskTimerChange) => {
    const outcome = await host.changeTimer(file, wanted)
    if (outcome !== 'changed' && outcome !== 'unchanged') throw new Error(`Could not ${wanted.kind} the task: ${outcome}`)
    return outcome
  }
  let undone: UndoneRun[] | null = null

  if (to === 'running') {
    await change({ kind: 'start' })
  } else if (to === 'done') {
    if (card.column === 'running') await change({ kind: 'stop' })
    else if (times) await change({ kind: 'complete', ...times, again: card.reopenedAt !== null })
    else throw new Error('A task that was not running needs its times')
  } else if (card.column === 'running' || card.column === 'done') {
    // Also when no run of today is known: the records of the last move may not be read in yet.
    const outcome = await change({ kind: 'reset', onUndone: (runs) => (undone = runs) })
    if (outcome === 'unchanged') undone = []
  }

  const redate = to === 'todo' || (to === 'today' && !card.isToday)
  const reopened = (to === 'todo' || to === 'today') && staysDone(card, to, today)
  type Note = Record<string, unknown>
  let [before, after]: Note[] = [{}, {}]
  const written = card.handStatus !== null || reopened || redate
  if (written) await host.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
    before = { ...frontmatter }
    // The column says it now; a state set by hand would hold the card where it was.
    if (card.handStatus !== null) delete frontmatter[TASK_STATUS_KEY]
    if (reopened) frontmatter[REOPENED_AT_KEY] = now.toISOString()
    if (redate) applyTaskDate(frontmatter, { kind: to === 'todo' ? 'none' : 'today' }, file.stat.ctime, today)
    after = { ...frontmatter }
  })
  const runs: UndoneRun[] | null = undone
  if (!runs) return null
  return async () => {
    const rewrite = async (from: Note, to: Note) => {
      if (written) await host.app.fileManager.processFrontMatter(file, (note: Note) => putBack(note, from, to))
    }
    // First: the run comes back to the list the note's day puts it on.
    await rewrite(after, before)
    if (runs.length === 0) return
    try {
      await change({ kind: 'restore', runs })
    } catch (error) {
      await rewrite(before, after)
      throw error
    }
  }
}

/** Takes the properties a move writes from what they were in `from` to `to`, but for those changed since. */
function putBack(note: Record<string, unknown>, from: Record<string, unknown>, to: Record<string, unknown>): void {
  for (const key of [TASK_STATUS_KEY, REOPENED_AT_KEY, 'target_date']) {
    if (from[key] === to[key] || note[key] !== from[key]) continue
    if (key in to) note[key] = to[key]
    else delete note[key]
  }
}

/** Whether runs the timer did not undo (an earlier day's, or another of today's) would still make the task done. */
function staysDone(card: TaskCard, to: TaskColumn, today: string): boolean {
  const last = lastRun(card)
  const undone = card.column !== 'running' && last?.date === today ? last : null
  return countingRuns(card).some((run) => run !== undone && (to === 'todo' || run.date === today))
}
