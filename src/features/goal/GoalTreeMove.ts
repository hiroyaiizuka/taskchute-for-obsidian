/**
 * Where a row lands when it is dropped on another one in the goal tree
 * (LEV-426). Pure: it reads the tree as drawn and says what the drop changes.
 *
 *   before / after — beside the target, under the target's parent
 *   inside         — the target's last child
 *
 * Rows are addressed by their tree ids: a goal by its path, a project by
 * `project:<path>`, a task by `task:<path>`.
 *
 * - A goal goes beside or under another goal.
 * - A project goes beside another project, or last inside a goal; landing
 *   under another goal moves it to that goal.
 * - A task goes beside another task, inside another task (its subtask), or
 *   last inside a goal or project (a subtask no longer). Landing under
 *   another goal or project moves it there, with its subtasks: inside a
 *   project it links to the project and takes the project's goal; directly
 *   under a goal it links to the goal and leaves its project.
 */
import type { GoalTreeNode, TreeProjectNode, TreeTaskNode } from './GoalTreeModel'

export type GoalDropPosition = 'before' | 'after' | 'inside'

export interface GoalMovePlan {
  /** The new parent's path, or null for the top level. */
  parentPath: string | null
  /** The new parent's children in their new order, the moved goal included. */
  siblingPaths: string[]
}

export type TreeMovePlan =
  | ({ kind: 'goal' } & GoalMovePlan)
  | {
      kind: 'project'
      /** The goal it sits under after the drop. */
      goalPath: string
      /** Set when that goal is a new one: the goal it leaves. */
      fromGoalPath: string | null
      /** Tasks of the project that name the goal it leaves themselves, so they go with it. */
      relinkTaskPaths: string[]
      /** The goal's projects in their new order, the moved project included. */
      siblingPaths: string[]
    }
  | {
      kind: 'task'
      /** The parent task's path, or null for none. */
      parentTaskPath: string | null
      /** The task's new siblings in their new order, the moved task included. */
      siblingPaths: string[]
      /** Set when it lands under another goal or project. */
      relink?: TaskRelink
    }

/**
 * The links to write when a task lands under another goal or project, on it
 * and its subtasks. With a project: `project` set and their own `goal`
 * removed, so they take the project's. With a goal: `goal` set and
 * `project` removed.
 */
export type TaskRelink =
  | { taskPaths: string[]; projectPath: string; goalPath: null }
  | { taskPaths: string[]; projectPath: null; goalPath: string }

export function planGoalMove(
  roots: readonly GoalTreeNode[],
  sourcePath: string,
  targetPath: string,
  position: GoalDropPosition,
): GoalMovePlan | null {
  if (!canDropGoal(roots, sourcePath, targetPath)) return null
  const target = findNode(roots, targetPath)
  if (!target) return null

  if (position === 'inside') {
    const children = target.node.children.map((child) => child.goal.path).filter((path) => path !== sourcePath)
    return { parentPath: targetPath, siblingPaths: [...children, sourcePath] }
  }
  const siblings = (target.parent ? target.parent.children : roots).map((node) => node.goal.path)
  return { parentPath: target.parent?.goal.path ?? null, siblingPaths: placeBeside(siblings, sourcePath, targetPath, position) }
}

/** A goal cannot be dropped on itself or on a goal below it. */
export function canDropGoal(roots: readonly GoalTreeNode[], sourcePath: string, targetPath: string): boolean {
  if (sourcePath === targetPath) return false
  const source = findNode(roots, sourcePath)
  if (!source) return false
  return !findNode(source.node.children, targetPath)
}

export const projectTreeId = (path: string): string => `project:${path}`
export const taskTreeId = (path: string): string => `task:${path}`

/** What dropping `sourceId` at `position` on `targetId` does, or null where it may not land. */
export function planTreeMove(
  roots: readonly GoalTreeNode[],
  sourceId: string,
  targetId: string,
  position: GoalDropPosition,
): TreeMovePlan | null {
  if (sourceId === targetId) return null
  const index = indexTree(roots)
  const source = index.get(sourceId)
  const target = index.get(targetId)
  if (!source || !target) return null

  if (source.kind === 'goal') {
    if (target.kind !== 'goal') return null
    const plan = planGoalMove(roots, source.path, target.path, position)
    return plan ? { kind: 'goal', ...plan } : null
  }

  if (source.kind === 'project') {
    let goalPath: string
    let siblingPaths: string[]
    if (target.kind === 'project' && position !== 'inside') {
      goalPath = target.container
      siblingPaths = placeBeside(target.siblings, source.path, target.path, position)
    } else if (target.kind === 'goal' && position === 'inside') {
      goalPath = target.path
      siblingPaths = [...target.node.projects.map((project) => project.path).filter((path) => path !== source.path), source.path]
    } else {
      return null
    }
    const moves = goalPath !== source.container
    return {
      kind: 'project',
      goalPath,
      fromGoalPath: moves ? source.container : null,
      relinkTaskPaths: moves ? ownGoalTasks(index, source.path, source.container) : [],
      siblingPaths,
    }
  }

  if (target.kind === 'task') {
    if (isBelow(source.task, target.path)) return null
    if (position === 'inside') {
      // The saved chain too: the drawn tree leaves out a parent link that would make a loop.
      if (savedAncestors(index, target.path).has(source.path)) return null
      const subtasks = target.task.subtasks.map((task) => task.path).filter((path) => path !== source.path)
      return withRelink(index, source, drawnHome(index, target), {
        kind: 'task',
        parentTaskPath: target.path,
        siblingPaths: [...subtasks, source.path],
      })
    }
    const parent = target.parentTaskPath
    if (parent && savedAncestors(index, parent).has(source.path)) return null
    return withRelink(index, source, drawnHome(index, target), {
      kind: 'task',
      parentTaskPath: parent,
      siblingPaths: placeBeside(target.siblings, source.path, target.path, position),
    })
  }

  // Inside a goal or project: last there, and no longer a subtask.
  if (position !== 'inside') return null
  const home = target.kind === 'goal' ? target.node.tasks : target.project.tasks
  return withRelink(index, source, targetId, {
    kind: 'task',
    parentTaskPath: null,
    siblingPaths: [...home.map((task) => task.path).filter((path) => path !== source.path), source.path],
  })
}

