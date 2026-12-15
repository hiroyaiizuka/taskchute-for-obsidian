/**
 * LEV-495: "Filter" on the goal tree. Only projects and tasks are filtered;
 * goals always show, with how many rows under them are hidden.
 */
import type { GoalTreeNode, TreeProjectNode, TreeTaskNode } from './GoalTreeModel'

export type TreeItemState = 'todo' | 'in-progress' | 'done'
export type GoalTreeDueChoice = 'today' | 'not-today'
export type GoalTreeKindChoice = 'human' | 'ai'

export interface GoalTreeFilter {
  /** The states shown (projects and tasks); none chosen shows every state. Routines are not filtered by state. */
  states: TreeItemState[]
  /** "Today's list": tasks on it, not on it, or both; none chosen (or both) shows every task. */
  due: GoalTreeDueChoice[]
  /** "Whose task": human tasks, AI tasks, or both; none chosen (or both) shows every task. */
  kind: GoalTreeKindChoice[]
}

export const TREE_ITEM_STATES: readonly TreeItemState[] = ['todo', 'in-progress', 'done']
export const GOAL_TREE_DUE_CHOICES: readonly GoalTreeDueChoice[] = ['today', 'not-today']
export const GOAL_TREE_KIND_CHOICES: readonly GoalTreeKindChoice[] = ['human', 'ai']

export type GoalTreeFilterPreset = 'current' | 'in-progress' | 'today-candidates' | 'all'

export const GOAL_TREE_FILTER_PRESETS: Readonly<Record<GoalTreeFilterPreset, GoalTreeFilter>> = {
  current: { states: ['todo', 'in-progress'], due: [], kind: [] },
  'in-progress': { states: ['in-progress'], due: [], kind: [] },
  'today-candidates': { states: ['todo', 'in-progress'], due: ['not-today'], kind: [] },
  all: { states: [...TREE_ITEM_STATES], due: [], kind: [] },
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
  const due = choicesOf(raw['due'], GOAL_TREE_DUE_CHOICES, DEFAULT_GOAL_TREE_FILTER.due)
  const kind = choicesOf(raw['kind'], GOAL_TREE_KIND_CHOICES, DEFAULT_GOAL_TREE_FILTER.kind)
  return { states, due, kind }
}

/** A saved list of choices; one saved before several could be chosen is a single string ('all' is none). */
function choicesOf<T extends string>(value: unknown, choices: readonly T[], fallback: readonly T[]): T[] {
  if (value === 'all') return []
  const saved = Array.isArray(value) ? (value as unknown[]) : typeof value === 'string' ? [value] : null
  if (!saved) return [...fallback]
  const known = choices.filter((choice) => saved.includes(choice))
  return saved.length === 0 || known.length > 0 ? known : [...fallback]
}

/** The one choice that narrows the part, or null when none or every choice is on. */
function onlyChoice<T extends string>(chosen: readonly T[], choices: readonly T[]): T | null {
  const on = choices.filter((choice) => chosen.includes(choice))
  return on.length === 1 ? on[0] : null
}

export function narrowingDue(filter: GoalTreeFilter): GoalTreeDueChoice | null {
  return onlyChoice(filter.due, GOAL_TREE_DUE_CHOICES)
}

export function narrowingKind(filter: GoalTreeFilter): GoalTreeKindChoice | null {
  return onlyChoice(filter.kind, GOAL_TREE_KIND_CHOICES)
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
    GOAL_TREE_DUE_CHOICES.every((choice) => a.due.includes(choice) === b.due.includes(choice)) &&
    GOAL_TREE_KIND_CHOICES.every((choice) => a.kind.includes(choice) === b.kind.includes(choice)) &&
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
  return states + (narrowingDue(filter) ? 1 : 0) + (narrowingKind(filter) ? 1 : 0)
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
  const due = narrowingDue(filter)
  const kind = narrowingKind(filter)
  const narrowsTasks = due !== null || kind !== null
  const stateShown = (state: TreeItemState): boolean => !narrowsStates(filter) || filter.states.includes(state)
  let totalHidden = 0
  let totalItems = 0

  const taskMatches = (task: TreeTaskNode): boolean => {
    if (kind === 'human' && task.isAi) return false
    if (kind === 'ai' && !task.isAi) return false
    if (task.isRoutine) {
      // No "☀" on a routine: never a candidate to put on today.
      if (due === 'not-today') return false
      if (due === 'today') return task.isToday
      return true
    }
    if (due === 'not-today' && task.isToday) return false
    if (due === 'today' && !task.isToday) return false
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
