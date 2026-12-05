/**
 * Reordering projects and tasks in the goal tree, and subtasks: the order and
 * the parent task only the goal tree reads (`goal_order`, `parent_task`).
 */
import { TFile } from 'obsidian'
import {
  buildGoalTree,
  type TreeGoalInput,
  type TreeProjectInput,
  type TreeTaskInput,
} from '@/features/goal/GoalTreeModel'
import { planTreeMove, projectTreeId, taskTreeId } from '@/features/goal/GoalTreeMove'
import { saveProjectGoal, saveTaskLinks, saveTreeArrangement } from '@/features/goal/GoalTreeArrange'
import { readParentTaskPath } from '@/features/goal/GoalTreeData'

const goal = (name: string, parent: string | null = null): TreeGoalInput => ({
  path: `Goals/${name}.md`,
  name,
  parentPath: parent ? `Goals/${parent}.md` : null,
  status: 'todo',
  due: null,
})
const project = (name: string, goalName: string, order: number | null = null): TreeProjectInput => ({
  path: `Projects/${name}.md`,
  name,
  status: 'todo',
  goalPath: `Goals/${goalName}.md`,
  order,
})
const task = (
  name: string,
  goalName: string,
  extra: Partial<TreeTaskInput> = {},
): TreeTaskInput => ({
  path: `Tasks/${name}.md`,
  name,
  goalPath: `Goals/${goalName}.md`,
  goalSource: 'task',
  isToday: false,
  ...extra,
})
const tp = (name: string) => `Tasks/${name}.md`
const pp = (name: string) => `Projects/${name}.md`

describe('buildGoalTree: order and subtasks', () => {
  test('projects and tasks follow goal_order, then today and name as before', () => {
    const [node] = buildGoalTree({
      goals: [goal('G')],
      projects: [project('A', 'G'), project('B', 'G', 2), project('C', 'G', 1)],
      tasks: [
        task('x', 'G', { isToday: true }),
        task('y', 'G', { order: 2 }),
        task('z', 'G', { order: 1 }),
        task('w', 'G'),
      ],
    })
    expect(node.projects.map((p) => p.name)).toEqual(['C', 'B', 'A'])
    expect(node.tasks.map((t) => t.name)).toEqual(['z', 'y', 'x', 'w'])
  })

  test('a task with a parent task in the tree sits under it, in order', () => {
    const [node] = buildGoalTree({
      goals: [goal('G'), goal('H')],
      projects: [project('P', 'G')],
      tasks: [
        task('parent', 'G', { projectPath: pp('P') }),
        task('b', 'G', { parentTaskPath: tp('parent'), order: 2 }),
        task('a', 'H', { parentTaskPath: tp('parent'), order: 1 }),
        task('grandchild', 'G', { parentTaskPath: tp('a') }),
      ],
    }).filter((n) => n.goal.name === 'G')
    const parent = node.projects[0].tasks[0]
    expect(parent.name).toBe('parent')
    expect(parent.subtasks.map((t) => t.name)).toEqual(['a', 'b'])
    expect(parent.subtasks[0].subtasks.map((t) => t.name)).toEqual(['grandchild'])
    expect(node.tasks).toEqual([])
  })

  test('a parent that is missing or closes a loop is ignored', () => {
    const [node] = buildGoalTree({
      goals: [goal('G')],
      projects: [],
      tasks: [
        task('a', 'G', { parentTaskPath: tp('b') }),
        task('b', 'G', { parentTaskPath: tp('a') }),
        task('c', 'G', { parentTaskPath: tp('gone') }),
      ],
    })
    expect(node.tasks.map((t) => t.name)).toEqual(['a', 'b', 'c'])
    expect(node.tasks.every((t) => t.subtasks.length === 0)).toBe(true)
  })
})

