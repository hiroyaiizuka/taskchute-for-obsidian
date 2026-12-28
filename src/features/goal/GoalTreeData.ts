import type { App, TFile } from 'obsidian'
import type { PathManagerLike } from '@/types'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { formatDate } from '@/utils/date'
import { isProjectInstructionsFrontmatter } from '@/features/project/instructions/ProjectInstructionsConfig'
import { resolveTaskProjectFile } from '@/features/project/instructions/ProjectInstructionsProvider'
import { RoutineService } from '@/features/routine/services/RoutineService'
import { readAiTaskConfig } from '@/features/ai-task/services/AiTaskFrontmatterReader'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import { peekTaskFolder } from '@/services/folderNames'
import { readWikilinkPath } from '@/utils/wikilink'
import { projectName } from '@/features/project/projectName'
import { GOAL_TREE_ORDER_KEY, PARENT_TASK_KEY, readOrder } from './GoalConfig'
import { GoalRepository } from './GoalRepository'
import { readLinkedGoal, resolveTaskGoal } from './EffectiveGoal'
import { nestTasks, type TreeGoalInput, type TreeProjectInput, type TreeTaskInput, type TreeTaskNode } from './GoalTreeModel'

type DataApp = Pick<App, 'vault' | 'metadataCache' | 'fileManager'>

export interface GoalTreeInputs {
  goals: TreeGoalInput[]
  projects: TreeProjectInput[]
  tasks: TreeTaskInput[]
}

/**
 * Reads what the goal tree needs (LEV-426). Notes are read from the metadata
 * cache only — never their bodies — and only within the goal, project and
 * task folders, so a vault with many goals still opens at once.
 */
export function readGoalTreeInputs(
  app: DataApp,
  pathManager: Pick<PathManagerLike, 'getTaskFolderPath' | 'getProjectFolderPath' | 'peekGroupFolderPath'>,
  goalFolder: string,
  today: Date,
  /** The project title prefix ("Project - "), left off the names shown. */
  projectTitlePrefix = '',
): GoalTreeInputs {
  const goals = new GoalRepository(app, goalFolder).list().map((goal) => ({
    path: goal.file.path,
    name: goal.name,
    parentPath: goal.parent?.path ?? null,
    status: goal.status,
    due: goal.due,
    order: goal.order,
  }))

  const projects: TreeProjectInput[] = []
  for (const { file, frontmatter, goal } of listProjectNotes(app, pathManager, goalFolder)) {
    if (!goal) continue
    projects.push({
      path: file.path,
      name: projectName(file.basename, frontmatter, projectTitlePrefix),
      status: typeof frontmatter?.['status'] === 'string' ? frontmatter['status'] : 'todo',
      goalPath: goal.path,
      order: readOrder(frontmatter?.[GOAL_TREE_ORDER_KEY]),
    })
  }

  const todayKey = formatDate(today)
  const tasks: TreeTaskInput[] = []
  const taskFolder = peekTaskFolder(pathManager)
  for (const file of taskFolder ? listFilesInFolder(app, taskFolder, { markdownOnly: true }) : []) {
    const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter
    const resolved = resolveTaskGoal(app, file.path, frontmatter, goalFolder)
    if (resolved) tasks.push(readTreeTask(app, file, todayKey, resolved))
  }

  return { goals, projects, tasks }
}

/** One task as the goal tree reads it; `resolved` is its effective goal, when it has one. */
function readTreeTask(
  app: Pick<App, 'metadataCache'>,
  file: TFile,
  todayKey: string,
  resolved: ReturnType<typeof resolveTaskGoal>,
): TreeTaskInput {
  const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter
  return {
    path: file.path,
    name: typeof frontmatter?.['title'] === 'string' && frontmatter['title'].trim() ? frontmatter['title'].trim() : file.basename,
    goalPath: resolved?.goal.path ?? null,
    goalSource: resolved?.source ?? null,
    projectPath: resolved?.project?.path ?? null,
    taskId: frontmatter ? extractTaskIdFromFrontmatter(frontmatter) ?? null : null,
    isAi: frontmatter ? readAiTaskConfig(frontmatter) !== null : false,
    isRoutine: frontmatter?.['isRoutine'] === true,
    isToday: isScheduledFor(frontmatter, todayKey, file.stat?.ctime ?? file.stat?.mtime),
    order: readOrder(frontmatter?.[GOAL_TREE_ORDER_KEY]),
    parentTaskPath: readParentTaskPath(app, file.path, frontmatter),
  }
}

