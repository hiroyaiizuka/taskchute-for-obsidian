import { TFile, normalizePath, type App } from 'obsidian'
import type { PathManagerLike } from '@/types'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { isProjectInstructionsFrontmatter } from '@/features/project/instructions/ProjectInstructionsConfig'
import { RoutineService } from '@/features/routine/services/RoutineService'
import { GoalRepository } from './GoalRepository'
import { readLinkedGoal, resolveTaskGoal } from './EffectiveGoal'
import type { TreeGoalInput, TreeProjectInput, TreeTaskInput } from './GoalTreeModel'

type DataApp = Pick<App, 'vault' | 'metadataCache' | 'fileManager'>

export interface GoalTreeInputs {
  goals: TreeGoalInput[]
  projects: TreeProjectInput[]
  tasks: TreeTaskInput[]
  secondsByTask: Map<string, number>
}

/**
 * Reads what the goal tree needs (LEV-426). Notes are read from the metadata
 * cache only — never their bodies — and only within the goal, project and
 * task folders, so a vault with many goals still opens at once. Time comes
 * from this month's execution log, one file.
 */
export async function readGoalTreeInputs(
  app: DataApp,
  pathManager: Pick<PathManagerLike, 'getTaskFolderPath' | 'getProjectFolderPath' | 'getLogDataPath'>,
  goalFolder: string,
  today: Date,
): Promise<GoalTreeInputs> {
  const goals = new GoalRepository(app, goalFolder).list().map((goal) => ({
    path: goal.file.path,
    name: goal.name,
    parentPath: goal.parent?.path ?? null,
    status: goal.status,
    due: goal.due,
    order: goal.order,
  }))

  const projectFolder = pathManager.getProjectFolderPath()
  const projects: TreeProjectInput[] = []
  if (projectFolder) {
    for (const file of listFilesInFolder(app, projectFolder, { markdownOnly: true })) {
      const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter
      if (isProjectInstructionsFrontmatter(frontmatter)) continue
      const goal = readLinkedGoal(app, file.path, frontmatter, goalFolder)
      if (!goal) continue
      projects.push({
        path: file.path,
        name: file.basename,
        status: typeof frontmatter?.['status'] === 'string' ? frontmatter['status'] : 'todo',
        goalPath: goal.path,
      })
    }
  }

  const todayKey = dateKey(today)
  const tasks: TreeTaskInput[] = []
  for (const file of listFilesInFolder(app, pathManager.getTaskFolderPath(), { markdownOnly: true })) {
    const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter
    const resolved = resolveTaskGoal(app, file.path, frontmatter, goalFolder)
    if (!resolved) continue
    tasks.push({
      path: file.path,
      name: typeof frontmatter?.['title'] === 'string' && frontmatter['title'].trim() ? frontmatter['title'].trim() : file.basename,
      goalPath: resolved.goal.path,
      goalSource: resolved.source,
      isToday: isScheduledFor(frontmatter, todayKey),
    })
  }

  return { goals, projects, tasks, secondsByTask: await readMonthSeconds(app, pathManager, today) }
}

async function readMonthSeconds(
  app: DataApp,
  pathManager: Pick<PathManagerLike, 'getLogDataPath'>,
  today: Date,
): Promise<Map<string, number>> {
  const seconds = new Map<string, number>()
  const month = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`
  const file = app.vault.getAbstractFileByPath(normalizePath(`${pathManager.getLogDataPath()}/${month}-tasks.json`))
  if (!(file instanceof TFile)) return seconds
  try {
    const parsed = JSON.parse(await app.vault.cachedRead(file)) as {
      taskExecutions?: Record<string, unknown>
    }
    for (const entries of Object.values(parsed.taskExecutions ?? {})) {
      if (!Array.isArray(entries)) continue
      for (const entry of entries as Array<Record<string, unknown>>) {
        const path = typeof entry['taskPath'] === 'string' ? entry['taskPath'] : null
        const value =
          typeof entry['durationSec'] === 'number'
            ? entry['durationSec']
            : typeof entry['duration'] === 'number'
              ? entry['duration']
              : 0
        if (path && Number.isFinite(value) && value > 0) seconds.set(path, (seconds.get(path) ?? 0) + value)
      }
    }
  } catch (error) {
    console.warn('[GoalTree] Could not read the execution log', error)
  }
  return seconds
}

/** Whether the task is on the list for `key`: its date, or a routine due that day. */
function isScheduledFor(frontmatter: Record<string, unknown> | undefined, key: string): boolean {
  if (!frontmatter) return false
  if (frontmatter['isRoutine'] === true) {
    try {
      const targetDate =
        typeof frontmatter['target_date'] === 'string' && frontmatter['target_date'] !== frontmatter['routine_start']
          ? frontmatter['target_date']
          : undefined
      return RoutineService.isDue(key, RoutineService.parseFrontmatter(frontmatter), targetDate)
    } catch {
      return false
    }
  }
  return frontmatter['target_date'] === key
}

function dateKey(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}
