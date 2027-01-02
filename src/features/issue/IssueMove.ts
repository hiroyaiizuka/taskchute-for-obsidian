import { TFile } from 'obsidian'
import { readWikilinkPath } from '@/utils/wikilink'
import { ISSUE_ORDER_KEY, ISSUE_PARENT_KEY } from './IssueConfig'
import { inTurn, linkTo, resolveLink, type IssueApp } from './IssueNoteFiles'
import { readFreshTree } from './IssueNoteReader'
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
 * the notes as they are; refused with nothing written. After a failure, the
 * same plan ends in the same order.
 */
export function moveIssue(app: IssueApp, folder: string, plan: IssueMovePlan): Promise<void> {
  return inTurn(app, async () => {
    const tree = await readFreshTree(app, folder)
    const parent = plan.parentPath === null ? null : fileAt(app, plan.parentPath)
    const moved = fileAt(app, plan.path)
    if (!moved || (plan.parentPath !== null && !parent) || !canGoUnder(tree, plan.path, plan.parentPath)) {
      throw new IssueMoveError()
    }

    // A sibling that is gone, or under another issue by now, is not one any more.
    const siblings = plan.siblingPaths.filter((path) => {
      const node = tree.byPath.get(path)
      return path === plan.path || (node && (node.parent?.issue.path ?? null) === plan.parentPath)
    })
    await app.fileManager.processFrontMatter(moved, (frontmatter: Record<string, unknown>) => {
      // By the plan, not the tree of now: a parent can come or go in between. A note that was
      // at the top may name one that is not there yet, and only its place changes.
      if (!parent && plan.fromParentPath !== null) delete frontmatter[ISSUE_PARENT_KEY]
      if (parent && resolveLink(app, readWikilinkPath(frontmatter[ISSUE_PARENT_KEY]), moved.path) !== parent) {
        frontmatter[ISSUE_PARENT_KEY] = linkTo(app, parent, moved.path)
      }
      frontmatter[ISSUE_ORDER_KEY] = siblings.indexOf(plan.path) + 1
    })
    for (const [index, path] of siblings.entries()) {
      const file = fileAt(app, path)
      if (!file || file === moved || tree.byPath.get(path)?.issue.order === index + 1) continue
      await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
        frontmatter[ISSUE_ORDER_KEY] = index + 1
      })
    }
  })
}

function fileAt(app: IssueApp, path: string): TFile | null {
  const file = app.vault.getAbstractFileByPath(path)
  return file instanceof TFile ? file : null
}
