import { TFile, type App } from 'obsidian'
import { GoalRepository } from '@/features/goal/GoalRepository'
import { readLinkedGoal } from '@/features/goal/EffectiveGoal'
import { goalFolderForUi, setNoteGoal } from '@/features/goal/GoalLinks'
import type { GoalTreePickerItem } from '@/features/goal/ui/GoalTreePicker'

type GoalSettings = Parameters<typeof goalFolderForUi>[0]

/**
 * The project dialog's goal field (LEV-421): the goals to choose from and the
 * project's current one. Empty while goals are off, which hides the field.
 */
export function projectGoalFieldOptions(
  app: App,
  settings: GoalSettings,
  project: TFile | null,
): { goals?: GoalTreePickerItem[]; currentGoalPath?: string | null } {
  const folder = goalFolderForUi(settings)
  if (!folder) return {}
  try {
    const goals = new GoalRepository(app, folder).list()
    const current = project
      ? readLinkedGoal(app, project.path, app.metadataCache.getFileCache(project)?.frontmatter, folder)
      : null
    return {
      goals: goals.map((goal) => ({ path: goal.file.path, name: goal.name, parentPath: goal.parent?.path ?? null })),
      currentGoalPath: current?.path ?? null,
    }
  } catch (error) {
    console.warn('[ProjectGoal] Could not list goals', error)
    return {}
  }
}

/** Links the project to the chosen goal (or none); nothing changes when it is the same. */
export async function saveProjectGoal(
  app: App,
  settings: GoalSettings,
  project: TFile,
  goalPath: string | null,
): Promise<void> {
  const folder = goalFolderForUi(settings)
  if (!folder) return
  const current = readLinkedGoal(app, project.path, app.metadataCache.getFileCache(project)?.frontmatter, folder)
  if ((current?.path ?? null) === goalPath) return
  const goal = goalPath ? app.vault.getAbstractFileByPath(goalPath) : null
  await setNoteGoal(app, project, goal instanceof TFile ? goal : null)
}
