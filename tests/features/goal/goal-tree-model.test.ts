import { buildGoalTree, formatDue, type TreeGoalInput } from '@/features/goal/GoalTreeModel'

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
  test('nests goals by parent, with their own projects and tasks', () => {
    const tree = buildGoalTree({ goals, projects, tasks })
    expect(tree.map((node) => node.goal.name)).toEqual(['Blog', 'Launch'])
    const launch = tree[1]
    expect(launch.children.map((node) => node.goal.name)).toEqual(['Material', 'Students'])
    const students = launch.children[1]
    expect(students.projects.map((project) => project.name)).toEqual(['Site'])
    expect(students.tasks.map((task) => task.name)).toEqual(['Form'])
    expect(students.children[0].tasks.map((task) => task.name)).toEqual(['Ad'])
  })

  test("a task with its project under the same goal sits under that project, today's first", () => {
    const tree = buildGoalTree({
      goals: [goal('Goals/G.md'), goal('Goals/H.md')],
      projects: [{ path: 'P/Site.md', name: 'Site', status: 'todo', goalPath: 'Goals/G.md' }],
      tasks: [
        { path: 'a', name: 'A', goalPath: 'Goals/G.md', goalSource: 'project', isToday: false, projectPath: 'P/Site.md' },
        { path: 'b', name: 'B', goalPath: 'Goals/G.md', goalSource: 'task', isToday: true, projectPath: 'P/Site.md' },
        { path: 'c', name: 'C', goalPath: 'Goals/G.md', goalSource: 'task', isToday: false },
        // Its own goal is another one: it stays there, not under the project.
        { path: 'd', name: 'D', goalPath: 'Goals/H.md', goalSource: 'task', isToday: false, projectPath: 'P/Site.md' },
      ],
    })
    const [g, h] = tree
    expect(g.projects[0].tasks.map((task) => task.name)).toEqual(['B', 'A'])
    expect(g.tasks.map((task) => task.name)).toEqual(['C'])
    expect(h.tasks.map((task) => task.name)).toEqual(['D'])
  })

  test("today's tasks come first under a goal", () => {
    const tree = buildGoalTree({
      goals: [goal('Goals/G.md')],
      projects: [],
      tasks: [
        { path: 'a', name: 'A', goalPath: 'Goals/G.md', goalSource: 'task', isToday: false },
        { path: 'b', name: 'B', goalPath: 'Goals/G.md', goalSource: 'task', isToday: true },
      ],
    })
    expect(tree[0].tasks.map((task) => task.name)).toEqual(['B', 'A'])
  })

  test('a missing parent or a loop makes a goal a root, and nothing hangs', () => {
    const tree = buildGoalTree({
      goals: [goal('Goals/A.md', 'Goals/B.md'), goal('Goals/B.md', 'Goals/A.md'), goal('Goals/C.md', 'Goals/Gone.md')],
      projects: [],
      tasks: [],
    })
    expect(tree.map((node) => node.goal.name).sort()).toEqual(['A', 'B', 'C'])
  })

  test('a hundred goals build at once', () => {
    const many = Array.from({ length: 100 }, (_, index) =>
      goal(`Goals/G${index}.md`, index === 0 ? null : `Goals/G${Math.floor((index - 1) / 3)}.md`),
    )
    const started = Date.now()
    const tree = buildGoalTree({ goals: many, projects: [], tasks: [] })
    expect(Date.now() - started).toBeLessThan(200)
    expect(tree).toHaveLength(1)
  })
})

describe('formatDue', () => {
  const today = new Date(2026, 11, 1)
  test.each([
    ['2026-12-23', '12/23'],
    ['2026-01-05', '1/5'],
    ['2027-03-31', '2027/3/31'],
    ['someday', 'someday'],
  ])('%s → %s', (due, expected) => {
    expect(formatDue(due, today)).toBe(expected)
  })
})
