/**
 * LEV-495: "Filter" on the goal tree. Only projects and tasks are filtered;
 * goals always show, with how many rows under them are hidden.
 */
import type { GoalTreeNode, TreeProjectNode, TreeTaskNode } from './GoalTreeModel'

export type TreeItemState = 'todo' | 'in-progress' | 'done'
export type GoalTreeDueFilter = 'all' | 'not-today' | 'today'
export type GoalTreeKindFilter = 'all' | 'human' | 'ai'

export interface GoalTreeFilter {
  /** The states shown (projects and tasks); none chosen shows every state. Routines are not filtered by state. */
  states: TreeItemState[]
  /** "Due" (期限): tasks on today's list, or not. */
  due: GoalTreeDueFilter
  /** "Kind" (種別): human tasks or AI tasks. */
  kind: GoalTreeKindFilter
}

export const TREE_ITEM_STATES: readonly TreeItemState[] = ['todo', 'in-progress', 'done']

export type GoalTreeFilterPreset = 'current' | 'in-progress' | 'today-candidates' | 'all'

export const GOAL_TREE_FILTER_PRESETS: Readonly<Record<GoalTreeFilterPreset, GoalTreeFilter>> = {
  current: { states: ['todo', 'in-progress'], due: 'all', kind: 'all' },
  'in-progress': { states: ['in-progress'], due: 'all', kind: 'all' },
  'today-candidates': { states: ['todo', 'in-progress'], due: 'not-today', kind: 'all' },
  all: { states: [...TREE_ITEM_STATES], due: 'all', kind: 'all' },
}

/** What a tree opens with until the user picks another ("current": not done). */
export const DEFAULT_GOAL_TREE_FILTER: GoalTreeFilter = GOAL_TREE_FILTER_PRESETS.current

/** A filter read from the settings; anything unknown falls back to the default's value. */
export function normalizeGoalTreeFilter(value: unknown): GoalTreeFilter {
  const raw = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
  // An empty list is a choice (no state chosen: all show); a list of nothing known is not, and falls back.
  const saved = Array.isArray(raw['states']) ? (raw['states'] as unknown[]) : null
  const known = saved ? TREE_ITEM_STATES.filter((state) => saved.includes(state)) : []
  const states = saved && (saved.length === 0 || known.length > 0) ? known : [...DEFAULT_GOAL_TREE_FILTER.states]
  const due =
    raw['due'] === 'all' || raw['due'] === 'not-today' || raw['due'] === 'today'
      ? raw['due']
      : DEFAULT_GOAL_TREE_FILTER.due
  const kind = raw['kind'] === 'all' || raw['kind'] === 'human' || raw['kind'] === 'ai' ? raw['kind'] : DEFAULT_GOAL_TREE_FILTER.kind
  return { states, due, kind }
}

/** The preset the filter is, or null when it is a shape of its own. */
export function matchingPreset(filter: GoalTreeFilter): GoalTreeFilterPreset | null {
  for (const [name, preset] of Object.entries(GOAL_TREE_FILTER_PRESETS) as [GoalTreeFilterPreset, GoalTreeFilter][]) {
    if (sameFilter(filter, preset)) return name
  }
  return null
}

export function sameFilter(a: GoalTreeFilter, b: GoalTreeFilter): boolean {
  return (
    a.due === b.due &&
    a.kind === b.kind &&
    TREE_ITEM_STATES.every((state) => a.states.includes(state) === b.states.includes(state))
  )
}

/** Whether the state part narrows the tree: some states chosen, not every one. */
export function narrowsStates(filter: GoalTreeFilter): boolean {
  return filter.states.length > 0 && TREE_ITEM_STATES.some((state) => !filter.states.includes(state))
}

/** How many of the three parts narrow the tree (the filter icon lights when any does). */
export function activeFilterCount(filter: GoalTreeFilter): number {
  const states = narrowsStates(filter) ? 1 : 0
  return states + (filter.due !== 'all' ? 1 : 0) + (filter.kind !== 'all' ? 1 : 0)
}

