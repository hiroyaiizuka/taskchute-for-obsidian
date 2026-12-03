import { TFile, normalizePath, type App } from 'obsidian'
import { ProjectInstructionsStore } from './ProjectInstructionsStore'

type ProviderApp = Pick<App, 'vault' | 'metadataCache' | 'fileManager'>

/**
 * The project note a task belongs to: `project_path` when set, otherwise the
 * `project: "[[Name]]"` link resolved from the task note. Null when the task
 * has no project or the note is gone.
 */
export function resolveTaskProjectFile(
  app: Pick<App, 'vault' | 'metadataCache'>,
  taskPath: string,
  frontmatter: Record<string, unknown> | undefined,
): TFile | null {
  if (!frontmatter) return null
  const explicit = frontmatter['project_path']
  if (typeof explicit === 'string' && explicit.trim()) {
    const found = app.vault.getAbstractFileByPath(normalizePath(explicit.trim()))
    if (found instanceof TFile) return found
  }
  const raw = frontmatter['project']
  if (typeof raw !== 'string') return null
  const inner = /^\[\[(.*)\]\]$/.exec(raw.trim())?.[1] ?? raw.trim()
  const linkpath = inner.split('|')[0].split('#')[0].trim()
  if (!linkpath) return null
  const dest = app.metadataCache.getFirstLinkpathDest(linkpath, taskPath)
  return dest instanceof TFile ? dest : null
}

/** Feeds AiTaskManager the instructions of a task's project (LEV-419). */
export class ProjectInstructionsProvider {
  private readonly store: ProjectInstructionsStore

  constructor(private readonly app: ProviderApp) {
    this.store = new ProjectInstructionsStore(app)
  }

  async getInstructions(
    taskFile: TFile,
    frontmatter: Record<string, unknown> | undefined,
  ): Promise<{ projectName: string; text: string; notePath: string } | null> {
    const project = resolveTaskProjectFile(this.app, taskFile.path, frontmatter)
    if (!project) return null
    const note = this.store.findNote(project)
    if (!note) return null
    const text = await this.store.read(project)
    if (!text) return null
    return { projectName: project.basename, text, notePath: note.path }
  }

  /** For the AI task settings: the project whose instructions would be sent. */
  describe(
    taskPath: string,
    frontmatter: Record<string, unknown> | undefined,
  ): { projectName: string } | null {
    const project = resolveTaskProjectFile(this.app, taskPath, frontmatter)
    if (!project) return null
    return this.store.hasInstructions(project) ? { projectName: project.basename } : null
  }
}
