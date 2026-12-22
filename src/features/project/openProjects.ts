import type { App, TFile } from 'obsidian'
import type { PathManagerLike } from '@/types'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { isProjectInstructionsFrontmatter } from './instructions/ProjectInstructionsConfig'

/** The projects that are not done, to choose from. */
export function listOpenProjects(
  app: Pick<App, 'vault' | 'metadataCache'>,
  pathManager: Pick<PathManagerLike, 'getProjectFolderPath'>,
): TFile[] {
  const folder = pathManager.getProjectFolderPath()
  if (!folder) return []
  return listFilesInFolder(app, folder, { markdownOnly: true })
    .filter((file) => {
      const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter
      if (isProjectInstructionsFrontmatter(frontmatter)) return false
      const status: unknown = frontmatter?.status
      return typeof status !== 'string' || !['done', 'completed'].includes(status.trim().toLowerCase())
    })
    .sort((a, b) => a.path.localeCompare(b.path, undefined, { sensitivity: 'base' }))
}
