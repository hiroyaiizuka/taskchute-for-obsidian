/** An issue or hypothesis note as its fields say, with the notes its links lead to. */
import type { TFile } from 'obsidian'
import { parseFrontmatterFromContent } from '@/utils/taskFrontmatter'
import { isFileInFolder, listFilesInFolder } from '@/utils/vaultFiles'
import { readIssueFields } from './IssueConfig'
import { issueTitle } from './IssueFileName'
import { pickOwnLink } from './IssueLinks'
import { resolveLink, type IssueApp } from './IssueNoteFiles'
import { buildIssueTree, type IssueTree, type TreeIssue } from './IssueTreeModel'

/** A link as the note has it, and the note it leads to: null when it leads nowhere. */
export interface LinkedNote {
  link: string
  file: TFile | null
}

export type IssueNote = TreeIssue & {
  file: TFile
  /** Whatever note the link leads to: also a hypothesis, one outside the folder, or the note itself. */
  parent: LinkedNote | null
  /** Both as written, broken ones too; `link` is the one that counts. */
  goal: LinkedNote | null
  project: LinkedNote | null
}

export function listIssueFiles(app: IssueApp, folder: string): TFile[] {
  return listFilesInFolder(app, folder, { markdownOnly: true })
}

export function readIssueNote(
  app: IssueApp,
  folder: string,
  file: TFile,
  frontmatter: Record<string, unknown> | undefined,
): IssueNote {
  const { parentLink, goalLink, projectLink, ...fields } = readIssueFields(frontmatter)
  const linked = (link: string | null): LinkedNote | null => link === null ? null : { link, file: resolveLink(app, link, file.path) }
  const target = (link: string | null): LinkedNote | null => {
    const to = linked(link)
    // An attachment is no goal or project, and neither is another issue.
    return to?.file && (to.file.extension !== 'md' || isFileInFolder(to.file, folder)) ? { ...to, file: null } : to
  }
  const parent = linked(parentLink)
  const goal = target(goalLink)
  const project = target(projectLink)
  return {
    ...fields,
    file,
    path: file.path,
    title: issueTitle(file.basename),
    parent,
    parentPath: parent?.file?.path ?? null,
    goal,
    project,
    link: pickOwnLink(project?.file?.path ?? null, goal?.file?.path ?? null),
  }
}

/** The tree as the notes have it now; the metadata cache learns of a write only a moment later. */
export async function readFreshTree(app: IssueApp, folder: string): Promise<IssueTree> {
  const issues: IssueNote[] = []
  for (const file of listIssueFiles(app, folder)) {
    issues.push(readIssueNote(app, folder, file, parseFrontmatterFromContent(await app.vault.read(file))))
  }
  return buildIssueTree(issues)
}