/**
 * {@link planTreeMove} for a row let go on the tree as it was `drawn`, by the
 * notes as they are `now`. Null where a row went elsewhere, moved among its
 * siblings, or is gone, since it was drawn: the row would land where it was
 * not shown to, or the other change would be undone.
 */
export function planDrop(
  drawn: readonly GoalTreeNode[],
  now: readonly GoalTreeNode[],
  sourceId: string,
  targetId: string,
  position: GoalDropPosition,
): TreeMovePlan | null {
  const before = indexTree(drawn)
  const after = indexTree(now)
  const stayed = (id: string) => before.get(id)?.container === after.get(id)?.container
  if (!stayed(sourceId)) return null
  // Dropped inside a row, it goes wherever that one went.
  if (position !== 'inside') {
    const source = before.get(sourceId)
    const shown = before.get(targetId)
    const target = after.get(targetId)
    if (!source || !shown || !target || !stayed(targetId)) return null
    if (!isSamePlace(shown.siblings, target.siblings, source.path, target.path, position)) return null
  }
  return planTreeMove(now, sourceId, targetId, position)
}

/**
 * Whether the line drawn `position` the target still means one place among
 * its siblings. It does between the same two rows, the dragged one left out,
 * and beside a target that stayed while one other row was moved (as by the
 * drop just before). Rows that came or went meanwhile do not move the line.
 */
function isSamePlace(
  drawn: readonly string[],
  now: readonly string[],
  source: string,
  target: string,
  position: 'before' | 'after',
): boolean {
  const before = drawn.filter((path) => now.includes(path))
  const after = now.filter((path) => drawn.includes(path))
  const acrossLine = (paths: readonly string[]) => {
    const rest = paths.filter((path) => path !== source)
    return rest[rest.indexOf(target) + (position === 'before' ? -1 : 1)]
  }
  if (acrossLine(before) === acrossLine(after)) return true
  const isOnlyMoved = (moved: string) => {
    const rest = after.filter((path) => path !== moved)
    return before.filter((path) => path !== moved).every((path, index) => path === rest[index])
  }
  // Two that changed places: either may be the one that moved.
  return !isOnlyMoved(target) && before.some(isOnlyMoved)
}

type TaskEntry = Extract<IndexEntry, { kind: 'task' }>
type TaskPlan = Extract<TreeMovePlan, { kind: 'task' }>

/**
 * The goal or project a task is drawn under: its parent tasks' row, which
 * can differ from where its own links put it (`home`).
 */
function drawnHome(index: ReadonlyMap<string, IndexEntry>, entry: TaskEntry): string {
  let current: IndexEntry | undefined = entry
  const seen = new Set<string>()
  while (current?.kind === 'task' && current.parentTaskPath && !seen.has(current.path)) {
    seen.add(current.path)
    current = index.get(taskTreeId(current.parentTaskPath))
  }
  return current?.kind === 'task' ? current.container : entry.home
}

/**
 * Adds the links to write on the moved task and its subtasks whose own links
 * do not put them under `home` (a goal or project tree id), the row they are
 * drawn under after the drop. A plain reorder writes none.
 */
function withRelink(index: ReadonlyMap<string, IndexEntry>, source: TaskEntry, home: string, plan: TaskPlan): TaskPlan {
  const taskPaths = [source.path, ...subtaskPaths(source.task)].filter((path) => {
    const entry = index.get(taskTreeId(path))
    return entry?.kind === 'task' && entry.home !== home
  })
  if (taskPaths.length === 0) return plan
  const target = index.get(home)
  if (target?.kind === 'project') return { ...plan, relink: { taskPaths, projectPath: target.path, goalPath: null } }
  return { ...plan, relink: { taskPaths, projectPath: null, goalPath: home } }
}

