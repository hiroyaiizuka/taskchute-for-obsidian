import { buildGoalTree, type TreeGoalInput, type TreeTaskInput } from '@/features/goal/GoalTreeModel'
import {
  GOAL_TREE_FILTER_PRESETS,
  activeFilterCount,
  filterGoalTree,
  matchingPreset,
  normalizeGoalTreeFilter,
  type FilteredGoalNode,
  type GoalTreeFilter,
  type TreeItemState,
} from '@/features/goal/GoalTreeFilter'

const goal = (path: string, parentPath: string | null = null): TreeGoalInput => ({
  path,
  name: path,
  parentPath,
  status: 'todo',
  due: null,
})

const task = (path: string, goalPath: string, extra: Partial<TreeTaskInput> = {}): TreeTaskInput => ({
  path,
  name: path,
  goalPath,
  goalSource: 'task',
  isToday: false,
  ...extra,
})

const tree = buildGoalTree({
  goals: [goal('G/Launch'), goal('G/Students', 'G/Launch')],
  projects: [
    { path: 'P/Site', name: 'Site', status: 'in-progress', goalPath: 'G/Students' },
    { path: 'P/Old', name: 'Old', status: 'done', goalPath: 'G/Students' },
    { path: 'P/Empty', name: 'Empty', status: 'todo', goalPath: 'G/Launch' },
  ],
  tasks: [
    task('T/form', 'G/Students', { projectPath: 'P/Site', isToday: true }),
    task('T/copy', 'G/Students', { projectPath: 'P/Site', isAi: true }),
    task('T/shipped', 'G/Students', { projectPath: 'P/Site' }),
    task('T/archive', 'G/Students', { projectPath: 'P/Old' }),
    task('T/plan', 'G/Launch'),
    task('T/plan-sub', 'G/Launch', { parentTaskPath: 'T/plan' }),
    task('T/plan-sub-done', 'G/Launch', { parentTaskPath: 'T/plan', isToday: true }),
    task('T/routine', 'G/Launch', { isRoutine: true, isToday: true }),
  ],
})

const states: Record<string, TreeItemState> = {
  'T/form': 'in-progress',
  'T/shipped': 'done',
  'T/archive': 'done',
  'T/plan-sub-done': 'done',
  // A routine's state is never read for the filter.
  'T/routine': 'done',
}
const stateOf = (path: string): TreeItemState => states[path] ?? 'todo'

/** Every row left, as `name(hidden)` for goals and plain names for the rest. */
function rows(nodes: readonly FilteredGoalNode[]): string[] {
  const tasks = (list: readonly { name: string; subtasks: readonly unknown[] }[]): string[] =>
    list.flatMap((t) => [t.name, ...tasks(t.subtasks as { name: string; subtasks: unknown[] }[])])
  return nodes.flatMap((node) => [
    `${node.goal.name}(${node.hiddenCount})`,
    ...rows(node.children),
    ...node.projects.flatMap((p) => [p.name, ...tasks(p.tasks)]),
    ...tasks(node.tasks),
  ])
}

const run = (filter: GoalTreeFilter) => filterGoalTree(tree, filter, stateOf)

