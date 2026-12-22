import { TFile, type App } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import { formatDate } from '@/utils/date'
import { readProjectTasks } from '@/features/goal/GoalTreeData'
import type { TreeTaskInput } from '@/features/goal/GoalTreeModel'
import { TASK_STATUS_KEY } from '@/features/goal/taskDate'
import { RunningTasksService } from '@/features/core/services/RunningTasksService'
import type { ExecutionLogService, LoggedRun } from '@/features/log/services/ExecutionLogService'
import { REOPENED_AT_KEY, columnOf, type TaskCard, type TaskCardFacts } from './taskBoardModel'

/** The project's tasks as cards, each in its column. Subtasks stay on their parent's card. */
export async function readTaskCards(
  plugin: TaskChutePluginLike,
  logs: Pick<ExecutionLogService, 'loggedRuns'>,
  projectPath: string,
  now: Date,
): Promise<TaskCard[]> {
  const today = formatDate(now)
  const runs = await logs.loggedRuns()
  const timers = new Map<string, string>()
  for (const record of await new RunningTasksService(plugin).loadAll()) {
    const known = timers.get(record.taskPath)
    if (!known || record.startTime < known) timers.set(record.taskPath, record.startTime)
  }
  // Read last: the notes as they are when the cards are made.
  return readProjectTasks(plugin.app, plugin.pathManager, projectPath, now).map((task) => {
    const facts = readTaskCardFacts(plugin.app, task, timers.get(task.path) ?? null, runs)
    return { ...facts, task, column: columnOf(facts, today) }
  })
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
