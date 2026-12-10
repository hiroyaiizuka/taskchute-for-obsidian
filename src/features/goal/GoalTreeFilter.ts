/**
 * LEV-495: "Filter" on the goal tree. Only projects and tasks are filtered;
 * goals always show, with how many rows under them are hidden.
 */
import type { GoalTreeNode, TreeProjectNode, TreeTaskNode } from './GoalTreeModel'

export type TreeItemState = 'todo' | 'in-progress' | 'done'
export type GoalTreeTodayFilter = 'all' | 'not-today' | 'today'
export type GoalTreeWhoFilter = 'all' | 'human' | 'ai'

export interface GoalTreeFilter {
  /** The states shown (projects and tasks). Routines are not filtered by state. */
  states: TreeItemState[]
  /** Tasks on today's list, or not. */
  today: GoalTreeTodayFilter
  /** Human tasks or AI tasks. */
  who: GoalTreeWhoFilter
}

export const TREE_ITEM_STATES: readonly TreeItemState[] = ['todo', 'in-progress', 'done']

export type GoalTreeFilterPreset = 'current' | 'in-progress' | 'today-candidates' | 'all'

export const GOAL_TREE_FILTER_PRESETS: Readonly<Record<GoalTreeFilterPreset, GoalTreeFilter>> = {
  current: { states: ['todo', 'in-progress'], today: 'all', who: 'all' },
  'in-progress': { states: ['in-progress'], today: 'all', who: 'all' },
  'today-candidates': { states: ['todo', 'in-progress'], today: 'not-today', who: 'all' },
  all: { states: [...TREE_ITEM_STATES], today: 'all', who: 'all' },
}

/** What a tree opens with until the user picks another ("current": not done). */
export const DEFAULT_GOAL_TREE_FILTER: GoalTreeFilter = GOAL_TREE_FILTER_PRESETS.current

/** A filter read from the settings; anything unknown falls back to the default's value. */
export function normalizeGoalTreeFilter(value: unknown): GoalTreeFilter {
  const raw = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
  // An empty list is a choice (only routines show); a list of nothing known is not, and falls back.
  const saved = Array.isArray(raw['states']) ? (raw['states'] as unknown[]) : null
  const known = saved ? TREE_ITEM_STATES.filter((state) => saved.includes(state)) : []
  const states = saved && (saved.length === 0 || known.length > 0) ? known : [...DEFAULT_GOAL_TREE_FILTER.states]
  const today =
    raw['today'] === 'all' || raw['today'] === 'not-today' || raw['today'] === 'today'
      ? raw['today']
      : DEFAULT_GOAL_TREE_FILTER.today
  const who = raw['who'] === 'all' || raw['who'] === 'human' || raw['who'] === 'ai' ? raw['who'] : DEFAULT_GOAL_TREE_FILTER.who
  return { states, today, who }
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
    a.today === b.today &&
    a.who === b.who &&
    TREE_ITEM_STATES.every((state) => a.states.includes(state) === b.states.includes(state))
  )
}

/** How many of the three parts narrow the tree (the number on "Filter"). */
export function activeFilterCount(filter: GoalTreeFilter): number {
  const states = TREE_ITEM_STATES.some((state) => !filter.states.includes(state)) ? 1 : 0
  return states + (filter.today !== 'all' ? 1 : 0) + (filter.who !== 'all' ? 1 : 0)
}

export interface FilteredGoalNode extends GoalTreeNode {
  children: FilteredGoalNode[]
  /** Projects and tasks of this goal itself (not of its child goals) left out. */
  hiddenCount: number
}

export interface FilteredGoalTree {
  nodes: FilteredGoalNode[]
  /** Every project and task left out, in the whole tree. */
  hiddenCount: number
}

/**
 * The tree with what the filter leaves out taken away. A project left out
 * takes its tasks with it, and so does a task left out by its state (its
 * subtasks). With "today" or "who" narrowing, a project with no task left
 * goes too, while a task that does not match stays when one of its subtasks does.
 */
export function filterGoalTree(
  tree: readonly GoalTreeNode[],
  filter: GoalTreeFilter,
  /** A task's state (the view reads it from the note and the records). */
  stateOf: (path: string) => TreeItemState,
): FilteredGoalTree {
  const narrowsTasks = filter.today !== 'all' || filter.who !== 'all'
  let total = 0

  const taskMatches = (task: TreeTaskNode): boolean => {
    if (filter.who === 'human' && task.isAi) return false
    if (filter.who === 'ai' && !task.isAi) return false
    if (task.isRoutine) {
      // No "☀" on a routine: never a candidate to put on today.
      if (filter.today === 'not-today') return false
      if (filter.today === 'today') return task.isToday
      return true
    }
    if (filter.today === 'not-today' && task.isToday) return false
    if (filter.today === 'today' && !task.isToday) return false
    return true
  }

  /** The tasks kept, and how many (with subtasks) were left out. */
  const filterTasks = (tasks: readonly TreeTaskNode[]): { kept: TreeTaskNode[]; hidden: number } => {
    const kept: TreeTaskNode[] = []
    let hidden = 0
    for (const task of tasks) {
      if (!task.isRoutine && !filter.states.includes(stateOf(task.path))) {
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
      if (!filter.states.includes(projectStateKey(project.status))) {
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
    total += hidden
    return {
      ...node,
      children: node.children.map(filterNode),
      projects,
      tasks: tasks.kept,
      hiddenCount: hidden,
    }
  }

  const nodes = tree.map(filterNode)
  return { nodes, hiddenCount: total }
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
