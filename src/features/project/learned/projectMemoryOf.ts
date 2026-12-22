import { Notice, type App } from 'obsidian'
import type { PathManagerLike, TaskChuteSettings } from '@/types'
import { t } from '@/i18n'
import { replyOnlyHost, replyOnlyHosts } from '@/features/ai-task/acp/replyOnlyHost'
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

/** Has what was said in a chat added to the memory of its project. */
export function memoryLearner(plugin: MemoryPlugin, projectNames: ProjectInstructionsProvider): (thread: ChatThread, talk: string) => void {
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
  return ({ project, host }, talk) => {
    if (project === undefined || !isAiTaskSettingEnabled(plugin) || !isAiTaskLicensed(plugin)) return
    // The one that was talked with, unless it cannot be kept from changing things.
    const asked = replyOnlyHosts(plugin.settings).includes(host) ? host : replyOnlyHost(plugin.settings)
    if (asked === null) return
    const ask = (message: string): Promise<string> => {
      const manager = plugin.aiTaskManager
      return manager ? manager.ask({ host: asked, message, env: {} }) : Promise.reject(new Error('AI is off'))
    }
    // The work itself is done: that nothing was learned from it is not for the user to put right.
    memory.learn(project, talk, ask).catch((error: unknown) => console.warn('[AiTask] Could not add to the memory of a project', error))
  }
}
