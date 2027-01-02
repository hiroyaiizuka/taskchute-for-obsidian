import { ChangedElsewhereError, noticeChangedElsewhere, settleEdit } from '@/utils/changedElsewhere'
import { Modal, Notice, TFile, type App } from 'obsidian'
import { t } from '@/i18n'
import { createModalFooter } from '@/ui/components/modalFooter'
import { processFrontMatterAndWaitForCache } from '@/utils/metadataSync'
import { notifyNoteChanged, TaskNoteChanged } from '@/services/taskNoteIdentity'
import type { AiTaskAvailability } from '@/features/ai-task/availability'
import { applyTaskActionsToFrontmatter, readTaskActions, type TaskAction } from '../TaskActionsConfig'
import {
  createTaskActionsFields,
  type TaskActionsFieldsController,
} from './TaskActionsFields'

export interface TaskActionsModalOptions {
  app: App
  file: TFile
  checkNote: (fields: Record<string, unknown>) => void
  taskTitle: string
  aiAvailability: AiTaskAvailability
  taskFolderPath?: string
  /** LEV-432: set when the person has no license (on desktop). */
  proUpgrade?: { app: App; pluginId: string } | null
  onSaved: () => Promise<void> | void
}

/** The task menu's "⚡ Actions" dialog (LEV-338). */
export class TaskActionsModal extends Modal {
  private fields: TaskActionsFieldsController | null = null
  private shown: Record<'onNote' | 'onScreen', readonly TaskAction[]> = { onNote: [], onScreen: [] }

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
    const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter
    this.fields = createTaskActionsFields({
      parent: form,
      app,
      frontmatter,
      aiAvailability: this.options.aiAvailability,
      taskFolderPath: this.options.taskFolderPath,
      excludePath: file.path,
      startWithEmptyRow: true,
      proUpgrade: this.options.proUpgrade ?? null,
    })
    this.shown = { onNote: readTaskActions(frontmatter), onScreen: this.fields.getValue() }
    let saveButton: HTMLButtonElement
    createModalFooter(this.contentEl, [
      {
        text: t('taskActions.cancel', 'Cancel'),
        role: 'cancel',
        onClick: () => this.close(),
      },
      {
        text: t('taskActions.save', 'Save'),
        role: 'primary',
        ref: button => { saveButton = button },
        onClick: () => {
          void this.save(saveButton, form)
        },
      },
    ])
  }

  /**
   * Opens the dialog with the cursor in the first row. Obsidian moves focus
   * while open() runs, so focusing inside onOpen would not stick.
   */
  openWithFocus(): void {
    this.open()
    this.fields?.focus()
  }

  onClose(): void {
    this.fields = null
    this.contentEl.empty()
  }

  private async save(button: HTMLButtonElement, form: HTMLElement): Promise<void> {
    const fields = this.fields
    if (!fields) return
    const error = fields.validate()
    if (error) {
      new Notice(error)
      return
    }
    const actions = fields.getValue()
    button.disabled = true
    try {
      const { app, file, checkNote } = this.options
      if (app.vault.getAbstractFileByPath(file.path) !== file) throw new TaskNoteChanged()
      // onSaved reloads the list: let Obsidian read the note again first.
      await processFrontMatterAndWaitForCache(app, file, (frontmatter) => {
        checkNote(frontmatter)
        applyTaskActionsToFrontmatter(frontmatter, settleEdit({
          shown: this.shown.onNote,
          entered: actions,
          now: readTaskActions(frontmatter),
          edited: JSON.stringify(actions) !== JSON.stringify(this.shown.onScreen),
        }))
      })
    } catch (saveError) {
      if (notifyNoteChanged(saveError)) {
        form.createEl('p', { attr: { role: 'alert' }, text: t('taskChuteView.notices.reopenTaskSettings') })
        return
      }
      button.disabled = false
      if (saveError instanceof ChangedElsewhereError) {
        noticeChangedElsewhere()
        return
      }
      console.error('[TaskActionsModal] save failed', saveError)
      new Notice(t('taskActions.notices.saveFailed', 'Could not save the actions.'))
      return
    }
    this.close()
    await this.options.onSaved()
  }
}
