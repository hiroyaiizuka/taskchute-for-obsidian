import { Modal, Notice, type App } from 'obsidian'
import { t } from '@/i18n'
import { createModalFooter } from '@/ui/components/modalFooter'
import type { GoalNote } from '../GoalRepository'

export interface GoalFormValue {
  name: string
  /** Path of the chosen parent goal, or '' for a top-level goal. */
  parentPath: string
  due: string | null
}

export interface GoalFormModalOptions {
  app: App
  /** 'create' asks for everything; 'parent' changes the parent only. */
  mode: 'create' | 'parent'
  /** The goal being edited ('parent' mode): its name, for the title. */
  goalName?: string
  /** Only the goals this one may sit under: never itself or one below it. */
  parents: readonly GoalNote[]
  initialParentPath?: string
  /** Rejects to keep the dialog open (the caller reports the error). */
  onSubmit: (value: GoalFormValue) => Promise<void>
}

/** "Create goal" and "Change parent goal" (LEV-420). Works on mobile: DOM only. */
export class GoalFormModal extends Modal {
  private nameInput: HTMLInputElement | null = null
  private parentSelect: HTMLSelectElement | null = null
  private dueInput: HTMLInputElement | null = null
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

    if (mode === 'create') {
      const dueGroup = form.createDiv({ cls: 'form-group' })
      dueGroup.createEl('label', { cls: 'form-label', text: t('goals.create.dueLabel', 'Due date (optional)') })
      this.dueInput = dueGroup.createEl('input', { cls: 'form-input goal-form-due', type: 'date' })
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
      })
      this.close()
    } catch {
      // The caller has already told the user what went wrong.
    } finally {
      this.saving = false
    }
  }
}
