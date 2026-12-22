import { TFile, type App } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import { formatDate } from '@/utils/date'
import { readProjectTasks } from '@/features/goal/GoalTreeData'
import type { TreeTaskInput } from '@/features/goal/GoalTreeModel'
import { TASK_STATUS_KEY } from '@/features/goal/taskDate'
import { RunningTasksService, type RunningTaskRecord } from '@/features/core/services/RunningTasksService'
import type { ExecutionLogService, LoggedRun } from '@/features/log/services/ExecutionLogService'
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
    const known = timers.get(record.taskPath)
    if (!known || record.startTime < known.startTime) timers.set(record.taskPath, record)
  }
  // Read last: the notes as they are when the cards are made.
  const cards = readProjectTasks(plugin.app, plugin.pathManager, projectPath, now).map((task) => {
    const facts = readTaskCardFacts(plugin.app, task, timers.get(task.path)?.startTime ?? null, runs)
    const column = columnOf(facts, today)
    return { ...facts, task, column, run: cardRun(facts, column, timers.get(task.path)), commentCount: 0 }
  })
  const comments = await readRunComments(plugin, cards.flatMap((card) => card.run ?? []))
  return cards.map((card) =>
    card.run
      ? { ...card, commentCount: (comments.get(card.run.instanceId)?.length ?? 0) + (card.run.comment ? 1 : 0) }
      : card,
  )
}

function cardRun(facts: TaskCardFacts, column: TaskColumn, timer: RunningTaskRecord | undefined): CardRun | null {
  if (column === 'running') {
    return timer?.instanceId ? { instanceId: timer.instanceId, date: timer.date, comment: '' } : null
  }
  const run = column === 'done' ? lastRun(facts) : null
  return run?.instanceId ? { instanceId: run.instanceId, date: run.date, comment: run.comment ?? '' } : null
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
    runs: runs.get(task.path) ?? [],
  }
}
