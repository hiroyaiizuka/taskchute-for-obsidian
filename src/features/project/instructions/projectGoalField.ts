import { settleEdit } from '@/utils/changedElsewhere'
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
 *
 * With `shown` (the goal the dialog opened with), a goal that was not changed
 * in the dialog is not written, and ChangedElsewhereError is thrown when the
 * project was moved to another one meanwhile.
 */
export async function saveProjectGoal(
  app: App,
  settings: GoalSettings,
  project: TFile,
  goalPath: string | null | undefined,
  shown?: TFile | null,
): Promise<void> {
  if (goalPath === undefined) return
  const folder = goalFolderForUi(settings)
  if (!folder) return
  const current = linkedGoal(app, project, folder)?.path ?? null
  if (current === goalPath) return
  if (shown !== undefined && settleEdit({ shown: shown?.path ?? null, entered: goalPath, now: current }) === current) return
  if (goalPath === null) {
    await setNoteGoal(app, project, null)
    return
  }
  const goal = app.vault.getAbstractFileByPath(goalPath)
  if (!(goal instanceof TFile)) return
  await setNoteGoal(app, project, goal)
}

function linkedGoal(app: App, project: TFile, folder: string): TFile | null {
  return readLinkedGoal(app, project.path, app.metadataCache.getFileCache(project)?.frontmatter, folder)
}

/** Throws ChangedElsewhereError when saving `goalPath` would (see {@link saveProjectGoal}); writes nothing. */
export function assertProjectGoalAsShown(
  app: App,
  settings: GoalSettings,
  project: TFile,
  goalPath: string | null | undefined,
  shown: TFile | null,
): void {
  const folder = goalFolderForUi(settings)
  if (goalPath === undefined || !folder) return
  settleEdit({ shown: shown?.path ?? null, entered: goalPath, now: linkedGoal(app, project, folder)?.path ?? null })
}
