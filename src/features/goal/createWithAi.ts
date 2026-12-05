import { Platform, TFile, normalizePath, type App } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import { isAiTaskLicensed } from '@/features/ai-task/availability'
import { ProjectInstructionsStore, aiRoomsRoot } from '@/features/project/instructions/ProjectInstructionsStore'
import { t } from '@/i18n'
import { projectName } from '@/features/project/projectName'
import { goalSessionUnavailableReason, startProjectSession } from './goalSession'
import { getGoalFolderPath, isGoalFeatureEnabled } from './GoalConfig'

type CreateWithAiPlugin = Pick<TaskChutePluginLike, 'app' | 'settings' | 'manifest' | 'pathManager'> & {
  licenseManager?: { isActive: () => boolean }
  aiTaskManager?: unknown
}

/** Whether the "Create" dialogs offer "Create with AI": Pro, on the desktop. */
export function offersCreateWithAi(plugin: CreateWithAiPlugin): boolean {
  return Platform.isDesktop && isAiTaskLicensed(plugin)
}

/** The template a note made with AI starts from: the note's vault path, when it exists. */
/**
 * Why a project can't be made with AI here, or null. Its session opens in the
 * goal tree, which shows no terminal while goals are off or have no folder.
 */
export function projectSessionUnavailableReason(plugin: CreateWithAiPlugin): string | null {
  const reason = goalSessionUnavailableReason(plugin)
  if (reason) return reason
  if (!isGoalFeatureEnabled(plugin.settings)) {
    return t('goals.tree.disabled', 'Turn on the goal feature in the settings to see your goals.')
  }
  if (!getGoalFolderPath(plugin.settings)) {
    return t('goals.notices.folderUnset', 'Choose a folder for goal notes in the settings first.')
  }
  return null
}

export function aiTemplateFile(app: Pick<App, 'vault'>, path: string | null | undefined): TFile | null {
  const trimmed = path?.trim()
  if (!trimmed) return null
  const file = app.vault.getAbstractFileByPath(normalizePath(trimmed))
  return file instanceof TFile ? file : null
}

/** The template's text, or null when there is none or it cannot be read (the default shape is used then). */
export async function readAiTemplate(app: Pick<App, 'vault'>, template: TFile | null): Promise<string | null> {
  if (!template) return null
  try {
    return await app.vault.cachedRead(template)
  } catch (error) {
    console.warn('[Goals] Could not read the template', error)
    return null
  }
}

/**
 * After a project is made with AI: gives it an AI room with a minimal
 * AGENTS.md (the existing store makes it), then starts the brainstorm that
 * fills the note and the instructions in.
 */
export async function startCreatedProjectSession(
  plugin: CreateWithAiPlugin,
  project: TFile,
  options: { goal: TFile | null; template: TFile | null },
): Promise<string | null> {
  const store = new ProjectInstructionsStore(plugin.app, aiRoomsRoot(plugin.pathManager))
  let instructionsNote: TFile | null = null
  try {
    instructionsNote = store.findNote(project) ?? (await store.save(project, `# ${projectName(project.basename, plugin.app.metadataCache.getFileCache(project)?.frontmatter, plugin.settings.projectTitlePrefix ?? '')}`))
  } catch (error) {
    // The session can still write the instructions through its proposal.
    console.warn('[Goals] Could not make the AI room', error)
  }
  return startProjectSession(plugin, project, {
    mode: 'brainstorm',
    goal: options.goal,
    existingTasks: [],
    creating: true,
    templatePath: options.template?.path ?? null,
    instructionsNote,
  })
}
