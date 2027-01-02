import type { HypothesisStatus } from './IssueConfig'
import { effectiveLink, type GoalOfProject } from './IssueLinks'
import type { IssueNode, IssueTree } from './IssueTreeModel'

export interface IssueTreeFilter {
  /** Only hypotheses with one of these; empty for all. */
  statuses: readonly HypothesisStatus[]
  /** By the goal or project a note has, its own or from above. */
  link: 'all' | 'linked' | 'unlinked'
  /** Hides answered issues, and what is under them. */
  hideAnswered: boolean
}

/** Keeps what matches and the issues above it, and counts the rest. */
export function filterIssueTree(
  tree: IssueTree,
  filter: IssueTreeFilter,
  goalOf: GoalOfProject,
): { visible: ReadonlySet<string>; hidden: number } {
  const visible = new Set<string>()
  const matches = ({ issue }: IssueNode, linked: boolean): boolean => {
    if (filter.link !== 'all' && linked !== (filter.link === 'linked')) return false
    if (filter.statuses.length === 0) return true
    return issue.type === 'hypothesis' && filter.statuses.includes(issue.status)
  }
  const walk = (node: IssueNode): boolean => {
    const { issue } = node
    if (filter.hideAnswered && issue.type === 'question' && issue.status === 'answered') return false
    const below = node.children.map(walk).includes(true)
    const shown = below || matches(node, effectiveLink(node, goalOf) !== null)
    if (shown) visible.add(issue.path)
    return shown
  }
  tree.roots.forEach(walk)
  return { visible, hidden: tree.byPath.size - visible.size }
}
