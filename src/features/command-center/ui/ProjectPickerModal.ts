import { FuzzySuggestModal, type App } from 'obsidian'
import { t } from '@/i18n'
import type { TaskChutePluginLike } from '@/types'
import { ProjectBoardService } from '@/services/projects'
import { ProjectEditModal } from '@/features/project/instructions/ui/ProjectEditModal'
import { projectGoalFieldOptions, saveProjectGoal } from '@/features/project/instructions/projectGoalField'
import type { NavProjectInput } from '../navModel'
import type { ProjectRef } from '../projectAi'

const NEW_PROJECT = '\u0000new'

interface Choice {
  path: string
  name: string
}

/**
 * LEV-434 (C): "Which project?" for the + at the top right. The last entry,
 * "New project", opens the project edit dialog (LEV-419) — no new screen for
 * making projects — and the AI starts in the project made there.
 */
export function pickProjectForAi(
  plugin: TaskChutePluginLike,
  projects: NavProjectInput[],
): Promise<ProjectRef | null> {
  const choices: Choice[] = [
    ...projects.filter((p) => p.status !== 'done').map((p) => ({ path: p.path, name: p.name })),
    { path: NEW_PROJECT, name: t('commandCenter.newProject', 'New project') },
  ]
  // Defined here, not at load: test hosts without Obsidian's modal classes import this file too.
  class ProjectPicker extends FuzzySuggestModal<Choice> {
    private chosen: Choice | null = null
    constructor(
      app: App,
      private readonly choices: Choice[],
      private readonly done: (choice: Choice | null) => void,
    ) {
      super(app)
      this.setPlaceholder(t('commandCenter.pickProject', 'Which project?'))
    }
    getItems(): Choice[] {
      return this.choices
    }
    getItemText(item: Choice): string {
      return item.path === NEW_PROJECT ? `＋ ${item.name}` : `📁 ${item.name}`
    }
    onChooseItem(item: Choice): void {
      this.chosen = item
    }
    onClose(): void {
      // onChooseItem runs before onClose; wait a tick so the choice is in.
      window.setTimeout(() => this.done(this.chosen), 0)
    }
  }
  return new Promise((resolve) => {
    new ProjectPicker(plugin.app, choices, (choice) => {
      if (!choice) return resolve(null)
      if (choice.path !== NEW_PROJECT) return resolve({ path: choice.path, name: choice.name })
      void createProject(plugin).then(resolve)
    }).open()
  })
}

async function createProject(plugin: TaskChutePluginLike): Promise<ProjectRef | null> {
  return new Promise((resolve) => {
    let settled = false
    const modal = new ProjectEditModal({
      app: plugin.app,
      mode: 'create',
      ...projectGoalFieldOptions(plugin.app, plugin.settings, null),
      onSubmit: async (value) => {
        const item = await new ProjectBoardService(plugin).createProject({ title: value.title, status: 'in-progress' })
        await saveProjectGoal(plugin.app, plugin.settings, item.file, value.goalPath).catch(() => undefined)
        settled = true
        resolve({ path: item.path, name: item.displayTitle || item.title })
      },
    })
    const close = modal.onClose.bind(modal)
    modal.onClose = () => {
      close()
      window.setTimeout(() => {
        if (!settled) resolve(null)
      }, 0)
    }
    modal.openWithFocus()
  })
}