describe('planTreeMove', () => {
  // G ─ P (project) ─ p1, p2
  //   ├ Q (project)
  //   ├ t1 ─ s1 ─ s2
  //   └ t2
  // H ─ R (project), h1
  const tree = buildGoalTree({
    goals: [goal('G'), goal('H')],
    projects: [project('P', 'G', 1), project('Q', 'G', 2), project('R', 'H')],
    tasks: [
      task('p1', 'G', { projectPath: pp('P'), order: 1 }),
      task('p2', 'G', { projectPath: pp('P'), order: 2 }),
      task('t1', 'G', { order: 1 }),
      task('t2', 'G', { order: 2 }),
      task('s1', 'G', { parentTaskPath: tp('t1') }),
      task('s2', 'G', { parentTaskPath: tp('s1') }),
      task('h1', 'H'),
    ],
  })
  const plan = (source: string, target: string, position: 'before' | 'after' | 'inside') =>
    planTreeMove(tree, source, target, position)

  test('a project moves among the projects of its goal', () => {
    expect(plan(projectTreeId(pp('Q')), projectTreeId(pp('P')), 'before')).toEqual({
      kind: 'project',
      goalPath: 'Goals/G.md',
      fromGoalPath: null,
      relinkTaskPaths: [],
      siblingPaths: [pp('Q'), pp('P')],
    })
    expect(plan(projectTreeId(pp('Q')), projectTreeId(pp('P')), 'inside')).toBeNull()
    expect(plan(projectTreeId(pp('P')), taskTreeId(tp('t1')), 'before')).toBeNull()
    expect(plan(projectTreeId(pp('P')), taskTreeId(tp('t1')), 'inside')).toBeNull()
    expect(plan(projectTreeId(pp('P')), 'Goals/H.md', 'before')).toBeNull()
  })

  test('a project dropped beside a project of another goal, or inside a goal, moves to that goal', () => {
    // Its tasks name G themselves, so they go with it.
    expect(plan(projectTreeId(pp('P')), projectTreeId(pp('R')), 'after')).toEqual({
      kind: 'project',
      goalPath: 'Goals/H.md',
      fromGoalPath: 'Goals/G.md',
      relinkTaskPaths: [tp('p1'), tp('p2')],
      siblingPaths: [pp('R'), pp('P')],
    })
    expect(plan(projectTreeId(pp('Q')), 'Goals/H.md', 'inside')).toEqual({
      kind: 'project',
      goalPath: 'Goals/H.md',
      fromGoalPath: 'Goals/G.md',
      relinkTaskPaths: [],
      siblingPaths: [pp('R'), pp('Q')],
    })
    // Inside its own goal: last there, and it stays.
    expect(plan(projectTreeId(pp('P')), 'Goals/G.md', 'inside')).toEqual({
      kind: 'project',
      goalPath: 'Goals/G.md',
      fromGoalPath: null,
      relinkTaskPaths: [],
      siblingPaths: [pp('Q'), pp('P')],
    })
  })

  test('a task moves among its siblings', () => {
    expect(plan(taskTreeId(tp('t2')), taskTreeId(tp('t1')), 'before')).toEqual({
      kind: 'task',
      parentTaskPath: null,
      siblingPaths: [tp('t2'), tp('t1')],
    })
    expect(plan(taskTreeId(tp('p2')), taskTreeId(tp('p1')), 'before')).toEqual({
      kind: 'task',
      parentTaskPath: null,
      siblingPaths: [tp('p2'), tp('p1')],
    })
  })

  test('beside or inside a task of another project or goal, a task moves there with its subtasks', () => {
    // Into project P: linked to P, and takes P's goal.
    expect(plan(taskTreeId(tp('t1')), taskTreeId(tp('p1')), 'after')).toEqual({
      kind: 'task',
      parentTaskPath: null,
      siblingPaths: [tp('p1'), tp('t1'), tp('p2')],
      relink: { taskPaths: [tp('t1'), tp('s1'), tp('s2')], projectPath: pp('P'), goalPath: null },
    })
    // Directly under goal G: linked to G, out of its project.
    expect(plan(taskTreeId(tp('p2')), taskTreeId(tp('t1')), 'before')).toEqual({
      kind: 'task',
      parentTaskPath: null,
      siblingPaths: [tp('p2'), tp('t1'), tp('t2')],
      relink: { taskPaths: [tp('p2')], projectPath: null, goalPath: 'Goals/G.md' },
    })
    expect(plan(taskTreeId(tp('h1')), taskTreeId(tp('t1')), 'after')).toEqual({
      kind: 'task',
      parentTaskPath: null,
      siblingPaths: [tp('t1'), tp('h1'), tp('t2')],
      relink: { taskPaths: [tp('h1')], projectPath: null, goalPath: 'Goals/G.md' },
    })
    // Beside a subtask elsewhere: under the same parent, and where that parent belongs.
    expect(plan(taskTreeId(tp('h1')), taskTreeId(tp('s1')), 'after')).toEqual({
      kind: 'task',
      parentTaskPath: tp('t1'),
      siblingPaths: [tp('s1'), tp('h1')],
      relink: { taskPaths: [tp('h1')], projectPath: null, goalPath: 'Goals/G.md' },
    })
  })

  test('the links follow the row a task is drawn under, for each task of the moved subtree', () => {
    // x names H but is drawn under p1 (in P); y names H under t1 (in G), and its subtask z names G.
    const mixed = buildGoalTree({
      goals: [goal('G'), goal('H')],
      projects: [project('P', 'G')],
      tasks: [
        task('p1', 'G', { projectPath: pp('P') }),
        task('x', 'H', { parentTaskPath: tp('p1') }),
        task('t1', 'G', { order: 1 }),
        task('t2', 'G', { order: 2 }),
        task('y', 'H', { parentTaskPath: tp('t1') }),
        task('z', 'G', { parentTaskPath: tp('y') }),
      ],
    })
    const move = (source: string, target: string, position: 'before' | 'after' | 'inside') => {
      const planned = planTreeMove(mixed, source, target, position)
      return planned?.kind === 'task' ? planned : null
    }
    // Beside or inside x: under p1, so into P, not H.
    expect(move(taskTreeId(tp('t2')), taskTreeId(tp('x')), 'after')?.relink).toEqual({
      taskPaths: [tp('t2')],
      projectPath: pp('P'),
      goalPath: null,
    })
    expect(move(taskTreeId(tp('t2')), taskTreeId(tp('x')), 'inside')?.relink).toEqual({
      taskPaths: [tp('t2')],
      projectPath: pp('P'),
      goalPath: null,
    })
    // y already names H; z, which goes with it, is relinked.
    expect(move(taskTreeId(tp('y')), 'Goals/H.md', 'inside')?.relink).toEqual({
      taskPaths: [tp('z')],
      projectPath: null,
      goalPath: 'Goals/H.md',
    })
  })

  test('inside another goal or project, a task moves there, last', () => {
    expect(plan(taskTreeId(tp('t2')), projectTreeId(pp('Q')), 'inside')).toEqual({
      kind: 'task',
      parentTaskPath: null,
      siblingPaths: [tp('t2')],
      relink: { taskPaths: [tp('t2')], projectPath: pp('Q'), goalPath: null },
    })
    expect(plan(taskTreeId(tp('p1')), 'Goals/H.md', 'inside')).toEqual({
      kind: 'task',
      parentTaskPath: null,
      siblingPaths: [tp('h1'), tp('p1')],
      relink: { taskPaths: [tp('p1')], projectPath: null, goalPath: 'Goals/H.md' },
    })
    // Its own project: last there, no links to write.
    expect(plan(taskTreeId(tp('p1')), projectTreeId(pp('P')), 'inside')).toEqual({
      kind: 'task',
      parentTaskPath: null,
      siblingPaths: [tp('p2'), tp('p1')],
    })
    expect(plan(taskTreeId(tp('t1')), projectTreeId(pp('P')), 'before')).toBeNull()
  })

  test('dropped inside a task, a task becomes its last subtask', () => {
    expect(plan(taskTreeId(tp('t2')), taskTreeId(tp('t1')), 'inside')).toEqual({
      kind: 'task',
      parentTaskPath: tp('t1'),
      siblingPaths: [tp('s1'), tp('t2')],
    })
    // A task elsewhere also takes the parent's project.
    expect(plan(taskTreeId(tp('h1')), taskTreeId(tp('p1')), 'inside')).toEqual({
      kind: 'task',
      parentTaskPath: tp('p1'),
      siblingPaths: [tp('h1')],
      relink: { taskPaths: [tp('h1')], projectPath: pp('P'), goalPath: null },
    })
  })

  test('never inside itself or one of its subtasks', () => {
    expect(plan(taskTreeId(tp('t1')), taskTreeId(tp('t1')), 'inside')).toBeNull()
    expect(plan(taskTreeId(tp('t1')), taskTreeId(tp('s2')), 'inside')).toBeNull()
    expect(plan(taskTreeId(tp('t1')), taskTreeId(tp('s1')), 'before')).toBeNull()
  })

  test('a subtask reorders among its siblings and leaves its parent beside the tasks of its goal', () => {
    expect(plan(taskTreeId(tp('s1')), taskTreeId(tp('t2')), 'after')).toEqual({
      kind: 'task',
      parentTaskPath: null,
      siblingPaths: [tp('t1'), tp('t2'), tp('s1')],
    })
    expect(plan(taskTreeId(tp('s2')), 'Goals/G.md', 'inside')).toEqual({
      kind: 'task',
      parentTaskPath: null,
      siblingPaths: [tp('t1'), tp('t2'), tp('s2')],
    })
    // Into another goal: moved there too.
    expect(plan(taskTreeId(tp('s2')), 'Goals/H.md', 'inside')).toEqual({
      kind: 'task',
      parentTaskPath: null,
      siblingPaths: [tp('h1'), tp('s2')],
      relink: { taskPaths: [tp('s2')], projectPath: null, goalPath: 'Goals/H.md' },
    })
  })

  test('not inside a task whose saved parent chain reaches it, though the drawn tree drops that loop', () => {
    // a → b → a is a loop the tree leaves out; c → a.
    const looped = buildGoalTree({
      goals: [goal('G')],
      projects: [],
      tasks: [
        task('a', 'G', { parentTaskPath: tp('b') }),
        task('b', 'G', { parentTaskPath: tp('a') }),
        task('c', 'G', { parentTaskPath: tp('a') }),
      ],
    })
    expect(planTreeMove(looped, taskTreeId(tp('b')), taskTreeId(tp('c')), 'inside')).toBeNull()
  })

  test('goals still move only among goals', () => {
    expect(plan('Goals/H.md', 'Goals/G.md', 'inside')).toEqual({
      kind: 'goal',
      parentPath: 'Goals/G.md',
      siblingPaths: ['Goals/H.md'],
    })
    expect(plan('Goals/H.md', projectTreeId(pp('P')), 'before')).toBeNull()
    expect(plan(taskTreeId(tp('t1')), 'Goals/H.md', 'before')).toBeNull()
  })

  test('only the tasks that name the old goal themselves are relinked', () => {
    // P under G: own goal G, goal from P, a subtask of another project nested under it, and one of P's under S.
    const mixed = buildGoalTree({
      goals: [goal('G'), goal('H')],
      projects: [project('P', 'G'), project('S', 'G')],
      tasks: [
        task('own', 'G', { projectPath: pp('P') }),
        task('inherited', 'G', { projectPath: pp('P'), goalSource: 'project' }),
        task('ownSub', 'G', { projectPath: pp('P'), parentTaskPath: tp('inherited') }),
        task('elsewhere', 'G', { projectPath: pp('S'), parentTaskPath: tp('own') }),
        // A task of P drawn under a task of S.
        task('sTask', 'G', { projectPath: pp('S'), goalSource: 'project' }),
        task('underS', 'G', { projectPath: pp('P'), parentTaskPath: tp('sTask') }),
      ],
    })
    const moved = planTreeMove(mixed, projectTreeId(pp('P')), 'Goals/H.md', 'inside')
    expect(moved && moved.kind === 'project' ? [...moved.relinkTaskPaths].sort() : null).toEqual([
      tp('own'),
      tp('ownSub'),
      tp('underS'),
    ])
  })
})

