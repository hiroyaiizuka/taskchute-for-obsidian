/**
 * The tree of issues and hypotheses (LEV-756), built from already-read notes
 * so it stays a pure function: issues under issues, hypotheses under issues.
 */
import { compareOrder } from '@/features/goal/GoalConfig'
import type { IssueFields } from './IssueConfig'
import type { OwnLink } from './IssueLinks'

type InTree<Fields> = Fields extends IssueFields
  ? Omit<Fields, 'parentLink' | 'goalLink' | 'projectLink'> & {
      path: string
      title: string
      /** The note `parent_issue` leads to, whatever it is, or null. */
      parentPath: string | null
      /** Its own link; see `effectiveLink` for the one it has from above. */
      link: OwnLink | null
    }
  : never

export type TreeIssue = InTree<IssueFields>

export interface IssueNode {
  issue: TreeIssue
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
 * (gone, outside the folder, itself, a hypothesis), is a root, and so is each
 * note of a loop; what hangs from a loop stays under its parent.
 */
export function buildIssueTree(issues: readonly TreeIssue[]): IssueTree {
  const byPath = new Map<string, IssueNode>()
  for (const issue of issues) byPath.set(issue.path, { issue, parent: null, children: [] })
  const roots: IssueNode[] = []
  for (const node of byPath.values()) {
    const [parent] = savedAncestors(byPath, node)
    if (parent && !savedAncestors(byPath, node).includes(node)) {
      node.parent = parent
      parent.children.push(node)
    } else {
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
