/**
 * Where a note lands when it is dropped on another one. Pure: it reads the
 * tree as drawn and says what the drop changes.
 *
 *   before / after — beside the target, under the target's parent
 *   inside         — the target's last child
 */
import type { TFile } from 'obsidian'
import { savedAncestors, type IssueTree } from './IssueTreeModel'

export type IssueDropPosition = 'before' | 'after' | 'inside'

export interface IssueMovePlan {
  /** The note that moves. Its file and mark tell it from another one that has its path by now. */
  path: string
  file: TFile
  id: string | null
  /** The issue it was under in the tree the move was planned on, or null when it was at the top. */
  fromParentPath: string | null
  /** The issue it goes under, or null for the top level. */
  parentPath: string | null
  parentFile: TFile | undefined
  parentId: string | null | undefined
  /** The notes there in their new order, the moved one included. */
  siblingPaths: string[]
}

/** Null where the note may not go. */
export function planIssueMove(
  tree: IssueTree,
  sourcePath: string,
  targetPath: string,
  position: IssueDropPosition,
): IssueMovePlan | null {
  const source = tree.byPath.get(sourcePath)
  const target = tree.byPath.get(targetPath)
  if (!source || !target || source === target) return null
  const parent = position === 'inside' ? target : target.parent
  const parentPath = parent?.issue.path ?? null
  if (!canGoUnder(tree, sourcePath, parentPath)) return null
  const siblingPaths = (parent?.children ?? tree.roots).map((node) => node.issue.path).filter((path) => path !== sourcePath)
  const at = position === 'inside' ? siblingPaths.length : siblingPaths.indexOf(targetPath) + (position === 'after' ? 1 : 0)
  siblingPaths.splice(at, 0, sourcePath)
  const { file, id } = source.issue
  return {
    path: sourcePath,
    file,
    id,
    fromParentPath: source.parent?.issue.path ?? null,
    parentPath,
    parentFile: parent?.issue.file,
    parentId: parent?.issue.id,
    siblingPaths,
  }
}

/**
 * A hypothesis goes under an issue only, an issue also at the top, and
 * neither under itself. By the parents the notes name, not the ones drawn: a
 * note of a loop is drawn at the top, but moving into the loop closes it again.
 */
export function canGoUnder(tree: IssueTree, path: string, parentPath: string | null): boolean {
  const node = tree.byPath.get(path)
  if (!node) return false
  if (parentPath === null) return node.issue.type === 'question'
  const parent = tree.byPath.get(parentPath)
  return parent?.issue.type === 'question' && parent !== node && !savedAncestors(tree.byPath, parent).includes(node)
}