describe('filterGoalTree', () => {
  test('"Current" leaves out what is done; goals stay and count what they hide', () => {
    const result = run(GOAL_TREE_FILTER_PRESETS.current)
    expect(rows(result.nodes)).toEqual([
      'G/Launch(1)',
      'G/Students(3)',
      'Site',
      'T/form',
      'T/copy',
      'Empty',
      'T/routine',
      'T/plan',
      'T/plan-sub',
    ])
    expect(result.hiddenCount).toBe(4)
    // Shown or not, every project and task counts: "{shown}/{all}".
    expect(result.itemCount).toBe(run(GOAL_TREE_FILTER_PRESETS.all).itemCount)
  })

  test('"All" shows the tree as it was', () => {
    const result = run(GOAL_TREE_FILTER_PRESETS.all)
    expect(result.hiddenCount).toBe(0)
    expect(rows(result.nodes)).toHaveLength(13)
    // The rows less the goals.
    expect(result.itemCount).toBe(rows(result.nodes).filter((row) => !row.includes('(')).length)
  })

  test('no state chosen ("Clear all") filters no state', () => {
    const cleared = { states: [], due: [], kind: [] }
    expect(run({ ...cleared, states: [] }).hiddenCount).toBe(0)
    expect(activeFilterCount({ ...cleared, states: [] })).toBe(0)
  })

  test('"Today candidates" leaves out today\'s tasks, routines, and projects with nothing left', () => {
    const result = run(GOAL_TREE_FILTER_PRESETS['today-candidates'])
    expect(rows(result.nodes)).toEqual(['G/Launch(3)', 'G/Students(4)', 'Site', 'T/copy', 'T/plan', 'T/plan-sub'])
  })

  test('a task that does not match stays when one of its subtasks does', () => {
    const result = run({ states: ['todo', 'in-progress', 'done'], due: ['today'], kind: [] })
    expect(rows(result.nodes)).toEqual(['G/Launch(2)', 'G/Students(4)', 'Site', 'T/form', 'T/routine', 'T/plan', 'T/plan-sub-done'])
  })

  test('"kind" picks human or AI tasks, and both is every task', () => {
    expect(rows(run({ ...GOAL_TREE_FILTER_PRESETS.current, kind: ['ai'] }).nodes)).toEqual([
      'G/Launch(5)',
      'G/Students(4)',
      'Site',
      'T/copy',
    ])
    expect(rows(run({ ...GOAL_TREE_FILTER_PRESETS.current, kind: ['human'] }).nodes)).toContain('T/form')
    const both = { ...GOAL_TREE_FILTER_PRESETS.current, kind: ['human', 'ai'] as ('human' | 'ai')[] }
    expect(rows(run(both).nodes)).toEqual(rows(run(GOAL_TREE_FILTER_PRESETS.current).nodes))
    expect(activeFilterCount(both)).toBe(1)
  })

  test('"today\'s list" with both chosen is every task', () => {
    const both = { ...GOAL_TREE_FILTER_PRESETS.current, due: ['today', 'not-today'] as ('today' | 'not-today')[] }
    expect(rows(run(both).nodes)).toEqual(rows(run(GOAL_TREE_FILTER_PRESETS.current).nodes))
  })
})

describe('the filter itself', () => {
  test('anything unknown in the settings falls back to "Current"', () => {
    expect(normalizeGoalTreeFilter(undefined)).toEqual(GOAL_TREE_FILTER_PRESETS.current)
    expect(normalizeGoalTreeFilter({ states: ['done', 'x'], due: ['later'], kind: ['ai', 'human'] })).toEqual({
      states: ['done'],
      due: [],
      kind: ['human', 'ai'],
    })
    // Nothing known in the list falls back too; an empty list is kept as chosen.
    expect(normalizeGoalTreeFilter({ states: ['x'], due: [], kind: [] }).states).toEqual(['todo', 'in-progress'])
    expect(normalizeGoalTreeFilter({ states: [], due: [], kind: [] }).states).toEqual([])
  })

  test('reads a filter saved when only one choice could be picked', () => {
    expect(normalizeGoalTreeFilter({ states: ['todo'], due: 'not-today', kind: 'all' })).toEqual({
      states: ['todo'],
      due: ['not-today'],
      kind: [],
    })
    expect(normalizeGoalTreeFilter({ states: ['todo'], due: 'all', kind: 'ai' }).kind).toEqual(['ai'])
  })

  test('names its preset, and counts the parts that narrow', () => {
    expect(matchingPreset({ states: ['in-progress', 'todo'], due: ['not-today'], kind: [] })).toBe('today-candidates')
    expect(matchingPreset({ states: ['todo'], due: [], kind: [] })).toBeNull()
    expect(activeFilterCount(GOAL_TREE_FILTER_PRESETS.all)).toBe(0)
    expect(activeFilterCount(GOAL_TREE_FILTER_PRESETS.current)).toBe(1)
    expect(activeFilterCount(GOAL_TREE_FILTER_PRESETS['today-candidates'])).toBe(2)
  })
})