/**
 * A project's tasks with their subtasks, in the goal tree's order, whatever
 * goal each has (the project's "Edit" dialog lists them).
 */
export function readProjectTasks(
  app: Pick<App, 'vault' | 'metadataCache'>,
  pathManager: Pick<PathManagerLike, 'getTaskFolderPath' | 'peekGroupFolderPath'>,
  projectPath: string,
  today: Date,
): TreeTaskNode[] {
  const todayKey = formatDate(today)
  return nestTasks(listProjectTaskFiles(app, pathManager, projectPath).map((file) => readTreeTask(app, file, todayKey, null)))
}

/** The note a task's `parent_task` links to, or null. */
export function readParentTaskPath(
  app: Pick<App, 'metadataCache'>,
  sourcePath: string,
  frontmatter: Record<string, unknown> | null | undefined,
): string | null {
  const linkpath = readWikilinkPath(frontmatter?.[PARENT_TASK_KEY])
  if (!linkpath) return null
  const dest = app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath)
  return dest && dest.path !== sourcePath ? dest.path : null
}

/** Every project note (not its AI instructions note), with the goal it links to. */
export function listProjectNotes(
  app: Pick<App, 'vault' | 'metadataCache'>,
  pathManager: Pick<PathManagerLike, 'getProjectFolderPath'>,
  goalFolder: string,
): { file: TFile; frontmatter: Record<string, unknown> | undefined; goal: TFile | null }[] {
  const projectFolder = pathManager.getProjectFolderPath()
  if (!projectFolder) return []
  const notes = []
  for (const file of listFilesInFolder(app, projectFolder, { markdownOnly: true })) {
    const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter
    if (isProjectInstructionsFrontmatter(frontmatter)) continue
    notes.push({ file, frontmatter, goal: readLinkedGoal(app, file.path, frontmatter, goalFolder) })
  }
  return notes
}

/**
 * Whether the task is on the list for `key`: its date, or a routine due that
 * day. A one-off task without a date is on the day its note was made, as in
 * the task list (TaskLoaderService).
 */
export function isScheduledFor(
  frontmatter: Record<string, unknown> | undefined,
  key: string,
  createdMillis?: number,
): boolean {
  const createdOn = () =>
    typeof createdMillis === 'number' && Number.isFinite(createdMillis) && formatDate(new Date(createdMillis)) === key
  if (!frontmatter) return createdOn()
  if (frontmatter['isRoutine'] === true && frontmatter['routine_enabled'] === false) {
    return isDisabledRoutineShownOn(frontmatter, key)
  }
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
  const targetDate = frontmatter['target_date']
  if (typeof targetDate === 'string' && targetDate) return targetDate === key
  return createdOn()
}

/**
 * A routine that is turned off stays on the list for its `target_date`, and
 * old notes without one on the days the rule would be due, as in the task
 * list (TaskLoaderService.shouldShowDisabledRoutineTask).
 */
function isDisabledRoutineShownOn(frontmatter: Record<string, unknown>, key: string): boolean {
  const targetDate = frontmatter['target_date']
  if (typeof targetDate === 'string' && targetDate) return targetDate === key
  if (frontmatter['routine_disabled_without_target_date'] === true) return false
  const end = frontmatter['routine_end']
  if (typeof end === 'string' && end && end < key) return false
  const start = frontmatter['routine_start']
  if (typeof start === 'string' && start && start > key) return false
  try {
    const rule = RoutineService.parseFrontmatter({ ...frontmatter, isRoutine: true, routine_enabled: true })
    return rule ? RoutineService.isDue(key, rule) : false
  } catch {
    return false
  }
}

/**
 * Every task note linked to `projectPath` (`project` / `project_path`),
 * whatever goal it has. The goal tree lists a project's tasks under that
 * project only when they share its goal, so deleting a project reads them here.
 */
export function listProjectTaskFiles(
  app: Pick<App, 'vault' | 'metadataCache'>,
  pathManager: Pick<PathManagerLike, 'getTaskFolderPath' | 'peekGroupFolderPath'>,
  projectPath: string,
): TFile[] {
  const taskFolder = peekTaskFolder(pathManager)
  if (!taskFolder) return []
  const files: TFile[] = []
  for (const file of listFilesInFolder(app, taskFolder, { markdownOnly: true })) {
    const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter
    if (resolveTaskProjectFile(app, file.path, frontmatter)?.path === projectPath) files.push(file)
  }
  return files
}
