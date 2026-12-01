import { Notice, TFile, type App } from 'obsidian'
import { t } from '@/i18n'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import { TaskActionRunner } from './TaskActionRunner'
import {
  TaskActionAiTaskStarter,
  TaskActionTargetNotFoundError,
  type TaskActionAiTaskStarterHost,
} from './TaskActionAiTaskStarter'
import type { TaskAction } from './TaskActionsConfig'
import { openInDefaultBrowser } from './openInDefaultBrowser'

export interface TaskActionRunnerDeps
  extends Omit<TaskActionAiTaskStarterHost, 'findTaskFileByTaskId'> {
  app: App
  getTaskFolderPath: () => string | undefined
  canRunAiTasks: () => boolean
}

/** Wires the runner to Obsidian: window.open, Notices, the task folder. */
export function createTaskActionRunner(deps: TaskActionRunnerDeps): TaskActionRunner {
  const starter = new TaskActionAiTaskStarter({
    ...deps,
    findTaskFileByTaskId: (taskId) =>
      findTaskFileByTaskId(deps.app, deps.getTaskFolderPath(), taskId),
  })
  return new TaskActionRunner({
    openUrl: async (url, openIn) => {
      // Obsidian hands any URL window.open gets to the OS (desktop) or the
      // system browser / app (mobile); obsidian:// comes back to Obsidian.
      // With the Web viewer on, it keeps http(s) links for itself — which is
      // what `browser` is for.
      const openWithObsidian = (target: string) => {
        activeWindow.open(target)
      }
      if (openIn === 'browser') {
        await openInDefaultBrowser(url, openWithObsidian)
        return
      }
      openWithObsidian(url)
    },
    canRunAiTasks: deps.canRunAiTasks,
    startAiTask: (taskId) => starter.start(taskId),
    notifyFailure: (action, error) => new Notice(failureMessage(action, error)),
  })
}

function failureMessage(action: TaskAction, error: unknown): string {
  if (action.type === 'open_url') {
    return t('taskActions.notices.openUrlFailed', 'Could not open {url}', {
      url: action.url,
    })
  }
  if (error instanceof TaskActionTargetNotFoundError) {
    return t(
      'taskActions.notices.aiTaskNotFound',
      'The AI task for this action was not found.',
    )
  }
  return t('taskActions.notices.aiTaskFailed', 'Could not start the AI task.')
}

export function findTaskFileByTaskId(
  app: App,
  taskFolderPath: string | undefined,
  taskId: string,
): TFile | null {
  for (const file of listFilesInFolder(app, taskFolderPath, { markdownOnly: true })) {
    const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter
    if (extractTaskIdFromFrontmatter(frontmatter) === taskId) return file
  }
  return null
}