export interface FilteredGoalNode extends GoalTreeNode {
  children: FilteredGoalNode[]
  /** Projects and tasks of this goal itself (not of its child goals) left out. */
  hiddenCount: number
  /** Projects and tasks of this goal itself, shown or not. */
  itemCount: number
}

export interface FilteredGoalTree {
  nodes: FilteredGoalNode[]
  /** Every project and task left out, in the whole tree. */
  hiddenCount: number
  /** Every project and task in the whole tree, shown or not. */
  itemCount: number
}

/**
 * The tree with what the filter leaves out taken away. A project left out
 * takes its tasks with it, and so does a task left out by its state (its
 * subtasks). With "due" or "kind" narrowing, a project with no task left
 * goes too, while a task that does not match stays when one of its subtasks does.
 */
export function filterGoalTree(
  tree: readonly GoalTreeNode[],
  filter: GoalTreeFilter,
  /** A task's state (the view reads it from the note and the records). */
  stateOf: (path: string) => TreeItemState,
): FilteredGoalTree {
  const narrowsTasks = filter.due !== 'all' || filter.kind !== 'all'
  const stateShown = (state: TreeItemState): boolean => !narrowsStates(filter) || filter.states.includes(state)
  let totalHidden = 0
  let totalItems = 0

  const taskMatches = (task: TreeTaskNode): boolean => {
    if (filter.kind === 'human' && task.isAi) return false
    if (filter.kind === 'ai' && !task.isAi) return false
    if (task.isRoutine) {
      // No "☀" on a routine: never a candidate to put on today.
      if (filter.due === 'not-today') return false
      if (filter.due === 'today') return task.isToday
      return true
    }
    if (filter.due === 'not-today' && task.isToday) return false
    if (filter.due === 'today' && !task.isToday) return false
    return true
  }

  /** The tasks kept, and how many (with subtasks) were left out. */
  const filterTasks = (tasks: readonly TreeTaskNode[]): { kept: TreeTaskNode[]; hidden: number } => {
    const kept: TreeTaskNode[] = []
    let hidden = 0
    for (const task of tasks) {
      if (!task.isRoutine && !stateShown(stateOf(task.path))) {
        hidden += countTasks([task])
        continue
      }
      const sub = filterTasks(task.subtasks)
      hidden += sub.hidden
      if (taskMatches(task) || sub.kept.length > 0) kept.push({ ...task, subtasks: sub.kept })
      else hidden += 1
    }
    return { kept, hidden }
  }

  const filterNode = (node: GoalTreeNode): FilteredGoalNode => {
    let hidden = 0
    const projects: TreeProjectNode[] = []
    for (const project of node.projects) {
      if (!stateShown(projectStateKey(project.status))) {
        hidden += 1 + countTasks(project.tasks)
        continue
      }
      const tasks = filterTasks(project.tasks)
      if (narrowsTasks && tasks.kept.length === 0) {
        hidden += 1 + tasks.hidden
        continue
      }
      hidden += tasks.hidden
      projects.push({ ...project, tasks: tasks.kept })
    }
    const tasks = filterTasks(node.tasks)
    hidden += tasks.hidden
    const items = node.projects.reduce((sum, project) => sum + 1 + countTasks(project.tasks), 0) + countTasks(node.tasks)
    totalHidden += hidden
    totalItems += items
    return {
      ...node,
      children: node.children.map(filterNode),
      projects,
      tasks: tasks.kept,
      hiddenCount: hidden,
      itemCount: items,
    }
  }

  const nodes = tree.map(filterNode)
  return { nodes, hiddenCount: totalHidden, itemCount: totalItems }
}

/** A project's `status` as one of the three states ("completed" is done, anything unknown not started). */
export function projectStateKey(status: string): TreeItemState {
  const normalized = status.trim().toLowerCase().replace(/[\s_]+/g, '-')
  if (normalized === 'done' || normalized === 'completed') return 'done'
  if (normalized === 'in-progress') return 'in-progress'
  return 'todo'
}

function countTasks(tasks: readonly TreeTaskNode[]): number {
  return tasks.reduce((sum, task) => sum + 1 + countTasks(task.subtasks), 0)
}
