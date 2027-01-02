/**
 * The tree of issues and hypotheses (LEV-756), built from already-read notes
 * so it stays a pure function: issues under issues, hypotheses under issues.
 */
import type { TFile } from 'obsidian'
import { compareOrder } from '@/features/goal/GoalConfig'
import type { IssueFields } from './IssueConfig'
import type { OwnLink } from './IssueLinks'
import type { RefProblem } from './IssueRefs'

type InTree<Fields> = Fields extends IssueFields
  ? Omit<Fields, 'parentLink' | 'goalLink' | 'projectLink'> & {
      file: TFile
      path: string
      /** Its mark, or null while nothing has been put under it. */
      id: string | null
      title: string
      /** The note it says it is under, whatever that is, or null. */
      parentPath: string | null
      /** Why what it says leads to no note; null when it does, or says nothing. */
      parentProblem: RefProblem | null
      /** Its own link; see `effectiveLink` for the one it has from above. */
      link: OwnLink | null
    }
  : never

export type TreeIssue = InTree<IssueFields>

/** Why a note that names a parent is at the top. */
export type ParentProblem = RefProblem | { reason: 'hypothesis' | 'loop' }

export interface IssueNode {
  issue: TreeIssue
  /** Null for a note under its parent, and for one that names none. */
  problem: ParentProblem | null
  parent: IssueNode | null
  children: IssueNode[]
}

export interface IssueTree {
  roots: IssueNode[]
  byPath: ReadonlyMap<string, IssueNode>
}

/** Siblings in their saved order, then by title. The path settles the rest, so the order read in never shows. */
export function compareIssues(
  left: Pick<TreeIssue, 'order' | 'title' | 'path'>,
  right: Pick<TreeIssue, 'order' | 'title' | 'path'>,
): number {
  return (
    compareOrder(left.order, right.order) ||
    left.title.localeCompare(right.title, 'ja') ||
    (left.path < right.path ? -1 : Number(left.path > right.path))
  )
}

/**
 * Every note is in the tree. One with no parent, or with one that cannot be
 * (not known for sure, gone, itself, a hypothesis), is a root, and so is each
 * note of a loop; what hangs from a loop stays under its parent.
 */
export function buildIssueTree(issues: readonly TreeIssue[]): IssueTree {
  const byPath = new Map<string, IssueNode>()
  for (const issue of issues) byPath.set(issue.path, { issue, problem: null, parent: null, children: [] })
  const roots: IssueNode[] = []
  for (const node of byPath.values()) {
    const above = savedAncestors(byPath, node)
    if (above.length > 0 && !above.includes(node)) {
      node.parent = above[0]
      above[0].children.push(node)
    } else {
      node.problem = problemOf(byPath, node.issue)
      roots.push(node)
    }
  }
  const sort = (nodes: IssueNode[]): void => {
    nodes.sort((left, right) => compareIssues(left.issue, right.issue))
    nodes.forEach((node) => sort(node.children))
  }
  sort(roots)
  return { roots, byPath }
}

function problemOf(byPath: IssueTree['byPath'], { parentPath, parentProblem }: TreeIssue): ParentProblem | null {
  if (parentPath === null) return parentProblem
  const parent = byPath.get(parentPath)
  if (!parent) return { reason: 'missing' }
  return { reason: parent.issue.type === 'hypothesis' ? 'hypothesis' : 'loop' }
}

/**
 * The issues above `node` by what the notes say, nearest first. In a loop
 * this comes back to `node`, where the drawn tree has no parent for it.
 */
export function savedAncestors(byPath: IssueTree['byPath'], node: IssueNode): IssueNode[] {
  const above: IssueNode[] = []
  let at: IssueNode | undefined = node
  for (;;) {
    at = at.issue.parentPath === null ? undefined : byPath.get(at.issue.parentPath)
    if (at?.issue.type !== 'question' || above.includes(at)) return above
    above.push(at)
  }
}

/** `node` and everything above it in the tree, up to its root. */
export function ancestors(node: IssueNode): IssueNode[] {
  const line: IssueNode[] = []
  for (let at: IssueNode | null = node; at; at = at.parent) line.push(at)
  return line
}

/** `node` and everything under it: what goes to the trash together. */
export function subtree(node: IssueNode): IssueNode[] {
  return [node, ...node.children.flatMap(subtree)]
}
