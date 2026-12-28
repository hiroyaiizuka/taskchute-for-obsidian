import type { TaskChutePluginLike } from '@/types'
import { ProjectBoardService } from '@/services/projects/ProjectBoardService'
import { readProjectComments } from './projectNoteComments'

/** Only a post on a project, not one on its tasks, shows prior use. */
async function hasProjectComments(plugin: TaskChutePluginLike): Promise<boolean> {
  const folder = plugin.pathManager.getProjectFolderPath()
  if (!folder || /^[./\s]*$/u.test(folder)) return false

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

export async function initializeProjectComments(plugin: TaskChutePluginLike, canSave: () => boolean): Promise<boolean> {
  const { settings } = plugin
  if (settings.projectCommentsEnabled !== undefined) return false
  const enabled = await hasProjectComments(plugin)
  // The user may have changed the switch while a note was being read.
  if (!canSave() || settings.projectCommentsEnabled !== undefined) return false
  settings.projectCommentsEnabled = enabled
  // The default can go out with the next regular save. A separate startup
  // write here can still be in flight when Obsidian reloads the window.
  if (enabled) await plugin.saveSettings()
  return true
}
