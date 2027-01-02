import type { TFile } from 'obsidian'
import { ISSUE_ID_KEY, ISSUE_ORDER_KEY } from './IssueConfig'
import { fileAt, inTurn, type IssueApp } from './IssueNoteFiles'
import { readFreshNotes } from './IssueNoteReader'
import { clearRef, isReplaced, newRef, PARENT_REF, readId, writeRef, type SeenIssue } from './IssueRefs'
import { buildIssueTree } from './IssueTreeModel'
import { canGoUnder, type IssueMovePlan } from './IssueTreeMove'

/** The notes changed since the move was planned, and the note may not go there any more. */
export class IssueMoveError extends Error {
  readonly name = 'IssueMoveError'

  constructor() {
    super('The note cannot be moved there')
  }
}

/**
 * Writes a planned move: the parent and place of the note that moves, then
 * the places of its new siblings where they change. Checked once more against
 * the notes as they are; refused with nothing written, also when another note
 * has the path of one of the two. After a failure, the
 * same plan ends in the same order.
 */
export function moveIssue(app: IssueApp, folder: string, plan: IssueMovePlan): Promise<void> {
  return inTurn(app, async () => {
    const tree = buildIssueTree((await readFreshNotes(app, folder)).notes)
    /** The note at `path`, if it is the one that was seen there: by its mark, or by its file when it had none. */
    const stillAt = (path: string | null, file: TFile | undefined, id: string | null | undefined) => {
      const now = path === null ? undefined : tree.byPath.get(path)?.issue
      const isSeen = now && fileAt(app, path) === now.file && (id ? now.id === id : now.file === file)
      return isSeen ? now.file : null
    }
    const parent = stillAt(plan.parentPath, plan.parentFile, plan.parentId)
    const moved = stillAt(plan.path, plan.file, plan.id)
    if (!moved || (plan.parentPath !== null && !parent) || !canGoUnder(tree, plan.path, plan.parentPath)) {
      throw new IssueMoveError()
    }
    const isThere = tree.byPath.get(plan.path)?.issue.parentPath === plan.parentPath
    const refTo = (seen: SeenIssue) =>
      newRef(app, folder, seen).catch((error: unknown) => {
        throw isReplaced(error) ? new IssueMoveError() : error
      })
    const ref = parent && !isThere ? await refTo({ file: parent, id: plan.parentId ?? null }) : null

    // A sibling that is gone, or under another issue by now, is not one any more.
    const siblings = plan.siblingPaths.filter((path) => {
      const node = tree.byPath.get(path)
      return path === plan.path || (node && (node.parent?.issue.path ?? null) === plan.parentPath)
    })
    /** The same look once more, at the write: another issue may have come since, and its own parent and place stay. */
    const isStill = ({ file, id }: SeenIssue, frontmatter: Record<string, unknown>) =>
      id === null ? fileAt(app, file.path) === file : readId(frontmatter[ISSUE_ID_KEY]) === id
    await app.fileManager.processFrontMatter(moved, (frontmatter: Record<string, unknown>) => {
      if (!isStill({ file: moved, id: plan.id }, frontmatter)) throw new IssueMoveError()
      // By the plan, not the tree of now: a parent can come or go in between. A note that was
      // at the top may name one that is not there yet, and only its place changes.
      if (!parent && plan.fromParentPath !== null) clearRef(frontmatter, PARENT_REF)
      if (ref) writeRef(app, frontmatter, PARENT_REF, ref, moved.path)
      frontmatter[ISSUE_ORDER_KEY] = siblings.indexOf(plan.path) + 1
    })
    for (const [index, path] of siblings.entries()) {
      const file = fileAt(app, path)
      const seen = tree.byPath.get(path)?.issue
      if (!file || !seen || file === moved || seen.order === index + 1) continue
      await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
        if (isStill(seen, frontmatter)) frontmatter[ISSUE_ORDER_KEY] = index + 1
      })
    }
  })
}
