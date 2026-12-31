import { runBelongs, linkedRun } from '@/services/observedRename'
import { TFile, type App } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import { formatDate } from '@/utils/date'
import { readProjectTasks } from '@/features/goal/GoalTreeData'
import type { TreeTaskInput } from '@/features/goal/GoalTreeModel'
import { TASK_STATUS_KEY } from '@/features/goal/taskDate'
import { RunningTasksService, timerOwner, type RunningTaskRecord } from '@/features/core/services/RunningTasksService'
import type { ExecutionLogService, LoggedRun } from '@/features/log/services/ExecutionLogService'
import { readSyncedDays } from './readSyncedDays'
import { readRunComments } from './TaskRunComments'
import {
  REOPENED_AT_KEY,
  columnOf,
  lastRun,
  type CardRun,
  type TaskCard,
  type TaskCardFacts,
  type TaskColumn,
} from './taskBoardModel'

/** The project's tasks as cards, each in its column. Subtasks stay on their parent's card. */
export async function readTaskCards(
  plugin: TaskChutePluginLike,
  logs: Pick<ExecutionLogService, 'loggedRuns'>,
  projectPath: string,
  now: Date,
): Promise<TaskCard[]> {
  const today = formatDate(now)
  const runs = await logs.loggedRuns()
  const timers = new Map<string, RunningTaskRecord>()
  for (const record of await new RunningTasksService(plugin).loadAll()) {
    if (await timerOwner(plugin, record) !== 'own') continue
    const known = timers.get(record.taskPath)
    if (!known || record.startTime < known.startTime) timers.set(record.taskPath, record)
  }
  const extra = await extraRowsToday(plugin, now)
  // Read last: the notes as they are when the cards are made.
  const cards = readProjectTasks(plugin.app, plugin.pathManager, projectPath, now).map((task) => {
    // A routine done on a day its rule leaves out is on today's list as an extra row.
    const isToday = task.isToday || (task.isRoutine === true && extra.has(task.path))
    const facts = readTaskCardFacts(plugin.app, { ...task, isToday }, timers.get(task.path)?.startTime ?? null, runs)
    const column = columnOf(facts, today)
    return { ...facts, task, column, run: cardRun(facts, column, timers.get(task.path)), commentCount: 0 }
  })
  const comments = await readRunComments(plugin, cards.flatMap((card) => card.run ?? []))
  // A run is logged on the day it started. Taken to the next day's list while it ran, it has its comments there.
  const moved = cards.flatMap(({ run, column }) =>
    run && column === 'done' && run.date < today && !comments.get(run.instanceId)?.length ? { ...run, date: dayAfter(run.date) } : [],
  )
  const onNextDay = await readRunComments(plugin, moved)
  for (const card of cards) {
    const found = card.run && onNextDay.get(card.run.instanceId)
    if (!card.run || !found?.length) continue
    comments.set(card.run.instanceId, found)
    card.run = { ...card.run, date: dayAfter(card.run.date) }
  }
  return cards.map((card) =>
    card.run
      ? { ...card, commentCount: (comments.get(card.run.instanceId)?.length ?? 0) + (card.run.comment ? 1 : 0) }
      : card,
  )
}

function dayAfter(day: string): string {
  const [year, month, date] = day.split('-').map(Number)
  return formatDate(new Date(year, month - 1, date + 1))
}

function cardRun(facts: TaskCardFacts, column: TaskColumn, timer: RunningTaskRecord | undefined): CardRun | null {
  if (column === 'running') {
    return timer?.instanceId ? { instanceId: timer.instanceId, date: timer.date, comment: '' } : null
  }
  const run = column === 'done' ? lastRun(facts) : null
  return run?.instanceId ? { instanceId: run.instanceId, date: run.date, comment: run.comment ?? '' } : null
}

/** Notes with an extra row on today's list; none when the day cannot be read. */
async function extraRowsToday(plugin: TaskChutePluginLike, now: Date): Promise<Set<string>> {
  try {
    await readSyncedDays(plugin, [formatDate(now)])
    const day = await plugin.dayStateService.loadDay(now)
    return new Set(day.duplicatedInstances.flatMap((extra) => extra.originalPath ?? []))
  } catch (error) {
    console.warn("[ProjectScreen] Could not read today's extra rows", error)
    return new Set()
  }
}

/** What says where a task stands: its note's properties, its timer and its runs. */
export function readTaskCardFacts(
  app: Pick<App, 'vault' | 'metadataCache'>,
  task: Pick<TreeTaskInput, 'path' | 'isRoutine' | 'isToday'>,
  runningSince: string | null,
  runs: ReadonlyMap<string, readonly LoggedRun[]>,
): TaskCardFacts {
  const file = app.vault.getAbstractFileByPath(task.path)
  const frontmatter: Record<string, unknown> | undefined =
    file instanceof TFile ? app.metadataCache.getFileCache(file)?.frontmatter : undefined
  const text = (key: string): string | null => {
    const value = frontmatter?.[key]
    return typeof value === 'string' && value ? value : null
  }
  const status = text(TASK_STATUS_KEY)
  return {
    isRoutine: task.isRoutine === true,
    isToday: task.isToday,
    targetDate: text('target_date'),
    handStatus: status === 'todo' || status === 'in-progress' || status === 'done' ? status : null,
    reopenedAt: text(REOPENED_AT_KEY),
    runningSince,
    runs: runs.get(task.path)?.filter(run => runBelongs(app, task.path, run.taskId) ||
      (!run.taskId && linkedRun(app, task.path, run.date, run.instanceId))) ?? [],
  }
}
