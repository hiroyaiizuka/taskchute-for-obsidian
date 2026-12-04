/**
 * The goal tree (LEV-426), built from already-read inputs so it stays a pure
 * function: goals nested by their parent, each with the projects and tasks
 * linked to it.
 *
 * Tasks sit under their effective goal (LEV-421): their own goal, or else
 * their project's.
 */
import { compareGoals, type GoalStatus } from './GoalConfig'
import type { EffectiveGoalSource } from './EffectiveGoal'

export interface TreeGoalInput {
  path: string
  name: string
  parentPath: string | null
  status: GoalStatus
  due: string | null
  /** Place among its siblings (`order`), or null. */
  order?: number | null
}

export interface TreeProjectInput {
  path: string
  name: string
  status: string
  goalPath: string | null
}

export interface TreeTaskInput {
  path: string
  name: string
  goalPath: string | null
  goalSource: EffectiveGoalSource | null
  isToday: boolean
  /** The task's own project note (`project` / `project_path`), or null. */
  projectPath?: string | null
}

export interface GoalTreeNode {
  goal: TreeGoalInput
  children: GoalTreeNode[]
  projects: TreeProjectInput[]
  tasks: TreeTaskInput[]
}

export function buildGoalTree(input: {
  goals: readonly TreeGoalInput[]
  projects: readonly TreeProjectInput[]
  tasks: readonly TreeTaskInput[]
}): GoalTreeNode[] {
  const nodes = new Map<string, GoalTreeNode>()
  for (const goal of input.goals) {
    nodes.set(goal.path, { goal, children: [], projects: [], tasks: [] })
  }
  for (const project of input.projects) {
    if (project.goalPath) nodes.get(project.goalPath)?.projects.push(project)
  }
  for (const task of input.tasks) {
    if (task.goalPath) nodes.get(task.goalPath)?.tasks.push(task)
  }

  // A parent that is missing, or that would close a loop, makes a goal a root.
  const roots: GoalTreeNode[] = []
  for (const node of nodes.values()) {
    const parent = node.goal.parentPath ? nodes.get(node.goal.parentPath) : undefined
    if (parent && !isAncestor(node, parent, nodes)) {
      parent.children.push(node)
    } else {
      roots.push(node)
    }
  }

  const byOrder = (a: GoalTreeNode, b: GoalTreeNode) =>
    compareGoals({ name: a.goal.name, order: a.goal.order ?? null }, { name: b.goal.name, order: b.goal.order ?? null })
  const sort = (node: GoalTreeNode): void => {
    node.children.sort(byOrder)
    node.projects.sort((a, b) => a.name.localeCompare(b.name, 'ja'))
    node.tasks.sort((a, b) => Number(b.isToday) - Number(a.isToday) || a.name.localeCompare(b.name, 'ja'))
    node.children.forEach(sort)
  }
  roots.sort(byOrder)
  roots.forEach(sort)
  return roots
}

/** Whether `node` is `candidate` or one of its ancestors (following parent paths). */
function isAncestor(
  node: GoalTreeNode,
  candidate: GoalTreeNode,
  nodes: ReadonlyMap<string, GoalTreeNode>,
): boolean {
  const seen = new Set<string>()
  let current: GoalTreeNode | undefined = candidate
  while (current && !seen.has(current.goal.path)) {
    if (current === node) return true
    seen.add(current.goal.path)
    current = current.goal.parentPath ? nodes.get(current.goal.parentPath) : undefined
  }
  return false
}

/** "12/23" within this year, "2027/3/31" for another; anything unparsable as written. */
export function formatDue(due: string, today: Date): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(due)
  if (!match) return due
  const [, year, month, day] = match
  const short = `${Number(month)}/${Number(day)}`
  return Number(year) === today.getFullYear() ? short : `${year}/${short}`
}
