import { Modal, Notice, TFile, type App } from 'obsidian'
import { t } from '@/i18n'
import { createModalFooter } from '@/ui/components/modalFooter'
import type { AiTaskAvailability } from '@/features/ai-task/availability'
import { applyTaskActionsToFrontmatter } from '../TaskActionsConfig'
import {
  createTaskActionsFields,
  type TaskActionsFieldsController,
} from './TaskActionsFields'

export interface TaskActionsModalOptions {
  app: App
  file: TFile
  taskTitle: string
  aiAvailability: AiTaskAvailability
  taskFolderPath?: string
  onSaved: () => Promise<void> | void
}

/** The task menu's "⚡ Actions" dialog (LEV-338). */
export class TaskActionsModal extends Modal {
  private fields: TaskActionsFieldsController | null = null

  constructor(private readonly options: TaskActionsModalOptions) {
    super(options.app)
  }

  onOpen(): void {
    const { app, file } = this.options
    this.contentEl.empty()
    this.modalEl.addClass('taskchute-modal', 'task-actions-modal')
    this.setTitle(
      t('taskActions.modalTitle', 'Actions for "{name}"', {
        name: this.options.taskTitle,
      }),
    )
    const form = this.contentEl.createDiv({ cls: 'task-form' })
    this.fields = createTaskActionsFields({
      parent: form,
      app,
      frontmatter: app.metadataCache.getFileCache(file)?.frontmatter,
      aiAvailability: this.options.aiAvailability,
      taskFolderPath: this.options.taskFolderPath,
      excludePath: file.path,
    })
    createModalFooter(this.contentEl, [
      {
        text: t('taskActions.cancel', 'Cancel'),
        role: 'cancel',
        onClick: () => this.close(),
      },
      {
        text: t('taskActions.save', 'Save'),
        role: 'primary',
        onClick: () => {
          void this.save()
        },
      },
    ])
  }

  onClose(): void {
    this.fields = null
    this.contentEl.empty()
  }

  private async save(): Promise<void> {
    const fields = this.fields
    if (!fields) return
    const error = fields.validate()
    if (error) {
      new Notice(error)
      return
    }
    const actions = fields.getValue()
    try {
      await this.options.app.fileManager.processFrontMatter(
        this.options.file,
        (frontmatter: Record<string, unknown>) => {
          applyTaskActionsToFrontmatter(frontmatter, actions)
        },
      )
    } catch (saveError) {
      console.error('[TaskActionsModal] save failed', saveError)
      new Notice(t('taskActions.notices.saveFailed', 'Could not save the actions.'))
      return
    }
    this.close()
    await this.options.onSaved()
  }
}
