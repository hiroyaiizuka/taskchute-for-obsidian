/**
 * The goal tree (LEV-426), built from already-read inputs so it stays a pure
 * function: goals nested by their parent, each with the projects and tasks
 * linked to it.
 *
 * Tasks sit under their effective goal (LEV-421): their own goal, or else
 * their project's.
 */
import { compareGoals, compareOrder, type GoalStatus } from './GoalConfig'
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
  /** Place among its goal's projects (`goal_order`), or null. */
  order?: number | null
}

export interface TreeTaskInput {
  path: string
  name: string
  goalPath: string | null
  goalSource: EffectiveGoalSource | null
  isToday: boolean
  /** The task's own project note (`project` / `project_path`), or null. */
  projectPath?: string | null
  /** The task's `taskId`, when it has one (an AI task is started by it). */
  taskId?: string | null
  /** Whether the note is an AI task. */
  isAi?: boolean
  /** Whether the note is a routine (its day comes from the rule, so "Today" does not apply). */
  isRoutine?: boolean
  /** Place among its siblings in the goal tree (`goal_order`), or null. */
  order?: number | null
  /** The parent task's note (`parent_task`), or null. */
  parentTaskPath?: string | null
}

/** A task in the tree, with its subtasks. */
export interface TreeTaskNode extends TreeTaskInput {
  subtasks: TreeTaskNode[]
}

/** A project under its goal, with the tasks linked to it (shown when it is opened). */
export interface TreeProjectNode extends TreeProjectInput {
  tasks: TreeTaskNode[]
}

export interface GoalTreeNode {
  goal: TreeGoalInput
  children: GoalTreeNode[]
  projects: TreeProjectNode[]
  /** Tasks on the goal itself: linked to it directly, and not to one of its projects. */
  tasks: TreeTaskNode[]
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
    if (project.goalPath) nodes.get(project.goalPath)?.projects.push({ ...project, tasks: [] })
  }
  // In order already, so each goal and project keeps it.
  for (const task of nestTasks(input.tasks.filter((task) => task.goalPath && nodes.has(task.goalPath)))) {
    const node = nodes.get(task.goalPath ?? '')
    if (!node) continue
    // Under its project when that project sits under the same goal.
    const project = task.projectPath ? node.projects.find((p) => p.path === task.projectPath) : undefined
    if (project) project.tasks.push(task)
    else node.tasks.push(task)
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
    node.projects.sort(
      (a, b) => compareOrder(a.order ?? null, b.order ?? null) || a.name.localeCompare(b.name, 'ja'),
    )
    node.children.forEach(sort)
  }
  roots.sort(byOrder)
  roots.forEach(sort)
  return roots
}

/**
 * Tasks under their parent task, when it is among them and no loop comes of
 * it; the rest are the roots. Each level in the goal tree's order: `goal_order`,
 * then today's first, then by name.
 */
export function nestTasks(tasks: readonly TreeTaskInput[]): TreeTaskNode[] {
  const taskNodes = new Map<string, TreeTaskNode>()
  for (const task of tasks) taskNodes.set(task.path, { ...task, subtasks: [] })
  const roots: TreeTaskNode[] = []
  for (const task of taskNodes.values()) {
    const parent = task.parentTaskPath ? taskNodes.get(task.parentTaskPath) : undefined
    if (parent && !isTaskAncestor(task, parent, taskNodes)) parent.subtasks.push(task)
    else roots.push(task)
  }
  const byTask = (a: TreeTaskInput, b: TreeTaskInput) =>
    compareOrder(a.order ?? null, b.order ?? null) ||
    Number(b.isToday) - Number(a.isToday) ||
    a.name.localeCompare(b.name, 'ja')
  const sortTasks = (list: TreeTaskNode[]): void => {
    list.sort(byTask)
    list.forEach((task) => sortTasks(task.subtasks))
  }
  sortTasks(roots)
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

/** Whether `task` is `candidate` or one of its parent tasks (following parent paths). */
function isTaskAncestor(
  task: TreeTaskNode,
  candidate: TreeTaskNode,
  tasks: ReadonlyMap<string, TreeTaskNode>,
): boolean {
  const seen = new Set<string>()
  let current: TreeTaskNode | undefined = candidate
  while (current && !seen.has(current.path)) {
    if (current === task) return true
    seen.add(current.path)
    current = current.parentTaskPath ? tasks.get(current.parentTaskPath) : undefined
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
