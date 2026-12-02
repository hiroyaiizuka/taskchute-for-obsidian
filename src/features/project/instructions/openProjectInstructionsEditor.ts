import { Notice, TFile, normalizePath, type App } from 'obsidian'
import { t } from '@/i18n'
import type { TaskChutePluginLike } from '@/types'
import { resolveTaskProjectFile } from './ProjectInstructionsProvider'
import { ProjectInstructionsStore, aiRoomsRoot } from './ProjectInstructionsStore'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { ProjectEditModal } from './ui/ProjectEditModal'
import { projectGoalFieldOptions, saveProjectGoal } from './projectGoalField'
import { ProjectRenameError, planProjectRename, renameProject } from './renameProject'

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
  const store = new ProjectInstructionsStore(plugin.app, aiRoomsRoot(plugin.pathManager))
  if (store.isRoomNote(file)) {
    // A room's AGENTS.md: edit the project whose link points at it.
    return (
      listFilesInFolder(plugin.app, root, { markdownOnly: true }).find(
        (project) => store.findNote(project)?.path === file.path,
      ) ?? null
    )
  }
  if (!file.path.startsWith(`${root}/`)) return null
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
 * Opens a project's "Edit" dialog: its name, its AI instructions (LEV-419) and, while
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
  const store = new ProjectInstructionsStore(app, aiRoomsRoot(plugin.pathManager))
  let instructions = ''
  try {
    instructions = await store.read(projectFile)
  } catch (error) {
    console.error('[ProjectInstructions] Failed to read project instructions', error)
  }
  const currentName = options.projectName ?? projectDisplayName(plugin, projectFile)
  new ProjectEditModal({
    app,
    mode: 'edit',
    projectName: currentName,
    instructions,
    ...projectGoalFieldOptions(app, plugin.settings, projectFile),
    onSubmit: async ({ title, instructions: next, goalPath }) => {
      let target: string | null
      try {
        target =
          title.trim() === currentName.trim()
            ? null
            : planProjectRename(app, plugin.settings.projectTitlePrefix ?? '', projectFile, title)
      } catch (error) {
        if (error instanceof ProjectRenameError && error.reason === 'taken') {
          new Notice(t('projectInstructions.renameTaken', 'A project named "{name}" already exists.', { name: title }))
        } else if (error instanceof ProjectRenameError && error.reason === 'empty') {
          // Only characters a file name cannot carry, such as "///".
          new Notice(t('projectInstructions.renameEmpty', 'That name cannot be used for a project note.'))
        }
        throw error
      }
      let note: TFile | null
      try {
        note = await store.save(projectFile, next)
        await saveProjectGoal(app, plugin.settings, projectFile, goalPath)
      } catch (error) {
        console.error('[ProjectInstructions] Failed to save project instructions', error)
        new Notice(t('projectInstructions.saveFailed', 'Could not save the AI instructions.'))
        throw error
      }
      // Renamed last, then the instructions note is given the new name too.
      if (target) {
        try {
          const oldBasename = projectFile.basename
          await renameProject(app, projectFile, target)
          await store.followProjectRename(projectFile, oldBasename, note)
        } catch (error) {
          console.error('[ProjectInstructions] Failed to rename the project', error)
          new Notice(t('projectInstructions.renameFailed', 'Could not rename the project.'))
          throw error
        }
      }
      new Notice(t('projectInstructions.saved', 'Saved.'), 1500)
      options.onSaved?.()
    },
  }).openWithFocus()
}
