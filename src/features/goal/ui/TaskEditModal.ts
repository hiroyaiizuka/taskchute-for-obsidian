import { Modal, type App } from 'obsidian'
import { t } from '@/i18n'
import { createModalFooter } from '@/ui/components/modalFooter'
import { goalStatusLabel } from './GoalFormModal'
import type { GoalStatus } from '../GoalConfig'
import type { TaskDateChoice } from '../taskDate'


export interface TaskEditValue {
  date: TaskDateChoice
  status: GoalStatus
}

export interface TaskEditModalOptions {
  app: App
  taskName: string
  initial: TaskEditValue
  /** Rejects to keep the dialog open (the caller reports the error). */
  onSubmit: (value: TaskEditValue) => Promise<void>
}

const STATUSES: readonly GoalStatus[] = ['todo', 'in-progress', 'done']
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/**
 * The goal tree's task ⋯ → "Edit": its day (☀ Today, no date, or a day
 * picked) and its state (not started, in progress, done). A task put on
 * today can be taken off again here. Works on mobile: DOM only.
 */
export class TaskEditModal extends Modal {
  private dateKind: TaskDateChoice['kind']
  private dateInput: HTMLInputElement | null = null
  private statusSelect: HTMLSelectElement | null = null
  private saving = false

  constructor(private readonly options: TaskEditModalOptions) {
    super(options.app)
    this.dateKind = options.initial.date.kind
  }

  onOpen(): void {
    this.contentEl.empty()
    this.modalEl.addClass('taskchute-modal', 'task-edit-modal')
    this.setTitle(t('goals.taskEdit.title', 'Edit "{name}"', { name: this.options.taskName }))
    const form = this.contentEl.createDiv({ cls: 'task-form' })

    const dateGroup = form.createDiv({ cls: 'form-group task-edit-date' })
    const dateLabel = t('goals.taskEdit.dateLabel', 'Day')
    dateGroup.createEl('label', { cls: 'form-label', text: dateLabel })
    const choices = dateGroup.createDiv({ cls: 'task-edit-date__choices', attr: { role: 'radiogroup', 'aria-label': dateLabel } })
    const buttons = new Map<TaskDateChoice['kind'], HTMLButtonElement>()
    const sync = () => {
      for (const [kind, button] of buttons) {
        button.classList.toggle('is-active', kind === this.dateKind)
        button.setAttr('aria-checked', String(kind === this.dateKind))
      }
      this.dateInput?.classList.toggle('hidden', this.dateKind !== 'date')
    }
    const choice = (kind: TaskDateChoice['kind'], text: string) => {
      const button = choices.createEl('button', {
        cls: `task-edit-date__choice task-edit-date__choice--${kind}`,
        text,
        attr: { type: 'button', role: 'radio' },
      })
      button.addEventListener('click', (event) => {
        event.preventDefault()
        this.dateKind = kind
        sync()
        if (kind === 'date') this.dateInput?.focus()
      })
      buttons.set(kind, button)
    }
    choice('today', t('goals.taskEdit.today', '☀ Today'))
    choice('none', t('goals.taskEdit.noDate', 'No date'))
    choice('date', t('goals.taskEdit.pickDate', 'Pick a date'))
    this.dateInput = dateGroup.createEl('input', {
      cls: 'form-input task-edit-date__input',
      type: 'date',
      attr: { 'aria-label': dateLabel },
    })
    const initial = this.options.initial.date
    if (initial.kind === 'date') this.dateInput.value = initial.date
    sync()

    const statusGroup = form.createDiv({ cls: 'form-group' })
    const statusLabel = t('goals.taskEdit.statusLabel', 'State')
    statusGroup.createEl('label', { cls: 'form-label', text: statusLabel })
    this.statusSelect = statusGroup.createEl('select', { cls: 'dropdown task-edit-status', attr: { 'aria-label': statusLabel } })
    for (const status of STATUSES) {
      this.statusSelect.createEl('option', { value: status, text: goalStatusLabel(status) })
    }
    this.statusSelect.value = this.options.initial.status

    createModalFooter(this.contentEl, [
      { text: t('common.cancel', 'Cancel'), role: 'cancel', onClick: () => this.close() },
      {
        text: t('goals.parent.submit', 'Save'),
        role: 'primary',
        onClick: () => {
          void this.submit()
        },
      },
    ])
  }

  onClose(): void {
    this.dateInput = null
    this.statusSelect = null
    this.contentEl.empty()
  }

  private async submit(): Promise<void> {
    if (this.saving) return
    let date: TaskDateChoice
    if (this.dateKind === 'date') {
      const value = this.dateInput?.value.trim() ?? ''
      if (!DATE_PATTERN.test(value)) {
        this.dateInput?.focus()
        return
      }
      date = { kind: 'date', date: value }
    } else {
      date = { kind: this.dateKind }
    }
    const raw = this.statusSelect?.value
    const status = STATUSES.find((value) => value === raw) ?? this.options.initial.status
    this.saving = true
    try {
      await this.options.onSubmit({ date, status })
      this.close()
    } catch {
      // The caller has already told the user what went wrong.
    } finally {
      this.saving = false
    }
  }
}
