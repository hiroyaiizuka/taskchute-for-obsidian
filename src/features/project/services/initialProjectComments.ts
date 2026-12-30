import type { DataAdapter, Plugin } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { isProjectInstructionsFrontmatter } from '../instructions/ProjectInstructionsConfig'
import { readProjectComments } from './projectNoteComments'

function isHidden(path: string): boolean {
  return path.startsWith('.', path.lastIndexOf('/') + 1)
}

async function matchesIndex(adapter: DataAdapter, folder: string, remaining: Set<string>): Promise<boolean> {
  const pending = [folder]
  while (pending.length) {
    const current = pending.pop()
    if (!current) return false
    const { files, folders } = await adapter.list(current)
    for (const path of files) {
      if (path.endsWith('.md') && !isHidden(path) && !remaining.delete(path)) return false
    }
    for (const child of folders) {
      if (!isHidden(child)) pending.push(child)
    }
  }
  return remaining.size === 0
}

/** Only a post on a project, not one on its tasks, shows prior use. */
async function hasProjectComments(plugin: TaskChutePluginLike): Promise<boolean | null> {
  const folder = plugin.pathManager.getProjectFolderPath()
  // An undecided folder may contain posts. Retry on the next start.
  if (folder === null) return null
  if (/^[./\s]*$/u.test(folder)) return false

  const notes = listFilesInFolder(plugin.app, folder, { markdownOnly: true })
  const indexed = new Set(notes.map(note => note.path))
  let readFailed = false
  for (const project of notes) {
    if (isProjectInstructionsFrontmatter(plugin.app.metadataCache.getFileCache(project)?.frontmatter)) continue
    try {
      const note = await plugin.app.vault.cachedRead(project)
      if (readProjectComments(note).length > 0) return true
    } catch {
      readFailed = true
    }
  }
  // Leave it unset to try again on the next start.
  if (readFailed) throw new Error('Could not check all projects for comments')
  // A later settings save would make a false negative permanent if the index is behind.
  try {
    return await matchesIndex(plugin.app.vault.adapter, folder, indexed) ? false : null
  } catch {
    return null
  }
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
