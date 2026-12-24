import { Notice, type App, type TFile } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import { pickedLaunch, type AiSessionLaunchChoice } from '@/features/ai-task/config/aiLaunchChoice'
import { readAiTaskConfig } from '@/features/ai-task/services/AiTaskFrontmatterReader'
import type { AiRunRecord } from '@/features/ai-task/types'
import { TaskCreationService } from '@/features/core/services/TaskCreationService'
import type { AiTaskStartOutcome } from '@/features/task-actions/TaskActionAiTaskStarter'
import { t } from '@/i18n'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import { getToday } from '@/utils/date'
import { waitForIndexed } from './GoalLinks'
import { watchSessionTaskEnds, type SessionTaskEndPlugin } from './sessionTaskEnd'

/** What a TaskChute view offers for starting a session as its task. */
export interface SessionTaskView {
  startPickedAiTask(file: TFile, path: string, taskId: string, choice: AiSessionLaunchChoice): Promise<AiTaskStartOutcome>
  reloadTasksAndRestore(options?: { runBoundaryCheck?: boolean; queueIfInProgress?: boolean }): Promise<void>
  settleInterruptedAiRunTimers(taskPath: string): Promise<void>
  getCurrentDateString(): string
}

const SESSION_VIEW_METHODS = ['startPickedAiTask', 'reloadTasksAndRestore', 'settleInterruptedAiRunTimers', 'getCurrentDateString'] as const

/** The TaskChute views (TaskChuteViewController): the open ones, and one of its own in the background. */
export interface SessionTaskViews {
  getViews(): readonly SessionTaskView[]
  createBackgroundView(
    requiredMethods: Array<(typeof SESSION_VIEW_METHODS)[number]>,
  ): Promise<{ view: SessionTaskView; close(): void } | null>
}

export type SessionTaskPlugin = Pick<TaskChutePluginLike, 'app' | 'pathManager'> & {
  taskChuteViews?: SessionTaskViews & SessionTaskEndPlugin['taskChuteViews']
  register?: (callback: () => void) => void
}

export interface SessionTaskManager {
  prepareSessionRun: unknown
  getRuns(): AiRunRecord[]
}

/** Whether sessions can be tasks here: a runtime that prepares them, and the TaskChute views. */
export function sessionTaskStarter(plugin: SessionTaskPlugin, manager: unknown): SessionTaskManager | null {
  const candidate = manager as Partial<SessionTaskManager> | null | undefined
  if (typeof candidate?.prepareSessionRun !== 'function' || typeof candidate.getRuns !== 'function') return null
  return plugin.taskChuteViews ? (candidate as SessionTaskManager) : null
}

export interface SessionTaskStart {
  /** The task's name: the session's own (the tab and list show it, LEV-600). */
  name: string
  choice: AiSessionLaunchChoice
  /** The goal or project the session is about. */
  link: { key: 'goal' | 'project'; note: TFile }
  /** The note's taskId, when the session was already told it (its proposal path names it). */
  taskId?: string
  /** False once the pick behind it no longer holds. */
  current: () => boolean
}

/**
 * Starts a goal or project session as an AI task today (LEV-607): a task
 * note of its own, then the start an AI task row has (timer, run log, task
 * and run ids), in a TaskChute view of its own so the person stays where
 * they are. The note holds the session's name as its prompt, not the first
 * message, whose paths are this device's. Resolves with the run id, or null
 * when it did not start; a note that never ran is removed.
 */
export async function startSessionTask(
  plugin: SessionTaskPlugin,
  manager: SessionTaskManager,
  start: SessionTaskStart,
): Promise<string | null> {
  const views = plugin.taskChuteViews
  if (!views) return null
  const { app } = plugin
  const { choice } = start
  const note = await new TaskCreationService(plugin).createTaskFile(start.name, getToday(), undefined, {
    // The run uses the picked model and effort; the note keeps no one-off pick, as a session's saved state.
    aiTask: { host: choice.host, args: pickedLaunch({ ...choice, modelId: '' }).args, prompt: start.name },
    link: start.link,
    ...(start.taskId ? { taskId: start.taskId } : {}),
  })
  const before = runIdsOf(manager)
  let runId: string | null = null
  try {
    const taskId = await indexedTaskId(app, note)
    if (!taskId) notifyNotStarted()
    else if (start.current()) await startInView(views, note, taskId, choice)
    runId = newestRun(manager, note.path, before)
    if (runId) watchSessionTaskEnds(plugin)
  } finally {
    if (!runId) {
      await app.fileManager.trashFile(note).catch((error: unknown) => {
        console.warn('[Goals] Could not remove the task of a session that did not start', error)
      })
    }
  }
  return runId
}

/** The note's taskId once Obsidian has read it as an AI task. */
export async function indexedTaskId(app: App, note: TFile): Promise<string | null> {
  const read = () => {
    const frontmatter = app.metadataCache.getFileCache(note)?.frontmatter
    return readAiTaskConfig(frontmatter) ? extractTaskIdFromFrontmatter(frontmatter) ?? null : null
  }
  if (read() === null) await waitForIndexed(app, note.path, 3000, () => read() !== null)
  return read()
}

/** What the start in a view answered; 'no-view' when no view could be made, which this says. */
export async function startInView(
  views: SessionTaskViews,
  note: TFile,
  taskId: string,
  choice: AiSessionLaunchChoice,
): Promise<AiTaskStartOutcome | 'no-view'> {
  const session = await views.createBackgroundView([...SESSION_VIEW_METHODS])
  if (!session) {
    notifyNotStarted()
    return 'no-view'
  }
  let outcome: AiTaskStartOutcome
  try {
    // Its first load may still be on its way; starting before it lands would race the timer restore.
    await session.view.reloadTasksAndRestore({ runBoundaryCheck: false, queueIfInProgress: true })
    // A conversation opened again: what its run cut off by Obsidian closing left on any day goes first.
    await session.view.settleInterruptedAiRunTimers(note.path)
    outcome = await session.view.startPickedAiTask(note, note.path, taskId, choice)
  } finally {
    session.close()
  }
  // The views on today read the new timer back in. What started stays started if one cannot.
  const today = getToday()
  for (const view of views.getViews()) {
    try {
      if (view.getCurrentDateString() !== today) continue
      await view.reloadTasksAndRestore({ runBoundaryCheck: false, queueIfInProgress: true })
    } catch (error) {
      console.warn('[Goals] A TaskChute view could not read in the task a session started', error)
    }
  }
  return outcome
}

/**
 * Says the session's task did not start, where nothing else did. Not after
 * 'not-started': a start that refuses mostly says why itself, though one whose
 * pick no longer holds (the note or the settings changed since) ends quietly.
 */
export function notifyNotStarted(): void {
  new Notice(t('goals.brainstorm.failed', 'Could not start working on the goal with AI.'))
}

/** The ids of the runs there are now, to tell the run a start makes from them. */
export function runIdsOf(manager: SessionTaskManager): ReadonlySet<string> {
  return new Set(manager.getRuns().map((run) => run.id))
}

/** The note's newest run of those not in `before`. A clock tells nothing: two runs may start in one millisecond. */
export function newestRun(manager: SessionTaskManager, taskPath: string, before: ReadonlySet<string>): string | null {
  const runs = manager.getRuns().filter((run) => run.taskPath === taskPath && !before.has(run.id))
  return runs.sort((a, b) => b.startedAt - a.startedAt)[0]?.id ?? null
}
