import { TFile, type App } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import { inBackgroundView } from '@/app/taskchute/inBackgroundView'
import type { TaskChuteViewController } from '@/app/taskchute/TaskChuteViewController'
import type { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { RunningTasksService } from '@/features/core/services/RunningTasksService'
import { findTaskFileByTaskId } from '@/features/task-actions/createTaskActionRunner'
import { TaskActionTargetNotFoundError } from '@/features/task-actions/TaskActionAiTaskStarter'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import { getToday } from '@/utils/date'
import {
  evaluateAiTaskAvailability,
  isAiTaskFeatureAvailable,
  isAiTaskLicensed,
  type AiTaskAvailabilityHost,
} from '../availability'
import { readAiTaskConfig } from '../services/AiTaskFrontmatterReader'
import { isOwnedByTaskNote } from '../services/taskRunOwner'
import type { AiRequestHost, AiRequestTaskNote } from './AiRequestHandler'
import type { AiRequestReason } from './aiRequestProtocol'

type RequestView = Pick<
  TaskChuteView,
  | 'getCurrentDateString'
  | 'reloadTasksAndRestore'
  | 'startAiTaskForRequest'
  | 'stopTaskTimersForRequest'
  | 'hasRunningTimerOnScreen'
>

const BACKGROUND_VIEW_METHODS: Array<keyof TaskChuteView> = [
  'startAiTaskForRequest',
  'stopTaskTimersForRequest',
  'hasRunningTimerOnScreen',
]

/** The Obsidian side of an obsidian://taskchute request: the vault, the views, the AI manager. */
export function createAiRequestHost(
  plugin: TaskChutePluginLike,
  viewController: Pick<TaskChuteViewController, 'getViews' | 'createBackgroundView'>,
): AiRequestHost {
  const runningTasks = new RunningTasksService(plugin)
  return {
    unavailableReason: () => aiRequestUnavailableReason(plugin),
    getManager: () => plugin.aiTaskManager,
    findTask: (taskId) => {
      const file = findTaskFileByTaskId(plugin.app, plugin.pathManager.getTaskFolderPath(), taskId)
      return file ? describeTaskNote(plugin.app, file) : null
    },
    taskAtPath: (path) => {
      const file = plugin.app.vault.getAbstractFileByPath(path)
      return file instanceof TFile ? describeTaskNote(plugin.app, file) : null
    },
    isRunOfTask: (run, taskPath) =>
      isOwnedByTaskNote(plugin.app, plugin.pathManager.getTaskFolderPath(), run, taskPath),
    loadRunningTimers: () => runningTasks.loadAll(),
    startAiTask: async (taskId) => {
      // Always in a view of its own, as Ambient starts are: a start waits on
      // I/O, and a borrowed view could be moved to another date meanwhile.
      let outcome: Awaited<ReturnType<RequestView['startAiTaskForRequest']>> | 'no-view'
      try {
        outcome = await inView(undefined, viewController, (v) => v.startAiTaskForRequest(taskId))
      } catch (error) {
        if (error instanceof TaskActionTargetNotFoundError) return 'not-found'
        throw error
      }
      if (outcome === 'started') {
        // The views on today read the new timer back in; their date stays.
        const today = getToday()
        for (const view of viewController.getViews()) {
          if (view.getCurrentDateString() !== today) continue
          await view.reloadTasksAndRestore({ runBoundaryCheck: false, queueIfInProgress: true })
        }
      }
      return outcome
    },
    reconcileInterruptedRuns: async () => {
      // Loading a view settles interrupted runs (reloadTasksAndRestore).
      await inView(undefined, viewController, async () => {})
    },
    stopTaskTimers: async (taskPath, only) => {
      // ■ in the view whose row is running, so its own copy stops and is
      // saved as stopped; with none on screen, in a view of its own, which
      // also stops the timers of another day.
      const views = viewController.getViews()
      const owner = views.find((v) => v.hasRunningTimerOnScreen(taskPath))
      const result = await inView(owner, viewController, (v) =>
        only ? v.stopTaskTimersForRequest(taskPath, undefined, only) : v.stopTaskTimersForRequest(taskPath))
      if (result === 'no-view') return 'no-view'
      // Any other view still showing the row running reads the stop back in,
      // without logging the completion a second time. One opened meanwhile may
      // still be loading what was there before the stop.
      for (const view of viewController.getViews()) {
        if (view !== owner && (!views.includes(view) || view.hasRunningTimerOnScreen(taskPath))) {
          await view.reloadTasksAndRestore({ runBoundaryCheck: false, queueIfInProgress: true })
        }
      }
      return 'done'
    },
    closeRunTabs: (runIds) => {
      for (const runId of runIds) plugin.aiTaskManager?.releaseRun(runId)
    },
  }
}

/** Null when AI tasks can run here, decided by the same gate as the UI. */
export function aiRequestUnavailableReason(
  plugin: AiTaskAvailabilityHost,
): AiRequestReason | null {
  if (isAiTaskFeatureAvailable(plugin)) return null
  if (!isAiTaskLicensed(plugin)) return 'unlicensed'
  const availability = evaluateAiTaskAvailability(plugin)
  if (availability.available) return 'ai_unavailable'
  switch (availability.reason) {
    case 'disabled':
      return 'ai_disabled'
    case 'not-desktop':
      return 'not_desktop'
    case 'unlicensed':
      return 'unlicensed'
    case 'unsupported-paths':
      return 'ai_unavailable'
  }
}

/**
 * Runs `work` in `view`, or, with none, in a short-lived TaskChute view in the
 * background (as Ambient starts do), so a request never changes the date of a
 * view the person is looking at.
 */
async function inView<T>(
  view: RequestView | undefined,
  viewController: Pick<TaskChuteViewController, 'createBackgroundView'>,
  work: (view: RequestView) => Promise<T>,
): Promise<T | 'no-view'> {
  if (view) return work(view)
  return inBackgroundView(viewController, BACKGROUND_VIEW_METHODS, work)
}

function describeTaskNote(app: App, file: TFile): AiRequestTaskNote {
  const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter
  return {
    taskId: extractTaskIdFromFrontmatter(frontmatter) ?? null,
    path: file.path,
    name: file.basename,
    isAiTask: readAiTaskConfig(frontmatter) !== null,
  }
}