describe('saveProjectGoal', () => {
  test('links the project and the given tasks to the new goal', async () => {
    const files = new Map<string, TFile>()
    const frontmatters = new Map<string, Record<string, unknown>>()
    for (const path of ['Goals/H.md', pp('P'), tp('own')]) {
      const file = Object.assign(new TFile(), { path, basename: path.replace(/^.*\//, '').replace(/\.md$/, '') })
      files.set(path, file)
      frontmatters.set(path, { goal: '[[G]]' })
    }
    const app = {
      vault: { getAbstractFileByPath: (path: string) => files.get(path) ?? null },
      metadataCache: { fileToLinktext: (file: TFile) => file.basename },
      fileManager: {
        processFrontMatter: jest.fn(async (file: TFile, edit: (fm: Record<string, unknown>) => void) => {
          const fm = { ...frontmatters.get(file.path) }
          edit(fm)
          frontmatters.set(file.path, fm)
        }),
      },
    }
    await saveProjectGoal(app as never, { projectPath: pp('P'), goalPath: 'Goals/H.md', taskPaths: [tp('own'), tp('gone')] })
    expect(frontmatters.get(pp('P'))).toEqual({ goal: '[[H]]' })
    expect(frontmatters.get(tp('own'))).toEqual({ goal: '[[H]]' })
    expect(app.fileManager.processFrontMatter).toHaveBeenCalledTimes(2)

    await expect(
      saveProjectGoal(app as never, { projectPath: pp('P'), goalPath: 'Goals/gone.md', taskPaths: [] }),
    ).rejects.toThrow('Goal not found')
  })
})

describe('saveTaskLinks', () => {
  function harness() {
    const files = new Map<string, TFile>()
    const frontmatters = new Map<string, Record<string, unknown>>()
    for (const path of ['Goals/H.md', pp('P'), tp('a'), tp('b')]) {
      const file = Object.assign(new TFile(), { path, basename: path.replace(/^.*\//, '').replace(/\.md$/, '') })
      files.set(path, file)
      frontmatters.set(path, { goal: '[[G]]', project: '[[Q]]', project_path: 'Projects/Q.md', goal_order: 3 })
    }
    const app = {
      vault: { getAbstractFileByPath: (path: string) => files.get(path) ?? null },
      metadataCache: { fileToLinktext: (file: TFile) => file.basename },
      fileManager: {
        processFrontMatter: jest.fn(async (file: TFile, edit: (fm: Record<string, unknown>) => void) => {
          const fm = { ...frontmatters.get(file.path) }
          edit(fm)
          frontmatters.set(file.path, fm)
        }),
      },
    }
    return { app, frontmatters }
  }

  test('into a project: the project set and their own goal removed', async () => {
    const { app, frontmatters } = harness()
    await saveTaskLinks(app as never, { taskPaths: [tp('a'), tp('b'), tp('gone')], projectPath: pp('P'), goalPath: null })
    expect(frontmatters.get(tp('a'))).toEqual({ project: '[[P]]', goal_order: 3 })
    expect(frontmatters.get(tp('b'))).toEqual({ project: '[[P]]', goal_order: 3 })
    // The link comes from fileToLinktext, which spells out a path where a bare name would clash.
    app.metadataCache.fileToLinktext = (file: TFile) => file.path.replace(/\.md$/, '')
    await saveTaskLinks(app as never, { taskPaths: [tp('a')], projectPath: pp('P'), goalPath: null })
    expect(frontmatters.get(tp('a'))).toEqual({ project: '[[Projects/P]]', goal_order: 3 })
  })

  test('directly under a goal: the goal set and the project removed', async () => {
    const { app, frontmatters } = harness()
    await saveTaskLinks(app as never, { taskPaths: [tp('a')], projectPath: null, goalPath: 'Goals/H.md' })
    expect(frontmatters.get(tp('a'))).toEqual({ goal: '[[H]]', goal_order: 3 })
    await expect(
      saveTaskLinks(app as never, { taskPaths: [tp('a')], projectPath: null, goalPath: 'Goals/gone.md' }),
    ).rejects.toThrow('Not found')
  })
})

describe('saveTreeArrangement', () => {
  function harness(notes: Record<string, Record<string, unknown>>) {
    const files = new Map<string, TFile>()
    const frontmatters = new Map<string, Record<string, unknown>>()
    for (const [path, fm] of Object.entries(notes)) {
      const file = new TFile()
      file.path = path
      file.basename = path.replace(/^.*\//, '').replace(/\.md$/, '')
      files.set(path, file)
      frontmatters.set(path, { ...fm })
    }
    const app = {
      vault: { getAbstractFileByPath: (path: string) => files.get(path) ?? null },
      metadataCache: {
        getFileCache: (file: TFile) => ({ frontmatter: frontmatters.get(file.path) }),
        getFirstLinkpathDest: (linkpath: string) => files.get(`Tasks/${linkpath}.md`) ?? null,
        fileToLinktext: (file: TFile) => file.basename,
      },
      fileManager: {
        processFrontMatter: jest.fn(async (file: TFile, edit: (fm: Record<string, unknown>) => void) => {
          const fm = { ...frontmatters.get(file.path) }
          edit(fm)
          frontmatters.set(file.path, fm)
        }),
      },
    }
    return { app, fm: (path: string) => frontmatters.get(path) }
  }

  test('writes goal_order only where it changes, and nothing the task list reads', async () => {
    const h = harness({
      [tp('a')]: { goal_order: 1, order: 7, target_date: '2026-12-04' },
      [tp('b')]: { goal_order: 2 },
      [tp('c')]: {},
    })
    await saveTreeArrangement(h.app as never, { movedPath: tp('c'), siblingPaths: [tp('a'), tp('c'), tp('b')] })
    expect(h.fm(tp('a'))).toEqual({ goal_order: 1, order: 7, target_date: '2026-12-04' })
    expect(h.fm(tp('c'))).toEqual({ goal_order: 2 })
    expect(h.fm(tp('b'))).toEqual({ goal_order: 3 })
    expect(h.app.fileManager.processFrontMatter).toHaveBeenCalledTimes(2)
  })

  test('links the moved task to its parent, and unlinks it again', async () => {
    const h = harness({ [tp('parent')]: {}, [tp('child')]: { goal_order: 1 } })
    await saveTreeArrangement(h.app as never, {
      movedPath: tp('child'),
      siblingPaths: [tp('child')],
      parentTaskPath: tp('parent'),
    })
    expect(h.fm(tp('child'))).toEqual({ goal_order: 1, parent_task: '[[parent]]' })

    await saveTreeArrangement(h.app as never, {
      movedPath: tp('child'),
      siblingPaths: [tp('parent'), tp('child')],
      parentTaskPath: null,
    })
    expect(h.fm(tp('child'))).toEqual({ goal_order: 2 })
    expect(h.fm(tp('parent'))).toEqual({ goal_order: 1 })
  })

  test('unlinking also clears a parent link that no longer resolves', async () => {
    const h = harness({ [tp('child')]: { goal_order: 1, parent_task: '[[gone]]' } })
    await saveTreeArrangement(h.app as never, {
      movedPath: tp('child'),
      siblingPaths: [tp('child')],
      parentTaskPath: null,
    })
    expect(h.fm(tp('child'))).toEqual({ goal_order: 1 })
  })

  test('refuses a parent task that is gone', async () => {
    const h = harness({ [tp('child')]: {} })
    await expect(
      saveTreeArrangement(h.app as never, {
        movedPath: tp('child'),
        siblingPaths: [tp('child')],
        parentTaskPath: tp('gone'),
      }),
    ).rejects.toThrow('Parent task not found')
    expect(h.app.fileManager.processFrontMatter).not.toHaveBeenCalled()
  })
})

describe('readParentTaskPath', () => {
  const parent = Object.assign(new TFile(), { path: 'Tasks/parent.md' })
  const app = {
    metadataCache: {
      getFirstLinkpathDest: (linkpath: string) => (linkpath === 'parent' ? parent : null),
    },
  }
  test('resolves the link, and ignores what is not a link to another note', () => {
    expect(readParentTaskPath(app as never, 'Tasks/child.md', { parent_task: '[[parent]]' })).toBe('Tasks/parent.md')
    expect(readParentTaskPath(app as never, 'Tasks/child.md', { parent_task: '[[gone]]' })).toBeNull()
    expect(readParentTaskPath(app as never, 'Tasks/parent.md', { parent_task: '[[parent]]' })).toBeNull()
    expect(readParentTaskPath(app as never, 'Tasks/child.md', { parent_task: 3 })).toBeNull()
    expect(readParentTaskPath(app as never, 'Tasks/child.md', undefined)).toBeNull()
  })
})
