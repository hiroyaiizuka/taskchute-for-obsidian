import { TFile, type App } from 'obsidian'
import type { TaskChuteSettings } from '@/types'
import { getGoalFolderPath, isGoalFeatureEnabled } from './GoalConfig'
import { GOAL_LINK_KEY } from './EffectiveGoal'

/**
 * The goal folder when goal UI may show (LEV-421): the feature is on and the
 * folder is chosen. Null means "behave as before goals existed".
 */
export function goalFolderForUi(
  settings: Pick<TaskChuteSettings, 'goalFeatureEnabled' | 'goalsFolder'>,
): string | null {
  return isGoalFeatureEnabled(settings) ? getGoalFolderPath(settings) : null
}

/** Writes (or, with null, removes) a task's or project's `goal` link. */
export async function setNoteGoal(
  app: Pick<App, 'fileManager' | 'metadataCache'>,
  file: TFile,
  goal: TFile | null,
): Promise<void> {
  await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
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
): Promise<void> {
  return new Promise((resolve) => {
    const cache = app.metadataCache
    let timer = 0
    const ref = cache.on('changed', (changed) => {
      if (changed.path !== path) return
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
