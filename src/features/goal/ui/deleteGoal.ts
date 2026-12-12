import { Notice, TFile, type App } from 'obsidian'
import { t } from '@/i18n'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import { goalName } from '../GoalConfig'
import { goalNotesToUnlink, notesLinkedToGoal, setNoteGoal } from '../GoalLinks'
import { GoalRepository } from '../GoalRepository'
import type { GoalTreeNode, TreeTaskNode } from '../GoalTreeModel'
import { trashEffectText } from './trashWording'

/**
 * Asks, then runs `before` (unlinking what pointed at the note) and moves
 * the note to the trash. The dialog's first line says where the note goes.
 * True once the note is gone.
 */
export async function confirmAndTrash(
  app: App,
  options: {
    file: TFile
    name: string
    trashText: string
    effects: string[]
    before?: () => Promise<void>
    done: string
    failed: string
  },
): Promise<boolean> {
  const confirmed = await showConfirmModal(app, {
    title: t('goals.delete.title', 'Delete "{name}"?', { name: options.name }),
    message: [trashEffectText(app, options.trashText), ...options.effects].join('\n'),
    confirmText: t('goals.delete.confirm', 'Delete'),
    cancelText: t('common.cancel', 'Cancel'),
    destructive: true,
  })
  if (!confirmed) return false
  try {
    await options.before?.()
    await app.fileManager.trashFile(options.file)
    new Notice(options.done, 2000)
    return true
  } catch (error) {
    console.error('[Goals] Could not delete', options.file.path, error)
    new Notice(options.failed)
    return false
  }
}

/**
 * Deletes a goal after asking, with what it touches counted in the dialog:
 * its child goals move up to its parent, the projects and tasks linked to it
 * stay but lose the link, and its note goes to the trash (the vault's own
 * trash setting, which may delete it for good). The tree and the goal screen
 * both delete through here.
 */
export async function confirmAndDeleteGoal(
  app: App,
  options: { folder: string; tree: readonly GoalTreeNode[]; path: string },
): Promise<boolean> {
  const { folder, tree, path } = options
  const file = app.vault.getAbstractFileByPath(path)
  if (!(file instanceof TFile)) return false
  const node = findGoalNode(tree, path)
  const children = node?.children ?? []
  // Every note linked to the goal: the ones the link index finds, and the
  // tasks the tree shows (a bare `goal: Goals/…` is not in the index). Tasks
  // that get the goal from their project lose it with the project's link.
  const projectPaths = new Set((node?.projects ?? []).map((project) => project.path))
  const projects = [...projectPaths]
  const treeTaskPaths = allTasks(tree)
    .filter((task) => task.goalPath === path && task.goalSource !== 'project')
    .map((task) => task.path)
  const tasks = goalNotesToUnlink(notesLinkedToGoal(app, file, folder), treeTaskPaths, projectPaths)
  const effects: string[] = []
  if (children.length > 0) {
    effects.push(t('goals.delete.children', 'Child goals move up one level: {count}', { count: String(children.length) }))
  }
  if (projects.length + tasks.length > 0) {
    effects.push(
      t('goals.delete.links', 'Linked projects and tasks stay, only the link is removed: {projects} projects, {tasks} tasks', {
        projects: String(projects.length),
        tasks: String(tasks.length),
      }),
    )
  }
  const repository = new GoalRepository(app, folder)
  const fileAt = (notePath: string) => {
    const note = app.vault.getAbstractFileByPath(notePath)
    return note instanceof TFile ? note : null
  }
  return confirmAndTrash(app, {
    file,
    name: goalName(file.basename),
    trashText: t('goals.delete.trash', 'The goal note goes to the trash (you can restore it from there).'),
    effects,
    before: async () => {
      const parent = repository.read(file).parent
      for (const child of children) {
        const childFile = fileAt(child.goal.path)
        if (childFile) await repository.setParent(childFile, parent)
      }
      for (const notePath of [...projects, ...tasks]) {
        const linkedFile = fileAt(notePath)
        if (linkedFile) await setNoteGoal(app, linkedFile, null)
      }
    },
    done: t('goals.delete.done', 'Deleted the goal "{name}".', { name: goalName(file.basename) }),
    failed: t('goals.delete.failed', 'Could not delete the goal.'),
  })
}

/** Every task in the tree, subtasks included. */
export function allTasks(nodes: readonly GoalTreeNode[]): TreeTaskNode[] {
  const withSubtasks = (tasks: readonly TreeTaskNode[]): TreeTaskNode[] =>
    tasks.flatMap((task) => [task, ...withSubtasks(task.subtasks)])
  return nodes.flatMap((node) => [
    ...withSubtasks(node.tasks),
    ...node.projects.flatMap((project) => withSubtasks(project.tasks)),
    ...allTasks(node.children),
  ])
}

export function findGoalNode(nodes: readonly GoalTreeNode[], path: string): GoalTreeNode | null {
  for (const node of nodes) {
    if (node.goal.path === path) return node
    const found = findGoalNode(node.children, path)
    if (found) return found
  }
  return null
}
