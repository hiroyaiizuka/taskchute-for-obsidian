import { buildGoalTree, formatSeconds, type TreeGoalInput } from '@/features/goal/GoalTreeModel'

const goal = (path: string, parentPath: string | null = null): TreeGoalInput => ({
  path,
  name: path.replace(/^Goals\//, '').replace(/\.md$/, ''),
  parentPath,
  status: 'todo',
  due: null,
})

describe('buildGoalTree', () => {
  const goals = [
    goal('Goals/Launch.md'),
    goal('Goals/Material.md', 'Goals/Launch.md'),
    goal('Goals/Students.md', 'Goals/Launch.md'),
    goal('Goals/Ads.md', 'Goals/Students.md'),
    goal('Goals/Blog.md'),
  ]
  const projects = [
    { path: 'Projects/Site.md', name: 'Site', status: 'in-progress', goalPath: 'Goals/Students.md' },
    { path: 'Projects/Video.md', name: 'Video', status: 'todo', goalPath: 'Goals/Material.md' },
  ]
  const tasks = [
    { path: 'T/form.md', name: 'Form', goalPath: 'Goals/Students.md', goalSource: 'project' as const, isToday: true },
    { path: 'T/ad.md', name: 'Ad', goalPath: 'Goals/Ads.md', goalSource: 'task' as const, isToday: false },
    { path: 'T/ep1.md', name: 'Episode 1', goalPath: 'Goals/Material.md', goalSource: 'task' as const, isToday: false },
  ]
  const seconds = new Map([
    ['T/form.md', 600],
    ['T/ad.md', 1200],
    ['T/ep1.md', 1800],
  ])

  test('nests goals by parent and adds the counts up', () => {
    const tree = buildGoalTree({ goals, projects, tasks, secondsByTask: seconds })
    expect(tree.map((node) => node.goal.name)).toEqual(['Blog', 'Launch'])
    const launch = tree[1]
    expect(launch.children.map((node) => node.goal.name)).toEqual(['Material', 'Students'])
    expect(launch.totals).toEqual({ projects: 2, tasks: 3, seconds: 3600 })
    const students = launch.children[1]
    expect(students.projects.map((project) => project.name)).toEqual(['Site'])
    expect(students.totals).toEqual({ projects: 1, tasks: 2, seconds: 1800 })
    expect(tree[0].totals).toEqual({ projects: 0, tasks: 0, seconds: 0 })
  })

  test("today's tasks come first under a goal", () => {
    const tree = buildGoalTree({
      goals: [goal('Goals/G.md')],
      projects: [],
      tasks: [
        { path: 'a', name: 'A', goalPath: 'Goals/G.md', goalSource: 'task', isToday: false },
        { path: 'b', name: 'B', goalPath: 'Goals/G.md', goalSource: 'task', isToday: true },
      ],
      secondsByTask: new Map(),
    })
    expect(tree[0].tasks.map((task) => task.name)).toEqual(['B', 'A'])
  })

  test('a missing parent or a loop makes a goal a root, and nothing hangs', () => {
    const tree = buildGoalTree({
      goals: [goal('Goals/A.md', 'Goals/B.md'), goal('Goals/B.md', 'Goals/A.md'), goal('Goals/C.md', 'Goals/Gone.md')],
      projects: [],
      tasks: [],
      secondsByTask: new Map(),
    })
    expect(tree.map((node) => node.goal.name).sort()).toEqual(['A', 'B', 'C'])
  })

  test('a hundred goals build at once', () => {
    const many = Array.from({ length: 100 }, (_, index) =>
      goal(`Goals/G${index}.md`, index === 0 ? null : `Goals/G${Math.floor((index - 1) / 3)}.md`),
    )
    const started = Date.now()
    const tree = buildGoalTree({ goals: many, projects: [], tasks: [], secondsByTask: new Map() })
    expect(Date.now() - started).toBeLessThan(200)
    expect(tree).toHaveLength(1)
  })
})

test('formatSeconds', () => {
  expect(formatSeconds(0)).toBe('0:00')
  expect(formatSeconds(65 * 60)).toBe('1:05')
  expect(formatSeconds(59)).toBe('0:00')
})
