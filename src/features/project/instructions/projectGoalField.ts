import { TFile, type App } from 'obsidian'
import { listGoalPickerItems, type GoalPickerItem } from '@/features/goal/goalPickerItems'
import { readLinkedGoal } from '@/features/goal/EffectiveGoal'
import { goalFolderForUi, setNoteGoal } from '@/features/goal/GoalLinks'

type GoalSettings = Parameters<typeof goalFolderForUi>[0]

/**
 * The project dialog's goal field (LEV-421): the goals to choose from and the
 * project's current one. Empty while goals are off, which hides the field.
 */
export function projectGoalFieldOptions(
  app: App,
  settings: GoalSettings,
  project: TFile | null,
): { goals?: GoalPickerItem[]; currentGoalPath?: string | null } {
  const folder = goalFolderForUi(settings)
  const goals = listGoalPickerItems(app, settings)
  if (!folder || !goals) return {}
  try {
    const current = project
      ? readLinkedGoal(app, project.path, app.metadataCache.getFileCache(project)?.frontmatter, folder)
      : null
    return { goals, currentGoalPath: current?.path ?? null }
  } catch (error) {
    console.warn('[ProjectGoal] Could not read the project goal', error)
    return { goals, currentGoalPath: null }
  }
}

/**
 * Links the project to the chosen goal, or to none when `goalPath` is null.
 * `undefined` means the dialog had no goal field, so the goal is left alone.
 * A chosen goal that no longer exists (renamed or deleted while the dialog
 * was open) also leaves the link alone instead of removing it.
 */
export async function saveProjectGoal(
  app: App,
  settings: GoalSettings,
  project: TFile,
  goalPath: string | null | undefined,
  onWritten?: () => void,
  beforeWrite?: () => void,
): Promise<void> {
  if (goalPath === undefined) return
  const folder = goalFolderForUi(settings)
  if (!folder) return
  const current = readLinkedGoal(app, project.path, app.metadataCache.getFileCache(project)?.frontmatter, folder)
  if ((current?.path ?? null) === goalPath) return
  if (goalPath === null) {
    await setNoteGoal(app, project, null)
    onWritten?.()
    return
  }
  const goal = app.vault.getAbstractFileByPath(goalPath)
  if (!(goal instanceof TFile)) return
  if (beforeWrite) await setNoteGoal(app, project, goal, beforeWrite)
  else await setNoteGoal(app, project, goal)
  onWritten?.()
}
