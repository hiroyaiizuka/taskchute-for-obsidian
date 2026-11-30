import { Modal, Notice, type App } from 'obsidian'
import { t } from '@/i18n'
import { createModalFooter } from '@/ui/components/modalFooter'
import type { GoalNote } from '../GoalRepository'
import { GOAL_STATUSES, type GoalStatus } from '../GoalConfig'

export interface GoalFormValue {
  name: string
  /** Path of the chosen parent goal, or '' for a top-level goal. */
  parentPath: string
  due: string | null
  /** The chosen status ('edit' mode); 'todo' otherwise. */
  status: GoalStatus
}

export interface GoalFormModalOptions {
  app: App
  /**
   * 'create' asks for a name, parent and due date; 'edit' (LEV-426, the goal
   * tree's pencil) changes the parent, status and due date; 'parent' (the
   * "Change parent goal" command) changes the parent only.
   */
  mode: 'create' | 'edit' | 'parent'
  /** The goal being edited ('edit' / 'parent'): its name, for the title. */
  goalName?: string
  /** 'edit' mode: what the goal has now. */
  initialStatus?: GoalStatus
  initialDue?: string | null
  /** Only the goals this one may sit under: never itself or one below it. */
  parents: readonly GoalNote[]
  initialParentPath?: string
  /** Rejects to keep the dialog open (the caller reports the error). */
  onSubmit: (value: GoalFormValue) => Promise<void>
}

/** "Create goal", "Edit goal" and "Change parent goal". Works on mobile: DOM only. */
export class GoalFormModal extends Modal {
  private nameInput: HTMLInputElement | null = null
  private parentSelect: HTMLSelectElement | null = null
  private dueInput: HTMLInputElement | null = null
  private statusSelect: HTMLSelectElement | null = null
  private saving = false

  constructor(private readonly options: GoalFormModalOptions) {
    super(options.app)
  }

  /** Opens with the cursor in the first field (Obsidian moves focus during open()). */
  openWithFocus(): void {
    this.open()
    ;(this.nameInput ?? this.parentSelect)?.focus()
  }

  onOpen(): void {
    const { mode } = this.options
    this.contentEl.empty()
    this.modalEl.addClass('taskchute-modal', 'goal-form-modal')
    this.setTitle(
      mode === 'create'
        ? t('goals.create.title', 'Create goal')
        : mode === 'edit'
          ? t('goals.edit.title', 'Edit "{name}"', { name: this.options.goalName ?? '' })
          : t('goals.parent.title', 'Parent goal of "{name}"', { name: this.options.goalName ?? '' }),
    )
    const form = this.contentEl.createDiv({ cls: 'task-form goal-form' })

    if (mode === 'create') {
      const group = form.createDiv({ cls: 'form-group' })
      group.createEl('label', { cls: 'form-label', text: t('goals.create.nameLabel', 'Goal name') })
      this.nameInput = group.createEl('input', {
        cls: 'form-input goal-form-name',
        type: 'text',
        attr: { placeholder: t('goals.create.namePlaceholder', 'e.g., Launch the course') },
      })
      this.nameInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.isComposing) {
          event.preventDefault()
          void this.submit()
        }
      })
    }

    const parentGroup = form.createDiv({ cls: 'form-group' })
    parentGroup.createEl('label', { cls: 'form-label', text: t('goals.parentLabel', 'Parent goal') })
    this.parentSelect = parentGroup.createEl('select', { cls: 'dropdown goal-form-parent' })
    this.parentSelect.createEl('option', {
      value: '',
      text: t('goals.noParent', 'None (a top-level goal)'),
    })
    for (const goal of this.options.parents) {
      this.parentSelect.createEl('option', { value: goal.file.path, text: goal.name })
    }
    this.parentSelect.value = this.options.initialParentPath ?? ''

    if (mode === 'edit') {
      const statusGroup = form.createDiv({ cls: 'form-group' })
      statusGroup.createEl('label', { cls: 'form-label', text: t('goals.edit.statusLabel', 'Status') })
      this.statusSelect = statusGroup.createEl('select', { cls: 'dropdown goal-form-status' })
      for (const status of GOAL_STATUSES) {
        this.statusSelect.createEl('option', { value: status, text: goalStatusLabel(status) })
      }
      this.statusSelect.value = this.options.initialStatus ?? 'todo'
    }

    if (mode === 'create' || mode === 'edit') {
      const dueGroup = form.createDiv({ cls: 'form-group' })
      dueGroup.createEl('label', { cls: 'form-label', text: t('goals.create.dueLabel', 'Due date (optional)') })
      this.dueInput = dueGroup.createEl('input', { cls: 'form-input goal-form-due', type: 'date' })
      this.dueInput.value = this.options.initialDue ?? ''
    }

    createModalFooter(this.contentEl, [
      { text: t('common.cancel', 'Cancel'), role: 'cancel', onClick: () => this.close() },
      {
        text: mode === 'create' ? t('goals.create.submit', 'Create') : t('goals.parent.submit', 'Save'),
        role: 'primary',
        onClick: () => {
          void this.submit()
        },
      },
    ])
  }

  onClose(): void {
    this.nameInput = null
    this.parentSelect = null
    this.dueInput = null
    this.statusSelect = null
    this.contentEl.empty()
  }

  private async submit(): Promise<void> {
    if (this.saving) return
    const name = this.nameInput?.value.trim() ?? this.options.goalName ?? ''
    if (this.options.mode === 'create' && !name) {
      new Notice(t('goals.create.nameRequired', 'Enter a goal name.'))
      this.nameInput?.focus()
      return
    }
    const due = this.dueInput?.value.trim() ?? ''
    this.saving = true
    try {
      await this.options.onSubmit({
        name,
        parentPath: this.parentSelect?.value ?? '',
        due: /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : null,
        status: (this.statusSelect?.value as GoalStatus | undefined) ?? 'todo',
      })
      this.close()
    } catch {
      // The caller has already told the user what went wrong.
    } finally {
      this.saving = false
    }
  }
}

/** The status as people read it, the same words the goal tree shows. */
export function goalStatusLabel(status: GoalStatus): string {
  switch (status) {
    case 'done':
      return t('goals.status.done', 'Done')
    case 'in-progress':
      return t('goals.status.inProgress', 'In progress')
    default:
      return t('goals.status.todo', 'To do')
  }
}
