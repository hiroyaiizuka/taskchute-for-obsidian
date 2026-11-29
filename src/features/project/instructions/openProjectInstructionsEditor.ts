import { Notice, TFile, normalizePath, type App } from 'obsidian'
import { t } from '@/i18n'
import type { TaskChutePluginLike } from '@/types'
import { resolveTaskProjectFile } from './ProjectInstructionsProvider'
import { ProjectInstructionsStore } from './ProjectInstructionsStore'
import { ProjectEditModal } from './ui/ProjectEditModal'
import { projectGoalFieldOptions, saveProjectGoal } from './projectGoalField'

type EditorPlugin = Pick<TaskChutePluginLike, 'app' | 'pathManager' | 'settings'>

/**
 * The project a note belongs to, for editing its AI instructions (LEV-419):
 * a project note itself, or the project an instructions note points back to.
 * Null for anything else, so the command stays out of the way there.
 */
export function resolveProjectForInstructions(
  plugin: Pick<TaskChutePluginLike, 'app' | 'pathManager'>,
  file: TFile | null | undefined,
): TFile | null {
  if (!(file instanceof TFile) || file.extension !== 'md') return null
  const folder = plugin.pathManager.getProjectFolderPath()?.trim()
  if (!folder) return null
  const root = normalizePath(folder)
  if (!file.path.startsWith(`${root}/`)) return null
  const store = new ProjectInstructionsStore(plugin.app)
  if (!store.isInstructionsNote(file)) return file
  // An instructions note: edit the project it was written for.
  const frontmatter = plugin.app.metadataCache.getFileCache(file)?.frontmatter
  const project = resolveTaskProjectFile(plugin.app, file.path, frontmatter)
  return project && !store.isInstructionsNote(project) ? project : null
}

/** The name people see for a project: its title, without the configured prefix. */
export function projectDisplayName(plugin: EditorPlugin, file: TFile): string {
  const raw: unknown = plugin.app.metadataCache.getFileCache(file)?.frontmatter?.title
  const title = typeof raw === 'string' && raw.trim() ? raw.trim() : file.basename
  const prefix = plugin.settings.projectTitlePrefix ?? ''
  return prefix && title.startsWith(prefix) ? title.slice(prefix.length).trimStart() : title
}

/**
 * Opens a project's "Edit" dialog: its AI instructions (LEV-419) and, while
 * goals are on, its goal (LEV-421). The project board's pencil and the
 * "Edit project AI instructions" command both come here, so the dialog is
 * the same wherever it is opened from.
 */
export async function openProjectInstructionsEditor(
  plugin: EditorPlugin,
  projectFile: TFile,
  options: { projectName?: string; onSaved?: () => void } = {},
): Promise<void> {
  const app: App = plugin.app
  const store = new ProjectInstructionsStore(app)
  let instructions = ''
  try {
    instructions = await store.read(projectFile)
  } catch (error) {
    console.error('[ProjectInstructions] Failed to read project instructions', error)
  }
  new ProjectEditModal({
    app,
    mode: 'edit',
    projectName: options.projectName ?? projectDisplayName(plugin, projectFile),
    instructions,
    ...projectGoalFieldOptions(app, plugin.settings, projectFile),
    onSubmit: async ({ instructions: next, goalPath }) => {
      try {
        await store.save(projectFile, next)
        await saveProjectGoal(app, plugin.settings, projectFile, goalPath)
      } catch (error) {
        console.error('[ProjectInstructions] Failed to save project instructions', error)
        new Notice(t('projectInstructions.saveFailed', 'Could not save the AI instructions.'))
        throw error
      }
      new Notice(t('projectInstructions.saved', 'Saved.'), 1500)
      options.onSaved?.()
    },
  }).openWithFocus()
}
