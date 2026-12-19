import { TFile, type EventRef } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import { ProjectInstructionsStore, aiRoomsRoot, projectsFolderOf } from './ProjectInstructionsStore'

/**
 * Keeps an instructions note's name in step with its project (LEV-419):
 * renaming the project note renames its instructions note too.
 */
export function registerProjectInstructionsSync(
  plugin: Pick<TaskChutePluginLike, 'app' | 'pathManager'> & {
    registerEvent: (ref: EventRef) => void
  },
): void {
  const store = new ProjectInstructionsStore(plugin.app, aiRoomsRoot(plugin.pathManager), projectsFolderOf(plugin.pathManager))
  plugin.registerEvent(
    plugin.app.vault.on('rename', (file, oldPath) => {
      if (!(file instanceof TFile) || file.extension !== 'md') return
      const folder = plugin.pathManager.getProjectFolderPath()
      if (!folder || !file.path.startsWith(`${folder}/`)) return
      if (store.isInstructionsNote(file)) return
      const oldBasename = oldPath.split('/').pop()?.replace(/\.md$/, '') ?? ''
      if (!oldBasename || oldBasename === file.basename) return
      void store.followProjectRename(file, oldBasename).catch((error) => {
        console.error('[ProjectInstructions] Failed to rename the instructions note', error)
      })
    }),
  )
}
