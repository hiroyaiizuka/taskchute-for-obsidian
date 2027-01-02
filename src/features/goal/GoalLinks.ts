import { TFile, type App } from 'obsidian'
import type { TaskChuteSettings } from '@/types'
import { getGoalFolderPath, isGoalFeatureEnabled } from './GoalConfig'
import { GOAL_LINK_KEY, readLinkedGoal } from './EffectiveGoal'

/**
 * The goal folder when goal UI may show (LEV-421): the feature is on and the
 * folder is chosen. Null means "behave as before goals existed".
 */
export function goalFolderForUi(
  settings: Pick<TaskChuteSettings, 'goalFeatureEnabled' | 'goalsFolder'>,
): string | null {
  return isGoalFeatureEnabled(settings) ? getGoalFolderPath(settings) : null
}

/**
 * Every note whose own `goal` points at `goal`, wherever it is in the vault —
 * also tasks the goal tree does not show (in another folder, for example).
 * Read from Obsidian's link index (frontmatter links are in it).
 */
export function notesLinkedToGoal(
  app: Pick<App, 'vault' | 'metadataCache'>,
  goal: TFile,
  goalFolder: string,
): TFile[] {
  const notes: TFile[] = []
  for (const [sourcePath, targets] of Object.entries(app.metadataCache.resolvedLinks)) {
    if (sourcePath === goal.path || !targets[goal.path]) continue
    const note = app.vault.getAbstractFileByPath(sourcePath)
    if (!(note instanceof TFile)) continue
    const frontmatter = app.metadataCache.getFileCache(note)?.frontmatter
    if (readLinkedGoal(app, note.path, frontmatter, goalFolder)?.path === goal.path) notes.push(note)
  }
  return notes
}

/**
 * The task notes to unlink when a goal is deleted: those from the link index
 * and those the tree shows, once each, leaving out the goal's projects.
 */
export function goalNotesToUnlink(
  indexed: readonly TFile[],
  treeTaskPaths: readonly string[],
  projectPaths: ReadonlySet<string>,
): string[] {
  const paths = new Set([...indexed.map((note) => note.path), ...treeTaskPaths])
  return [...paths].filter((path) => !projectPaths.has(path))
}

/** Writes (or, with null, removes) a task's or project's `goal` link. */
export async function setNoteGoal(
  app: Pick<App, 'fileManager' | 'metadataCache'>,
  file: TFile,
  goal: TFile | null,
  check?: (fields: Record<string, unknown>) => void,
): Promise<void> {
  await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
    check?.(frontmatter)
    if (goal) {
      frontmatter[GOAL_LINK_KEY] = `[[${app.metadataCache.fileToLinktext(goal, file.path, true)}]]`
    } else {
      delete frontmatter[GOAL_LINK_KEY]
    }
  })
}

/**
 * Resolves once Obsidian has indexed `path` again (or after `timeoutMs`).
 * Right after processFrontMatter the metadata cache still holds the old
 * frontmatter, so anything drawn from it has to wait for this.
 */
export function waitForIndexed(
  app: Pick<App, 'metadataCache'>,
  path: string,
  timeoutMs = 3000,
  /** When given, a `changed` event counts only once this holds: an event for an earlier write can come first. */
  ready?: () => boolean,
): Promise<void> {
  return new Promise((resolve) => {
    const cache = app.metadataCache
    let timer = 0
    const ref = cache.on('changed', (changed) => {
      if (changed.path !== path) return
      if (ready && !ready()) return
      finish()
    })
    const finish = () => {
      cache.offref(ref)
      window.clearTimeout(timer)
      resolve()
    }
    timer = window.setTimeout(finish, timeoutMs)
  })
}
