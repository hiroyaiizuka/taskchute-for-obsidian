import { Notice, type App } from 'obsidian'
import type { PathManagerLike, TaskChuteSettings } from '@/types'
import { t } from '@/i18n'
import { replyOnlyHosts } from '@/features/ai-task/acp/replyOnlyHost'
import { isAiTaskLicensed, isAiTaskSettingEnabled } from '@/features/ai-task/availability'
import type { AiAskOptions } from '@/features/ai-task/chat/askOnce'
import type { ChatThread } from '@/features/ai-task/chat/ChatThreadStore'
import { ProjectInstructionsProvider } from '../instructions/ProjectInstructionsProvider'
import { ProjectInstructionsStore, aiRoomsRoot, projectsFolderOf } from '../instructions/ProjectInstructionsStore'
import { ProjectMemory } from './ProjectMemory'

interface MemoryPlugin {
  app: App
  settings: TaskChuteSettings
  pathManager: PathManagerLike
  licenseManager?: { isActive: () => boolean }
  aiTaskManager?: { ask(options: AiAskOptions): Promise<string> }
}

/** Has what was said in a chat added to the memory of its project. False when that did not come about. */
export function memoryLearner(plugin: MemoryPlugin, projectNames: ProjectInstructionsProvider): (thread: ChatThread, talk: string) => Promise<boolean> {
  const { app } = plugin
  const memory = new ProjectMemory({
    app,
    store: () => new ProjectInstructionsStore(app, aiRoomsRoot(plugin.pathManager), projectsFolderOf(plugin.pathManager)),
    nameOf: (project) => projectNames.displayName(project),
    onAdded: (project, note, count) => {
      const text = t('projectMemory.added', 'Added {count} line(s) to the memory of "{name}"', { count, name: projectNames.displayName(project) })
      new Notice(text).messageEl.addEventListener('click', () => void app.workspace.getLeaf('tab').openFile(note))
    },
  })
  return async ({ project, host }, talk) => {
    if (project === undefined || !isAiTaskSettingEnabled(plugin) || !isAiTaskLicensed(plugin)) return false
    // What was said to one AI is not told to another.
    if (!replyOnlyHosts(plugin.settings).includes(host)) return false
    const ask = (message: string): Promise<string> => {
      const manager = plugin.aiTaskManager
      return manager ? manager.ask({ host, message, env: {} }) : Promise.reject(new Error('AI is off'))
    }
    // The work itself is done: that nothing was learned from it is not for the user to put right. The chat's next end tries again.
    try {
      await memory.learn(project, talk, ask)
      return true
    } catch (error) {
      console.warn('[AiTask] Could not add to the memory of a project', error)
      return false
    }
  }
}
