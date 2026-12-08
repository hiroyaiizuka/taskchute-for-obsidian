import { TFile, type App } from 'obsidian'
import { GOAL_TREE_ORDER_KEY, PARENT_TASK_KEY, readOrder } from './GoalConfig'
import { readParentTaskPath } from './GoalTreeData'
import { setNoteGoal } from './GoalLinks'
import { GOAL_LINK_KEY } from './EffectiveGoal'
import type { TaskRelink } from './GoalTreeMove'
import { applyProjectLink } from '@/features/project/projectLink'

/**
 * Saves a project's or a task's drop in the goal tree: `goal_order` on each
 * sibling where it changes, and, for a task, the moved task's `parent_task`
 * (null removes it). Only the goal tree reads these keys, so the task list's
 * own order and the day's state are left as they were.
 */
export async function saveTreeArrangement(
  app: Pick<App, 'vault' | 'metadataCache' | 'fileManager'>,
  move: { movedPath: string; siblingPaths: readonly string[]; parentTaskPath?: string | null },
): Promise<void> {
  const fileAt = (path: string) => {
    const file = app.vault.getAbstractFileByPath(path)
    return file instanceof TFile ? file : null
  }
  const parent = move.parentTaskPath ? fileAt(move.parentTaskPath) : null
  if (move.parentTaskPath && !parent) throw new Error(`Parent task not found: ${move.parentTaskPath}`)

  for (const [index, path] of move.siblingPaths.entries()) {
    const file = fileAt(path)
    if (!file) continue
    const order = index + 1
    const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter
    // Unlinking clears a link that no longer resolves too, or restoring its note would nest the task again.
    const parentChanges =
      path === move.movedPath &&
      move.parentTaskPath !== undefined &&
      (move.parentTaskPath === null
        ? frontmatter?.[PARENT_TASK_KEY] !== undefined
        : readParentTaskPath(app, path, frontmatter) !== move.parentTaskPath)
    if (readOrder(frontmatter?.[GOAL_TREE_ORDER_KEY]) === order && !parentChanges) continue
    await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
      if (parentChanges) {
        if (parent) fm[PARENT_TASK_KEY] = `[[${app.metadataCache.fileToLinktext(parent, file.path, true)}]]`
        else delete fm[PARENT_TASK_KEY]
      }
      fm[GOAL_TREE_ORDER_KEY] = order
    })
  }
}

/**
 * Moves a project to another goal from the goal tree: its `goal` link, and
 * that of the tasks given (those naming the goal it leaves themselves, which
 * would otherwise stay behind). The project first, so a failure part way
 * leaves the project where it was dropped.
 */
export async function saveProjectGoal(
  app: Pick<App, 'vault' | 'metadataCache' | 'fileManager'>,
  move: { projectPath: string; goalPath: string; taskPaths: readonly string[] },
): Promise<void> {
  const goal = app.vault.getAbstractFileByPath(move.goalPath)
  const project = app.vault.getAbstractFileByPath(move.projectPath)
  if (!(goal instanceof TFile)) throw new Error(`Goal not found: ${move.goalPath}`)
  if (!(project instanceof TFile)) throw new Error(`Project not found: ${move.projectPath}`)
  await setNoteGoal(app, project, goal)
  for (const path of move.taskPaths) {
    const task = app.vault.getAbstractFileByPath(path)
    if (task instanceof TFile) await setNoteGoal(app, task, goal)
  }
}

/**
 * Moves tasks to another goal or project from the goal tree (TaskRelink):
 * with a project, `project` set and their own `goal` removed, so they take
 * the project's; with a goal, `goal` set and `project` removed.
 */
export async function saveTaskLinks(
  app: Pick<App, 'vault' | 'metadataCache' | 'fileManager'>,
  relink: TaskRelink,
): Promise<void> {
  const target = app.vault.getAbstractFileByPath(relink.projectPath ?? relink.goalPath)
  if (!(target instanceof TFile)) throw new Error(`Not found: ${relink.projectPath ?? relink.goalPath}`)
  for (const path of relink.taskPaths) {
    const task = app.vault.getAbstractFileByPath(path)
    if (!(task instanceof TFile)) continue
    // Linked from the task, as Obsidian would: a task named like its project would take a bare name.
    const link = app.metadataCache.fileToLinktext(target, task.path, true)
    await app.fileManager.processFrontMatter(task, (fm: Record<string, unknown>) => {
      if (relink.projectPath) {
        applyProjectLink(fm, link)
        delete fm[GOAL_LINK_KEY]
      } else {
        fm[GOAL_LINK_KEY] = `[[${link}]]`
        applyProjectLink(fm, null)
      }
    })
  }
}
