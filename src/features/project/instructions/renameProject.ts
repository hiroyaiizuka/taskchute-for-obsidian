import { normalizePath, type App, type TFile } from 'obsidian'
import { sanitizeFileTitle } from '@/services/projects/ProjectBoardService'

/** Why a project could not be renamed. */
export class ProjectRenameError extends Error {
  constructor(readonly reason: 'empty' | 'taken') {
    super(reason === 'empty' ? 'The project name is empty' : 'A note with that name already exists')
  }
}

/**
 * The note name for a project called `name`. The title prefix ("Project - ")
 * stays only when the note has it now, so renaming never adds or drops it.
 */
export function projectBasenameFor(name: string, prefix: string, currentBasename: string): string {
  const keepPrefix = prefix.length > 0 && currentBasename.startsWith(prefix)
  return sanitizeFileTitle(keepPrefix ? `${prefix}${name.trim()}` : name.trim())
}

/**
 * Where `file` goes when the project is called `name`: null when the name is
 * unchanged. Throws ProjectRenameError when the name is empty or taken, so
 * the dialog can say so before anything is saved.
 */
export function planProjectRename(app: App, prefix: string, file: TFile, name: string): string | null {
  const base = projectBasenameFor(name, prefix, file.basename)
  if (!base) throw new ProjectRenameError('empty')
  if (base === file.basename) return null
  const folder = file.parent?.path ?? ''
  const target = normalizePath(folder && folder !== '/' ? `${folder}/${base}.md` : `${base}.md`)
  const existing = app.vault.getAbstractFileByPath(target)
  if (existing && existing !== file) throw new ProjectRenameError('taken')
  return target
}

/**
 * Renames a project note to `target` (from planProjectRename). It goes
 * through the file manager, so links to it (tasks' `project:`) follow, and
 * so does its AI room. A `title` in the frontmatter is changed with it.
 */
export async function renameProject(app: App, file: TFile, target: string): Promise<void> {
  const updateTitle = await moveProjectNote(app, file, target)
  if (updateTitle) await updateTitle()
}

type UpdateTitle = (check?: (frontmatter: Record<string, unknown>) => void) => Promise<void>

/** Keep the title write retryable once the original path no longer exists. */
export async function moveProjectNote(app: App, file: TFile, target: string): Promise<UpdateTitle | undefined> {
  const hasTitle = typeof app.metadataCache.getFileCache(file)?.frontmatter?.title === 'string'
  await app.fileManager.renameFile(file, target)
  if (!hasTitle) return undefined
  const base = target.split('/').pop()!.replace(/\.md$/, '')
  return check => app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
    check?.(frontmatter)
    frontmatter.title = base
  })
}
