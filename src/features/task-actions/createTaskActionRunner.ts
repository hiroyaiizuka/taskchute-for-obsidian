import { Notice, TFile, type App, type WorkspaceLeaf } from 'obsidian'
import { t } from '@/i18n'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import { TaskActionRunner } from './TaskActionRunner'
import {
  TaskActionTargetNotFoundError,
  type TaskActionAiTaskStarter,
} from './TaskActionAiTaskStarter'
import { resolveTaskActionOpener, type TaskAction } from './TaskActionsConfig'
import { openInDefaultBrowser } from './openInDefaultBrowser'
import { isWebViewerOn, openUrlBeside } from './openUrlBeside'

export interface TaskActionRunnerDeps {
  app: App
  /** The TaskChute view's leaf: URLs set to open in a split go to its right. */
  leaf: WorkspaceLeaf
  canRunAiTasks: () => boolean
  /** Shared with the obsidian://taskchute entry, which starts AI tasks too (LEV-459). */
  starter: TaskActionAiTaskStarter
}

/** Wires the runner to Obsidian: window.open, Notices. */
export function createTaskActionRunner(deps: TaskActionRunnerDeps): TaskActionRunner {
  const { starter } = deps
  return new TaskActionRunner({
    openUrl: async (url, openIn, fronted) => {
      // With the Web viewer on, Obsidian keeps what window.open gets for
      // itself; resolveTaskActionOpener says when to go to the OS instead.
      const openWithObsidian = (target: string) => {
        activeWindow.open(target)
      }
      const opener = resolveTaskActionOpener(url, openIn)
      if (opener === 'os') {
        await openInDefaultBrowser(url, openWithObsidian)
        return
      }
      if (opener === 'right' && isWebViewerOn(deps.app)) {
        await openUrlBeside(deps.app.workspace, url, deps.leaf, fronted)
        return
      }
      openWithObsidian(url)
    },
    canRunAiTasks: deps.canRunAiTasks,
    startAiTask: async (taskId) => {
      await starter.start(taskId)
    },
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
