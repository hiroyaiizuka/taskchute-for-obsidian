import { TFile, normalizePath, type App } from 'obsidian'
import { t } from '@/i18n'
import {
  PROJECT_INSTRUCTIONS_KIND,
  PROJECT_INSTRUCTIONS_LINK_KEY,
  TASKCHUTE_KIND_KEY,
  instructionsNoteBaseName,
  isProjectInstructionsFrontmatter,
  pickFreeNotePath,
  readProjectInstructionsLink,
  stripFrontmatter,
} from './ProjectInstructionsConfig'

type StoreApp = Pick<App, 'vault' | 'metadataCache' | 'fileManager'>

/**
 * Reads and writes a project's AI instructions note (LEV-419). The note is
 * created the first time instructions are saved, renamed along with its
 * project, and found again through the project note's `ai_instructions` link.
 */
export class ProjectInstructionsStore {
  constructor(private readonly app: StoreApp) {}

  /** The project's instructions note, or null when it has none (yet). */
  findNote(projectFile: TFile): TFile | null {
    const frontmatter = this.app.metadataCache.getFileCache(projectFile)?.frontmatter
    const linkpath = readProjectInstructionsLink(frontmatter)
    if (!linkpath) return null
    const dest = this.app.metadataCache.getFirstLinkpathDest(linkpath, projectFile.path)
    return dest instanceof TFile ? dest : null
  }

  /** The instructions as written, without the note's frontmatter; '' when none. */
  async read(projectFile: TFile): Promise<string> {
    const note = this.findNote(projectFile)
    if (!note) return ''
    return stripFrontmatter(await this.app.vault.cachedRead(note)).trim()
  }

  /**
   * Saves `text` as the project's instructions. Empty text with no note yet
   * creates nothing; empty text with a note empties the note (the note and
   * its link stay, so the next save writes to the same place).
   */
  async save(projectFile: TFile, text: string): Promise<TFile | null> {
    const body = text.trim()
    const existing = this.findNote(projectFile)
    if (existing) {
      await this.app.vault.process(existing, (content) =>
        replaceBody(content, body),
      )
      return existing
    }
    if (!body) return null

    const folder = projectFile.parent?.path ?? ''
    const path = pickFreeNotePath(
      folder === '/' ? '' : folder,
      instructionsNoteBaseName(projectFile.basename, noteSuffix()),
      (candidate) => this.app.vault.getAbstractFileByPath(normalizePath(candidate)) !== null,
    )
    const note = await this.app.vault.create(
      normalizePath(path),
      [
        '---',
        `${TASKCHUTE_KIND_KEY}: ${PROJECT_INSTRUCTIONS_KIND}`,
        `project: "[[${projectFile.basename}]]"`,
        '---',
        '',
        body,
        '',
      ].join('\n'),
    )
    await this.app.fileManager.processFrontMatter(
      projectFile,
      (frontmatter: Record<string, unknown>) => {
        frontmatter[PROJECT_INSTRUCTIONS_LINK_KEY] = `[[${note.basename}]]`
      },
    )
    return note
  }

  /**
   * After a project note was renamed, gives its instructions note the
   * matching name (with " 2", … when that name is taken). Obsidian has
   * already updated the links both ways by then.
   */
  async followProjectRename(projectFile: TFile, oldBasename: string): Promise<void> {
    const note = this.findNote(projectFile)
    if (!note) return
    const oldBase = instructionsNoteBaseName(oldBasename, noteSuffix())
    // Only a note still carrying the generated name follows; one the user
    // renamed by hand keeps the name they chose.
    if (note.basename !== oldBase && !note.basename.startsWith(`${oldBase} `)) return
    const folder = note.parent?.path ?? ''
    const path = pickFreeNotePath(
      folder === '/' ? '' : folder,
      instructionsNoteBaseName(projectFile.basename, noteSuffix()),
      (candidate) => {
        const found = this.app.vault.getAbstractFileByPath(normalizePath(candidate))
        return found !== null && found !== note
      },
    )
    if (normalizePath(path) === note.path) return
    await this.app.fileManager.renameFile(note, normalizePath(path))
  }

  /** Whether `file` is an instructions note (to leave it out of project lists). */
  isInstructionsNote(file: TFile): boolean {
    return isProjectInstructionsFrontmatter(
      this.app.metadataCache.getFileCache(file)?.frontmatter,
    )
  }
}

function noteSuffix(): string {
  return t('projectInstructions.noteSuffix', ' AI instructions')
}

/** Keeps the note's frontmatter and replaces everything after it. */
function replaceBody(content: string, body: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(content)
  const head = match ? match[0].replace(/\r?\n?$/, '\n') : ''
  return `${head}${head ? '\n' : ''}${body}${body ? '\n' : ''}`
}
