import { Notice, type TFile } from 'obsidian'
import { t } from '@/i18n'
import { isAmbiguousFolderError } from '@/services/folderNames'
import type { TaskChutePluginLike } from '@/types'
import { createNameModal } from '@/ui/components/NameModal'
import { TaskCreationService } from '@/features/core/services/TaskCreationService'
import { formatDate } from '@/utils/date'
import { safeNoteName } from '@/utils/safeNoteName'

/** Asks for a name and makes a task for today, linked to the project (the tree's "+", the project screen). */
export function askNewProjectTask(
  plugin: TaskChutePluginLike,
  projectFile: TFile,
  projectName: string,
  /** The task was made, or could not be (told to the user already). */
  onDone: () => void,
): void {
  const modal = createNameModal({
    app: plugin.app,
    title: t('goals.tree.addTaskTitle', 'Add a task to "{name}"', { name: projectName }),
    label: t('taskChuteView.addTask.nameLabel', 'Task name:'),
    placeholder: t('taskChuteView.addTask.namePlaceholder', 'Enter task name'),
    submitText: t('taskChuteView.buttons.save', 'Save'),
    cancelText: t('common.cancel', 'Cancel'),
    closeLabel: t('common.close', 'Close'),
  })
  modal.form.addEventListener('submit', (event) => {
    event.preventDefault()
    const name = modal.input.value.trim()
    if (!name) {
      modal.input.focus()
      return
    }
    modal.close()
    void createProjectTask(plugin, projectFile, name).then(onDone)
  })
}

/** Makes a task for today, of a project when there is one. What no file name can have stays in its heading only. */
export async function createTodayTask(plugin: TaskChutePluginLike, name: string, projectFile: TFile | null): Promise<TFile> {
  if (plugin.pathManager.requireGroupFolderPath) {
    await plugin.pathManager.requireGroupFolderPath('task')
  }
  const service = new TaskCreationService(plugin)
  const basename = service.ensureUniqueBasename(safeNoteName(name) || t('taskChuteView.labels.untitledTask', 'Untitled task'))
  return service.createTaskFile(name, formatDate(new Date()), undefined, {
    basename,
    ...(projectFile ? { link: { key: 'project', note: projectFile } } : {}),
  })
}

async function createProjectTask(plugin: TaskChutePluginLike, projectFile: TFile, name: string): Promise<void> {
  try {
    await createTodayTask(plugin, name, projectFile)
  } catch (error) {
    if (isAmbiguousFolderError(error)) return
    console.error('[Project] Could not add the task', error)
    new Notice(t('goals.tree.addTaskFailed', 'Could not add the task.'))
  }
}
