import { Notice, type TFile } from 'obsidian'
import { t } from '@/i18n'
import { ProjectBoardService } from '@/services/projects'
import type { TaskChutePluginLike } from '@/types'
import { projectGoalFieldOptions, saveProjectGoal } from './instructions/projectGoalField'
import { allProjectPaths, listOpenProjects, notifyProjectOrderChange } from './openProjects'
import { ProjectEditModal } from './instructions/ui/ProjectEditModal'

/** Opens the dialog that makes a project, for a screen without the project board. */
export function openCreateProject(plugin: TaskChutePluginLike, onCreated: (project: TFile) => void): void {
  const { app, settings } = plugin
  new ProjectEditModal({
    app,
    mode: 'create',
    ...projectGoalFieldOptions(app, settings, null),
    onSubmit: async ({ title, goalPath }) => {
      let file: TFile
      try {
        ;({ file } = await new ProjectBoardService(plugin).createProject({ title, status: 'todo' }))
      } catch (error) {
        console.error('[Projects] Could not create the project', error)
        new Notice(t('projectCreate.error', 'Failed to create project'))
        throw error
      }
      if (goalPath) {
        // The project is there: creating it again would make a second one.
        await saveProjectGoal(app, settings, file, goalPath).catch((error: unknown) => {
          console.error('[Projects] Could not save the goal of the new project', error)
          new Notice(t('projectCreate.goalError', 'The project was created, but its goal could not be saved.'))
        })
      }
      try {
        const paths = listOpenProjects(app, plugin.pathManager).map((project) => project.path)
        const order = allProjectPaths(plugin.settings, paths)
        plugin.settings.projectOrder = [file.path, ...order.filter((path) => path !== file.path)]
        notifyProjectOrderChange(app)
        await plugin.saveSettings()
      } catch (error) {
        console.error('[Projects] Could not save the new project position', error)
        new Notice(t('projectScreen.orderSaveFailed', 'The project was created, but its position could not be saved.'))
      }
      onCreated(file)
    },
  }).openWithFocus()
}
