import { TFile, normalizePath, type App } from 'obsidian'
import { readWikilinkPath } from '@/utils/wikilink'
import { t } from '@/i18n'
import { ProjectInstructionsStore, DEFAULT_AI_ROOMS_ROOT } from './ProjectInstructionsStore'
import { ProjectMemoryStore } from '../project-memory/ProjectMemoryStore'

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
  private readonly memory: ProjectMemoryStore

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
    this.memory = new ProjectMemoryStore(app, DEFAULT_AI_ROOMS_ROOT)
  }

  private displayName(project: TFile): string {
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
  ): Promise<{ projectName: string; text: string; notePath: string; memoryNotePath?: string } | null> {
    const project = resolveTaskProjectFile(this.app, taskFile.path, frontmatter)
    if (!project) return null
    const note = this.store.findNote(project)
    const text = note ? await this.store.read(project) : ''
    // LEV-422: the project's memory follows the instructions, as reference.
    const memoryNote = this.memory.findNote(project)
    const memory = memoryNote ? await this.memory.read(project) : ''
    if (!text && !memory) return null
    const parts = [text]
    if (memory) parts.push(`## ${t('commandCenter.prompt.memory', 'Reference memory')}\n\n${memory}`)
    return {
      projectName: this.displayName(project),
      text: parts.filter(Boolean).join('\n\n'),
      notePath: (text ? note?.path : memoryNote?.path) ?? '',
      ...(memory && memoryNote ? { memoryNotePath: memoryNote.path } : {}),
    }
  }

  /** LEV-434: the project a task belongs to, as an AI run marks it. */
  describeProject(taskPath: string): { path: string; name: string } | null {
    const file = this.app.vault.getAbstractFileByPath(taskPath)
    if (!(file instanceof TFile)) return null
    const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter
    const project = resolveTaskProjectFile(this.app, taskPath, frontmatter)
    return project ? { path: project.path, name: this.displayName(project) } : null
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
