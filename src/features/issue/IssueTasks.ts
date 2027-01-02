/** The issue or hypothesis a task is for, by the same rule as the one a note is under. */
import type { TFile } from 'obsidian'
import { readWikilinkPath } from '@/utils/wikilink'
import { TASK_ISSUE_KEY } from './IssueConfig'
import { fileAt, inTurn, type IssueApp } from './IssueNoteFiles'
import type { LinkedNote } from './IssueNoteReader'
import { cachedIds, clearRef, followRef, newRef, TASK_REF, writeRef, type RefProblem, type SeenIssue } from './IssueRefs'

/** `link` is as written, and empty when it is not readable. */
export type TaskIssue = (LinkedNote & { file: TFile; problem: null }) | (LinkedNote & { file: null; problem: RefProblem })

/**
 * Null when the task names none. The link to an issue that is gone stays in the
 * task: it reads as `missing` until that issue, and no other of its name, is back.
 */
export function readTaskIssue(app: IssueApp, folder: string, frontmatter: Record<string, unknown> | undefined): TaskIssue | null {
  const followed = followRef(cachedIds(app, folder), frontmatter, TASK_REF)
  if (!followed) return null
  const link = readWikilinkPath(frontmatter?.[TASK_ISSUE_KEY]) ?? ''
  const file = fileAt(app, followed.path)
  return file ? { link, file, problem: null } : { link, file: null, problem: followed.problem ?? { reason: 'missing' } }
}

/** Says what a task is for; null for nothing. The issue, as the screen shows it, gets a mark when it has none yet. */
export function linkTask(app: IssueApp, folder: string, task: TFile, issue: SeenIssue | null): Promise<void> {
  return inTurn(app, async () => {
    const ref = issue && (await newRef(app, folder, issue))
    await app.fileManager.processFrontMatter(task, (frontmatter: Record<string, unknown>) => {
      if (ref) writeRef(app, frontmatter, TASK_REF, ref, task.path)
      else clearRef(frontmatter, TASK_REF)
    })
  })
}
