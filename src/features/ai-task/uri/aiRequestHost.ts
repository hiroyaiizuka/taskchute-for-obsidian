import { TFile, type App } from 'obsidian'
import { VIEW_TYPE_GOAL_TREE, VIEW_TYPE_TASKCHUTE, type TaskChutePluginLike } from '@/types'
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
import type { AiRequestHost, AiRequestTaskNote } from './AiRequestHandler'
import type { AiRequestReason } from './aiRequestProtocol'

type RequestView = Pick<
  TaskChuteView,
  'getCurrentDateString' | 'reloadTasksAndRestore' | 'startAiTaskForRequest' | 'stopTaskTimersForRequest'
>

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
    loadRunningTimers: () => runningTasks.loadAll(),
    startAiTask: async (taskId) => {
      // ▶ starts on the day a view shows; only a view on today will do.
      const today = getToday()
      const view = viewController.getViews().find((v) => v.getCurrentDateString() === today)
      try {
        return await inView(view, viewController, (v) => v.startAiTaskForRequest(taskId))
      } catch (error) {
        if (error instanceof TaskActionTargetNotFoundError) return 'not-found'
        throw error
      }
    },
    stopTaskTimers: async (taskPath) => {
      // Any open view: it stops the timers of another day as well.
      const result = await inView(viewController.getViews()[0], viewController, (v) =>
        v.stopTaskTimersForRequest(taskPath),
      )
      return result === 'no-view' ? 'no-view' : 'done'
    },
    closeRunTabs: (runIds) => {
      const closers = [VIEW_TYPE_TASKCHUTE, VIEW_TYPE_GOAL_TREE]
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
  const session = await viewController.createBackgroundView([
    'startAiTaskForRequest',
    'stopTaskTimersForRequest',
  ])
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
