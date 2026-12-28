import type { Plugin } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import { ProjectBoardService } from '@/services/projects/ProjectBoardService'
import { readProjectComments } from './projectNoteComments'

/** Only a post on a project, not one on its tasks, shows prior use. */
async function hasProjectComments(plugin: TaskChutePluginLike): Promise<boolean | null> {
  const folder = plugin.pathManager.getProjectFolderPath()
  // An undecided folder may contain posts. Retry on the next start.
  if (folder === null) return null
  if (/^[./\s]*$/u.test(folder)) return false

  let readFailed = false
  for (const project of new ProjectBoardService(plugin).listProjectFiles()) {
    try {
      const note = await plugin.app.vault.cachedRead(project)
      if (readProjectComments(note).length > 0) return true
    } catch {
      readFailed = true
    }
  }
  // Leave it unset to try again on the next start.
  if (readFailed) throw new Error('Could not check all projects for comments')
  return false
}

/** Start watching before the folder check, which can itself outlast the window. */
export function createProjectCommentsInitializer(plugin: TaskChutePluginLike & Pick<Plugin, 'registerDomEvent'>) {
  let leaving = false
  if (plugin.settings.projectCommentsEnabled === undefined) {
    plugin.registerDomEvent(window, 'beforeunload', () => { leaving = true }, true)
  }

  return async (canSave: () => boolean): Promise<boolean> => {
    const { settings } = plugin
    if (settings.projectCommentsEnabled !== undefined) return false
    const enabled = await hasProjectComments(plugin)
    if (enabled === null) return false
    // The user may have changed the switch while a note was being read.
    if (!canSave() || settings.projectCommentsEnabled !== undefined) return false
    settings.projectCommentsEnabled = enabled
    // A canceled close keeps the button usable and the next regular save includes
    // the choice. A replacement window can rediscover the same posts itself.
    if (enabled && !leaving) await plugin.saveSettings()
    return true
  }
}
