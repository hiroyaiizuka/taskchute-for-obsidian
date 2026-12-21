import { TFile, type App } from 'obsidian'
import { VIEW_TYPE_GOAL_TREE, VIEW_TYPE_GOALS, VIEW_TYPE_TASKCHUTE, type TaskChutePluginLike } from '@/types'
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
import { stopRunTimer } from './stopRunTimer'

type RequestView = Pick<
  TaskChuteView,
  | 'getCurrentDateString'
  | 'reloadTasksAndRestore'
  | 'startAiTaskForRequest'
  | 'stopTaskTimersForRequest'
  | 'stopRunTimerForRequest'
  | 'hasRunningTimerOnScreen'
>

const BACKGROUND_VIEW_METHODS: Array<keyof TaskChuteView> = [
  'startAiTaskForRequest',
  'stopTaskTimersForRequest',
  'hasRunningTimerOnScreen',
]

/** What a view in the workspace offers for `close-ai-tabs`: the TaskChute view and the goal tree. */
interface FinishedRunTabCloser {
  closeFinishedAiRunTab(runId: string): boolean
}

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
    stopRunTimer: (target, manager) => stopRunTimer(
      plugin, manager, runningTasks, target,
      () => viewController.getViews().flatMap((view) => view.taskInstances.filter((row) => row.state === 'running')),
      async (stop) => {
        const path = stop.timer.taskPath
        const owner = viewController.getViews().find((view) => view.hasRunningTimerOnScreen(path))
        const result = await inView(owner, viewController, (view) => view.stopRunTimerForRequest(stop))
        if (result !== true) return result
        for (const view of viewController.getViews()) {
          if (view !== owner && view.hasRunningTimerOnScreen(path)) {
            if (!stop.current()) return false
            await view.reloadTasksAndRestore({ runBoundaryCheck: false, queueIfInProgress: true })
          }
        }
        return true
      },
    ),
    stopTaskTimers: async (taskPath) => {
      // ■ in the view whose row is running, so its own copy stops and is
      // saved as stopped; with none on screen, in a view of its own, which
      // also stops the timers of another day.
      const views = viewController.getViews()
      const owner = views.find((v) => v.hasRunningTimerOnScreen(taskPath))
      const result = await inView(owner, viewController, (v) => v.stopTaskTimersForRequest(taskPath))
      if (result === 'no-view') return 'no-view'
      // Any other view still showing the row running reads the stop back in,
      // without logging the completion a second time.
      for (const view of views) {
        if (view !== owner && view.hasRunningTimerOnScreen(taskPath)) {
          await view.reloadTasksAndRestore({ runBoundaryCheck: false, queueIfInProgress: true })
        }
      }
      return 'done'
    },
    closeRunTabs: (runIds) => {
      const closers = [VIEW_TYPE_TASKCHUTE, VIEW_TYPE_GOAL_TREE, VIEW_TYPE_GOALS]
        .flatMap((type) => plugin.app.workspace.getLeavesOfType(type))
        .map((leaf) => leaf.view as Partial<FinishedRunTabCloser> | undefined)
        .filter((view): view is FinishedRunTabCloser => typeof view?.closeFinishedAiRunTab === 'function')
      for (const runId of runIds) {
        let shown = false
        for (const closer of closers) shown = closer.closeFinishedAiRunTab(runId) || shown
        // Shown nowhere: the manager's record is the tab, back on the next pane mount.
        if (!shown) plugin.aiTaskManager?.releaseRun(runId)
      }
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
  const session = await viewController.createBackgroundView(BACKGROUND_VIEW_METHODS)
  if (!session) return 'no-view'
  try {
    // Its first load may still be on its way; acting before it lands would
    // race the restore of the running timers.
    await session.view.reloadTasksAndRestore({ runBoundaryCheck: false, queueIfInProgress: true })
    return await work(session.view)
  } finally {
    session.close()
  }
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
