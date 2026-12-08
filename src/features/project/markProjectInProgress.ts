import { TFile, type App } from 'obsidian'

/** Statuses that mean the project has not been started yet. */
const NOT_STARTED = new Set(['', 'todo', 'to-do', 'not started'])

/**
 * Marks a project in progress once an AI session on it has begun, the same
 * from the goal tree's row and from the project's "Edit" dialog. A project
 * already in progress, done, or anything else keeps its status.
 */
export async function markProjectInProgress(app: App, project: TFile | string, status?: unknown): Promise<void> {
  const file = typeof project === 'string' ? app.vault.getAbstractFileByPath(project) : project
  if (!(file instanceof TFile)) return
  const frontmatter: Record<string, unknown> | undefined = app.metadataCache.getFileCache(file)?.frontmatter
  const current = status ?? frontmatter?.['status']
  const normalized = typeof current === 'string' ? current.trim().toLowerCase() : ''
  if (!NOT_STARTED.has(normalized)) return
  try {
    await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
      // The note itself decides: the cache may not have caught up with a "done" written just now.
      const written: unknown = frontmatter['status']
      if (!NOT_STARTED.has(typeof written === 'string' ? written.trim().toLowerCase() : '')) return
      frontmatter['status'] = 'in-progress'
    })
  } catch (error) {
    console.warn('[Project] Could not mark the project in progress', error)
  }
}
