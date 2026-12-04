import { Notice, TFile, normalizePath, type App } from 'obsidian'
import { t } from '@/i18n'
import type { TaskChutePluginLike } from '@/types'
import { resolveTaskProjectFile } from './ProjectInstructionsProvider'
import { ProjectInstructionsStore, aiRoomsRoot } from './ProjectInstructionsStore'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { ProjectEditModal } from './ui/ProjectEditModal'
import { projectGoalFieldOptions, saveProjectGoal } from './projectGoalField'
import { ProjectRenameError, planProjectRename, renameProject } from './renameProject'
import { applyProjectLink } from '../projectLink'
import { isAiTaskLicensed } from '@/features/ai-task/availability'
import { readProjectTasks } from '@/features/goal/GoalTreeData'

type EditorPlugin = Pick<TaskChutePluginLike, 'app' | 'pathManager' | 'settings'> & {
  licenseManager?: { isActive: () => boolean }
}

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
 * Opens a project's "Edit" dialog: its name, its AI instructions (LEV-419,
 * Pro only), its goal while goals are on (LEV-421), and its tasks, each of
 * which can be renamed or taken out of the project. The project board's
 * pencil, the goal tree's "Edit" and the "Edit project AI instructions"
 * command all come here, so the dialog is the same wherever it is opened from.
 */
export async function openProjectInstructionsEditor(
  plugin: EditorPlugin,
  projectFile: TFile,
  options: { projectName?: string; onSaved?: () => void } = {},
): Promise<void> {
  const app: App = plugin.app
  const store = new ProjectInstructionsStore(app, aiRoomsRoot(plugin.pathManager))
  // Without Pro there is no field, so the AGENTS.md is neither shown nor written.
  let instructions: string | undefined
  if (isAiTaskLicensed(plugin)) {
    instructions = ''
    try {
      instructions = await store.read(projectFile)
    } catch (error) {
      console.error('[ProjectInstructions] Failed to read project instructions', error)
    }
  }
  const currentName = options.projectName ?? projectDisplayName(plugin, projectFile)
  new ProjectEditModal({
    app,
    mode: 'edit',
    projectName: currentName,
    instructions,
    tasks: readProjectTasks(app, plugin.pathManager, projectFile.path, new Date()),
    ...projectGoalFieldOptions(app, plugin.settings, projectFile),
    onSubmit: async ({ title, instructions: next, goalPath, renamedTasks, removedTaskPaths }) => {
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
      const taskRenames = planTaskRenames(app, renamedTasks)
      let note: TFile | null
      try {
        note = next === null ? store.findNote(projectFile) : await store.save(projectFile, next)
        await saveProjectGoal(app, plugin.settings, projectFile, goalPath)
      } catch (error) {
        console.error('[ProjectInstructions] Failed to save project instructions', error)
        new Notice(t('projectInstructions.saveFailed', 'Could not save the AI instructions.'))
        throw error
      }
      try {
        await saveTaskChanges(app, taskRenames, removedTaskPaths)
      } catch (error) {
        console.error('[ProjectInstructions] Failed to change the tasks', error)
        new Notice(t('projectInstructions.tasksFailed', 'Saved the project, but could not change all of its tasks.'))
        options.onSaved?.()
        throw error
      }
      // Renamed last, then the AI room is given the new name too.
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

/**
 * Where each renamed task's note goes. A task is renamed like a project
 * note (no prefix): the note itself, and its `title` when it has one, so
 * TaskChute follows it as it does any rename. Throws, after saying which,
 * when a name is empty or taken, before anything is saved.
 */
export function planTaskRenames(app: App, renamed: readonly { path: string; name: string }[]): { file: TFile; target: string }[] {
  const plans: { file: TFile; target: string }[] = []
  for (const { path, name } of renamed) {
    const file = app.vault.getAbstractFileByPath(path)
    if (!(file instanceof TFile)) continue
    try {
      const target = planProjectRename(app, '', file, name)
      if (target) plans.push({ file, target })
    } catch (error) {
      if (error instanceof ProjectRenameError) {
        new Notice(
          error.reason === 'taken'
            ? t('projectInstructions.taskRenameTaken', 'A note named "{name}" already exists.', { name })
            : t('projectInstructions.taskRenameEmpty', 'That name cannot be used for a task note.'),
        )
      }
      throw error
    }
  }
  return plans
}

/** Takes tasks out of the project (their notes stay), then renames the others. */
export async function saveTaskChanges(
  app: App,
  renames: readonly { file: TFile; target: string }[],
  removedPaths: readonly string[],
): Promise<void> {
  for (const path of removedPaths) {
    const file = app.vault.getAbstractFileByPath(path)
    if (!(file instanceof TFile)) continue
    await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) =>
      applyProjectLink(frontmatter, null),
    )
  }
  for (const { file, target } of renames) await renameProject(app, file, target)
}
