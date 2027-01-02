/** An issue or hypothesis note as its fields say, with the notes its links lead to. */
import type { TFile } from 'obsidian'
import { isFileInFolder } from '@/utils/vaultFiles'
import { ISSUE_ID_KEY, readIssueFields } from './IssueConfig'
import { issueTitle } from './IssueFileName'
import { pickOwnLink } from './IssueLinks'
import { fileAt, listIssueFiles, readFreshFrontmatter, resolveLink, type IssueApp } from './IssueNoteFiles'
import { followRef, groupById, PARENT_REF, readId, type IssueIds } from './IssueRefs'
import type { TreeIssue } from './IssueTreeModel'

/** A link as the note has it, and the note it leads to: null when it leads nowhere. */
export interface LinkedNote {
  link: string
  file: TFile | null
}

export type IssueNote = TreeIssue & {
  file: TFile
  /** Its mark, or null while nothing has been put under it. */
  id: string | null
  /** The note it says it is under, as link and mark say together: also a hypothesis, or the note itself. */
  parent: LinkedNote | null
  /** Both as written, broken ones too; `link` is the one that counts. */
  goal: LinkedNote | null
  project: LinkedNote | null
}

export function readIssueNote(
  app: IssueApp,
  folder: string,
  file: TFile,
  frontmatter: Record<string, unknown> | undefined,
  ids: IssueIds,
): IssueNote {
  const { parentLink, goalLink, projectLink, ...fields } = readIssueFields(frontmatter)
  const target = (link: string | null): LinkedNote | null => {
    if (link === null) return null
    const to = resolveLink(app, link, file.path)
    // An attachment is no goal or project, and neither is another issue.
    return { link, file: to?.extension === 'md' && !isFileInFolder(to, folder) ? to : null }
  }
  const above = followRef(ids, frontmatter, PARENT_REF)
  const goal = target(goalLink)
  const project = target(projectLink)
  return {
    ...fields,
    file,
    id: readId(frontmatter?.[ISSUE_ID_KEY]),
    path: file.path,
    title: issueTitle(file.basename),
    parent: parentLink === null ? null : { link: parentLink, file: fileAt(app, above?.path ?? null) },
    parentPath: above?.path ?? null,
    parentProblem: above?.problem ?? null,
    goal,
    project,
    link: pickOwnLink(project?.file?.path ?? null, goal?.file?.path ?? null),
  }
}

/** The notes as they are now; the metadata cache learns of a write only a moment later. */
export async function readFreshNotes(app: IssueApp, folder: string): Promise<{ notes: IssueNote[]; ids: IssueIds }> {
  const read: { file: TFile; frontmatter: Record<string, unknown> | undefined }[] = []
  for (const file of listIssueFiles(app, folder)) read.push({ file, frontmatter: await readFreshFrontmatter(app, file) })
  const ids = groupById(read.map(({ file, frontmatter }) => ({ path: file.path, id: readId(frontmatter?.[ISSUE_ID_KEY]) })))
  return { notes: read.map(({ file, frontmatter }) => readIssueNote(app, folder, file, frontmatter, ids)), ids }
}
