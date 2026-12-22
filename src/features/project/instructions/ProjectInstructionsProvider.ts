import { TFile, normalizePath, type App } from 'obsidian'
import { readWikilinkPath } from '@/utils/wikilink'
import { stripFrontmatter } from './ProjectInstructionsConfig'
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
  const linkpath = readWikilinkPath(frontmatter['project'])
  if (!linkpath) return null
  const dest = app.metadataCache.getFirstLinkpathDest(linkpath, taskPath)
  return dest instanceof TFile ? dest : null
}

/** Feeds AiTaskManager the instructions of a task's project (LEV-419). */
export class ProjectInstructionsProvider {
  private readonly store: ProjectInstructionsStore

  /**
   * `titlePrefix` is the "Project - " part of a project's note name. The
   * rest of the plugin shows projects without it, so the name the AI and
   * the settings show does too.
   */
  constructor(
    private readonly app: ProviderApp,
    private readonly titlePrefix: () => string = () => '',
  ) {
    this.store = new ProjectInstructionsStore(app)
  }

  displayName(project: TFile): string {
    const prefix = this.titlePrefix()
    if (prefix && project.basename.startsWith(prefix)) {
      const rest = project.basename.slice(prefix.length).trimStart()
      if (rest) return rest
    }
    return project.basename
  }

  async getInstructions(
    taskFile: TFile,
    frontmatter: Record<string, unknown> | undefined,
  ): Promise<{ projectName: string; text: string; notePath: string } | null> {
    const project = resolveTaskProjectFile(this.app, taskFile.path, frontmatter)
    return project ? this.getInstructionsOf(project) : null
  }

  async getInstructionsOf(project: TFile): Promise<{ projectName: string; text: string; notePath: string } | null> {
    const note = this.store.findNote(project)
    if (!note) return null
    const text = await this.store.read(project)
    if (!text) return null
    return { projectName: this.displayName(project), text, notePath: note.path }
  }

  /** What was learned in the project's earlier work (LEV-422). */
  async getMemory(
    taskFile: TFile,
    frontmatter: Record<string, unknown> | undefined,
  ): Promise<{ projectName: string; text: string; notePath: string } | null> {
    const project = resolveTaskProjectFile(this.app, taskFile.path, frontmatter)
    return project ? this.getMemoryOf(project) : null
  }

  async getMemoryOf(project: TFile): Promise<{ projectName: string; text: string; notePath: string } | null> {
    const note = this.store.findMemoryNote(project)
    if (!note) return null
    const text = stripFrontmatter(await this.app.vault.cachedRead(note)).trim()
    return text ? { projectName: this.displayName(project), text, notePath: note.path } : null
  }

  /** For the AI task settings: the project whose instructions would be sent. */
  describe(
    taskPath: string,
    frontmatter: Record<string, unknown> | undefined,
  ): { projectName: string } | null {
    const project = resolveTaskProjectFile(this.app, taskPath, frontmatter)
    if (!project) return null
    return this.store.hasInstructions(project) ? { projectName: this.displayName(project) } : null
  }
}
