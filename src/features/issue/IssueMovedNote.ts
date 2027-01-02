/**
 * Notes that another app or device renames (LEV-757). To Obsidian the old file
 * is gone and a new one is there, so only the mark says that it is the same note.
 */
import type { TFile } from 'obsidian'
import { fileAt, listIssueFiles, type IssueApp } from './IssueNoteFiles'
import { cachedIds, type SeenIssue } from './IssueRefs'

/** The marks two notes had at once, by vault: once one of those is gone, the other is still only a copy of it. */
const copied = new WeakMap<object, Set<string>>()

export function rememberCopies(app: IssueApp, folder: string): void {
  const marks = copied.get(app.vault) ?? new Set<string>()
  copied.set(app.vault, marks)
  for (const [id, paths] of cachedIds(app, folder)) if (paths.length > 1) marks.add(id)
}

export function isGone(app: IssueApp, file: TFile): boolean {
  return fileAt(app, file.path) !== file
}

/**
 * The file a note that is gone has now. Null while it is there, and while it is
 * not sure: it had no mark, no note or several have it, or a note is not read yet.
 */
export function findMoved(app: IssueApp, folder: string, { file, id }: SeenIssue): TFile | null {
  if (id === null || !isGone(app, file) || copied.get(app.vault)?.has(id)) return null
  if (listIssueFiles(app, folder).some((each) => app.metadataCache.getFileCache(each) === null)) return null
  const paths = cachedIds(app, folder).get(id) ?? []
  return paths.length === 1 ? fileAt(app, paths[0]) : null
}
