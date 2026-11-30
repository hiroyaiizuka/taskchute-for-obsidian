/**
 * The goal tree (LEV-426), built from already-read inputs so it stays a pure
 * function: goals nested by their parent, each with the projects and tasks
 * linked to it, and counts that add up the goals below.
 *
 * Tasks are counted under their effective goal (LEV-421): their own goal, or
 * else their project's.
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
}

export interface GoalTreeNode {
  goal: TreeGoalInput
  children: GoalTreeNode[]
  projects: TreeProjectInput[]
  tasks: TreeTaskInput[]
  /** Including every goal below this one. */
  totals: { projects: number; tasks: number; seconds: number }
}

export function buildGoalTree(input: {
  goals: readonly TreeGoalInput[]
  projects: readonly TreeProjectInput[]
  tasks: readonly TreeTaskInput[]
  /** Seconds spent per task path (the period is the caller's). */
  secondsByTask: ReadonlyMap<string, number>
}): GoalTreeNode[] {
  const nodes = new Map<string, GoalTreeNode>()
  for (const goal of input.goals) {
    nodes.set(goal.path, {
      goal,
      children: [],
      projects: [],
      tasks: [],
      totals: { projects: 0, tasks: 0, seconds: 0 },
    })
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
  const total = (node: GoalTreeNode): GoalTreeNode['totals'] => {
    node.children.sort(byOrder)
    node.projects.sort((a, b) => a.name.localeCompare(b.name, 'ja'))
    node.tasks.sort((a, b) => Number(b.isToday) - Number(a.isToday) || a.name.localeCompare(b.name, 'ja'))
    const own = {
      projects: node.projects.length,
      tasks: node.tasks.length,
      seconds: node.tasks.reduce((sum, task) => sum + (input.secondsByTask.get(task.path) ?? 0), 0),
    }
    for (const child of node.children) {
      const sub = total(child)
      own.projects += sub.projects
      own.tasks += sub.tasks
      own.seconds += sub.seconds
    }
    node.totals = own
    return own
  }
  roots.sort(byOrder)
  roots.forEach(total)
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

/** "1:05" for 65 minutes; "0:00" for none. */
export function formatSeconds(seconds: number): string {
  const minutes = Math.floor(Math.max(0, seconds) / 60)
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`
}
