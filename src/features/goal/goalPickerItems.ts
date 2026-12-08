import type { App } from 'obsidian'
import { GoalRepository } from './GoalRepository'
import { goalFolderForUi } from './GoalLinks'

/** A goal a form can offer: its note, name and parent. */
export interface GoalPickerItem {
  path: string
  name: string
  /** The parent goal's path, or null for a top-level goal. */
  parentPath: string | null
}

/**
 * The goals a form can offer (LEV-421), as the goal picker takes them; null
 * while goals are off or cannot be listed, which hides the form's goal field.
 */
export function listGoalPickerItems(
  app: App,
  settings: Parameters<typeof goalFolderForUi>[0],
): GoalPickerItem[] | null {
  const folder = goalFolderForUi(settings)
  if (!folder) return null
  try {
    return new GoalRepository(app, folder)
      .list()
      .map((goal) => ({ path: goal.file.path, name: goal.name, parentPath: goal.parent?.path ?? null }))
  } catch (error) {
    console.warn('[Goals] Could not list goals', error)
    return null
  }
}
