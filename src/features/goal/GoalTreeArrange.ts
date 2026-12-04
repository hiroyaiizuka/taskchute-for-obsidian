import { TFile, type App } from 'obsidian'
import { GOAL_TREE_ORDER_KEY, PARENT_TASK_KEY, readOrder } from './GoalConfig'
import { readParentTaskPath } from './GoalTreeData'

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
    const parentChanges =
      path === move.movedPath &&
      move.parentTaskPath !== undefined &&
      readParentTaskPath(app, path, frontmatter) !== move.parentTaskPath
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