function subtaskPaths(task: TreeTaskNode): string[] {
  return task.subtasks.flatMap((subtask) => [subtask.path, ...subtaskPaths(subtask)])
}

type IndexEntry =
  | {
      kind: 'goal'
      path: string
      node: GoalTreeNode
      /** The goal it sits under, or null at the top level. */
      container: string | null
      siblings: string[]
    }
  | {
      kind: 'project'
      path: string
      project: TreeProjectNode
      /** The tree id of the goal it sits under. */
      container: string
      siblings: string[]
    }
  | {
      kind: 'task'
      path: string
      task: TreeTaskNode
      /** The tree id of the row it sits under (goal, project or parent task). */
      container: string
      /** The tree id of the goal or project it sits under without a parent task. */
      home: string
      parentTaskPath: string | null
      siblings: string[]
    }

const indexes = new WeakMap<readonly GoalTreeNode[], Map<string, IndexEntry>>()

/** Every row by its tree id, read once per drawn tree (a drag asks on every move). */
function indexTree(roots: readonly GoalTreeNode[]): Map<string, IndexEntry> {
  const cached = indexes.get(roots)
  if (cached) return cached
  const index = new Map<string, IndexEntry>()
  const addTasks = (tasks: readonly TreeTaskNode[], container: string, parentTaskPath: string | null): void => {
    const siblings = tasks.map((task) => task.path)
    for (const task of tasks) {
      index.set(taskTreeId(task.path), {
        kind: 'task',
        path: task.path,
        task,
        container,
        home: container,
        parentTaskPath,
        siblings,
      })
      addTasks(task.subtasks, taskTreeId(task.path), task.path)
    }
  }
  const addGoals = (nodes: readonly GoalTreeNode[], container: string | null): void => {
    const siblings = nodes.map((node) => node.goal.path)
    for (const node of nodes) visit(node, container, siblings)
  }
  const visit = (node: GoalTreeNode, container: string | null, siblings: string[]): void => {
    index.set(node.goal.path, { kind: 'goal', path: node.goal.path, node, container, siblings })
    const projects = node.projects.map((project) => project.path)
    for (const project of node.projects) {
      index.set(projectTreeId(project.path), {
        kind: 'project',
        path: project.path,
        project,
        container: node.goal.path,
        siblings: projects,
      })
      addTasks(project.tasks, projectTreeId(project.path), null)
    }
    addTasks(node.tasks, node.goal.path, null)
    addGoals(node.children, node.goal.path)
  }
  addGoals(roots, null)
  // A subtask's home is where buildGoalTree would put it without a parent:
  // its project when that sits under its goal, or else its goal.
  for (const entry of index.values()) {
    if (entry.kind !== 'task' || entry.parentTaskPath === null) continue
    const goal = entry.task.goalPath ?? ''
    const project = entry.task.projectPath ? index.get(projectTreeId(entry.task.projectPath)) : undefined
    entry.home = project?.kind === 'project' && project.container === goal ? projectTreeId(project.path) : goal
  }
  indexes.set(roots, index)
  return index
}

function placeBeside(siblings: readonly string[], sourcePath: string, targetPath: string, position: GoalDropPosition): string[] {
  const rest = siblings.filter((path) => path !== sourcePath)
  rest.splice(rest.indexOf(targetPath) + (position === 'after' ? 1 : 0), 0, sourcePath)
  return rest
}

/** The tasks above `path` by their saved `parent_task`, however the tree drew them. */
function savedAncestors(index: ReadonlyMap<string, IndexEntry>, path: string): Set<string> {
  const seen = new Set<string>()
  let entry = index.get(taskTreeId(path))
  while (entry?.kind === 'task' && entry.task.parentTaskPath && !seen.has(entry.task.parentTaskPath)) {
    seen.add(entry.task.parentTaskPath)
    entry = index.get(taskTreeId(entry.task.parentTaskPath))
  }
  return seen
}

/**
 * The project's tasks whose own `goal` is the goal it leaves: left alone they
 * would stay there, out of the project. Read from every row, since a task can
 * be drawn as a subtask under another project's task. Tasks that get the goal
 * from the project follow it without a write.
 */
function ownGoalTasks(index: ReadonlyMap<string, IndexEntry>, projectPath: string, goalPath: string): string[] {
  const paths: string[] = []
  for (const entry of index.values()) {
    if (entry.kind !== 'task') continue
    const { task } = entry
    if (task.projectPath === projectPath && task.goalSource === 'task' && task.goalPath === goalPath) paths.push(task.path)
  }
  return paths
}

/** Whether `path` is one of `task`'s subtasks, at any depth. */
function isBelow(task: TreeTaskNode, path: string): boolean {
  return task.subtasks.some((subtask) => subtask.path === path || isBelow(subtask, path))
}

function findNode(
  nodes: readonly GoalTreeNode[],
  path: string,
  parent: GoalTreeNode | null = null,
): { node: GoalTreeNode; parent: GoalTreeNode | null } | null {
  for (const node of nodes) {
    if (node.goal.path === path) return { node, parent }
    const found = findNode(node.children, path, node)
    if (found) return found
  }
  return null
}
