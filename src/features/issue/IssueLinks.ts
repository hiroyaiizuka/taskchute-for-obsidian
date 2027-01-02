/**
 * What an issue or hypothesis is for: a goal or a project, its own or the one
 * of the nearest issue above. A project's goal is only in the project's note.
 */
import type { IssueTargetKind } from './IssueConfig'
import { ancestors, type IssueNode, type IssueTree } from './IssueTreeModel'

export interface OwnLink {
  kind: IssueTargetKind
  path: string
}

export type GoalOfProject = (projectPath: string) => string | null

export interface EffectiveLink {
  /** Where the note shows in the goal tree. */
  place: OwnLink
  goalPath: string | null
  /** The note the link is written in: `node` itself, or the one it has it from. */
  from: IssueNode
}

/** The project when both lead to a note. A link that leads nowhere is given as null: as if it were not there. */
export function pickOwnLink(projectPath: string | null, goalPath: string | null): OwnLink | null {
  if (projectPath !== null) return { kind: 'project', path: projectPath }
  return goalPath === null ? null : { kind: 'goal', path: goalPath }
}

/** Whether choosing `chosen` changes nothing: it is the goal the note's project is for already. */
export function isGoalOfOwnProject(own: OwnLink | null, chosen: OwnLink | null, goalOf: GoalOfProject): boolean {
  return own?.kind === 'project' && chosen?.kind === 'goal' && goalOf(own.path) === chosen.path
}

export function effectiveLink(node: IssueNode, goalOf: GoalOfProject): EffectiveLink | null {
  for (const from of ancestors(node)) {
    const place = from.issue.link
    if (place) return { place, goalPath: place.kind === 'project' ? goalOf(place.path) : place.path, from }
  }
  return null
}

/** The notes that show at one goal or project, nested as they are in the tree. */
export function forestAt(tree: IssueTree, place: OwnLink, goalOf: GoalOfProject): IssueNode[] {
  return pickForest(tree, (node) => {
    const at = effectiveLink(node, goalOf)?.place
    return at?.kind === place.kind && at.path === place.path
  })
}

/** The notes for one goal, also those of its projects, nested as they are in the tree. */
export function forestOfGoal(tree: IssueTree, goalPath: string, goalOf: GoalOfProject): IssueNode[] {
  return pickForest(tree, (node) => effectiveLink(node, goalOf)?.goalPath === goalPath)
}

function pickForest(tree: IssueTree, keep: (node: IssueNode) => boolean): IssueNode[] {
  const tops: IssueNode[] = []
  const walk = (node: IssueNode, above: IssueNode | null): void => {
    const copy: IssueNode | null = keep(node) ? { issue: node.issue, parent: above, children: [] } : null
    if (copy) (above?.children ?? tops).push(copy)
    node.children.forEach((child) => walk(child, copy))
  }
  tree.roots.forEach((root) => walk(root, null))
  return tops
}
