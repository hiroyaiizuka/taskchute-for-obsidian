import { Modal, Notice, type App } from 'obsidian'
import { t } from '@/i18n'
import { createModalFooter } from '@/ui/components/modalFooter'
import type { GoalNote } from '../GoalRepository'
import type { GoalStatus } from '../GoalConfig'

export interface GoalFormValue {
  name: string
  /** Path of the chosen parent goal, or '' for a top-level goal. */
  parentPath: string
  due: string | null
  /** The status to keep ('edit' mode keeps what the goal had); 'todo' otherwise. */
  status: GoalStatus
  /** 'edit' mode: the projects ticked to sit under this goal. */
  projectPaths?: string[]
}

/** A project the "Edit" dialog can link to the goal. */
export interface GoalFormProject {
  path: string
  name: string
  /** The goal it is linked to now, when it is another one. */
  otherGoalName: string | null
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
  /** 'edit' mode: every project, and which are linked to this goal now. */
  projects?: readonly GoalFormProject[]
  initialProjectPaths?: readonly string[]
  initialDue?: string | null
  /** Only the goals this one may sit under: never itself or one below it. */
  parents: readonly GoalNote[]
  initialParentPath?: string
  /** Rejects to keep the dialog open (the caller reports the error). */
  onSubmit: (value: GoalFormValue) => Promise<void>
  /**
   * 'create' mode, for Pro: makes the button row "Just create" and "Create
   * with AI", the latter calling this instead of onSubmit.
   */
  onSubmitWithAi?: (value: GoalFormValue) => Promise<void>
}

/** "Create goal", "Edit goal" and "Change parent goal". Works on mobile: DOM only. */
export class GoalFormModal extends Modal {
  private nameInput: HTMLInputElement | null = null
  private parentSelect: HTMLSelectElement | null = null
  private dueInput: HTMLInputElement | null = null
  private readonly projectChecks = new Map<string, HTMLInputElement>()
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
      text: t('goals.noParent', 'None'),
    })
    for (const goal of this.options.parents) {
      this.parentSelect.createEl('option', { value: goal.file.path, text: goal.name })
    }
    this.parentSelect.value = this.options.initialParentPath ?? ''

    // A goal carries no state of its own: progress is read from its projects and tasks.
    if (mode === 'create' || mode === 'edit') {
      const dueGroup = form.createDiv({ cls: 'form-group' })
      dueGroup.createEl('label', { cls: 'form-label', text: t('goals.create.dueLabel', 'Due date (optional)') })
      this.dueInput = dueGroup.createEl('input', { cls: 'form-input goal-form-due', type: 'date' })
      this.dueInput.value = this.options.initialDue ?? ''
    }

    if (mode === 'edit' && this.options.projects) this.renderProjects(form, this.options.projects)

    const withAi = mode === 'create' ? this.options.onSubmitWithAi : undefined
    createModalFooter(this.contentEl, [
      { text: t('common.cancel', 'Cancel'), role: 'cancel', onClick: () => this.close() },
      {
        text: withAi
          ? t('goals.create.submitPlain', 'Just create')
          : mode === 'create'
            ? t('goals.create.submit', 'Create')
            : t('goals.parent.submit', 'Save'),
        role: 'primary',
        onClick: () => {
          void this.submit()
        },
      },
      ...(withAi
        ? [
            {
              text: t('goals.create.submitWithAi', 'Create with AI'),
              role: 'primary' as const,
              cls: ['mod-cta', 'goal-form-create-ai'],
              onClick: () => {
                void this.submit(withAi)
              },
            },
          ]
        : []),
    ])
  }

  onClose(): void {
    this.nameInput = null
    this.parentSelect = null
    this.dueInput = null
    this.projectChecks.clear()
    this.contentEl.empty()
  }

  /**
   * "Projects": tick the ones that sit under this goal. A project has one
   * goal, so ticking one linked to another goal moves it here (said beside it).
   */
  private renderProjects(form: HTMLElement, projects: readonly GoalFormProject[]): void {
    const group = form.createDiv({ cls: 'form-group goal-form-projects' })
    group.createEl('label', { cls: 'form-label', text: t('goals.edit.projectsLabel', 'Projects') })
    if (projects.length === 0) {
      group.createDiv({ cls: 'goal-form-projects__empty', text: t('goals.edit.noProjects', 'No projects yet.') })
      return
    }
    const list = group.createDiv({ cls: 'goal-form-projects__list' })
    const linked = new Set(this.options.initialProjectPaths ?? [])
    for (const project of projects) {
      const row = list.createEl('label', { cls: 'goal-form-projects__item' })
      const check = row.createEl('input', { type: 'checkbox' })
      check.checked = linked.has(project.path)
      row.createSpan({ text: project.name })
      if (project.otherGoalName) {
        row.createSpan({
          cls: 'goal-form-projects__other',
          text: t('goals.edit.projectMoves', 'now under "{goal}"; ticking moves it here', { goal: project.otherGoalName }),
        })
      }
      this.projectChecks.set(project.path, check)
    }
  }

  private async submit(handler: (value: GoalFormValue) => Promise<void> = this.options.onSubmit): Promise<void> {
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
      await handler({
        name,
        parentPath: this.parentSelect?.value ?? '',
        due: /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : null,
        status: this.options.initialStatus ?? 'todo',
        projectPaths: this.options.projects
          ? [...this.projectChecks].filter(([, check]) => check.checked).map(([path]) => path)
          : undefined,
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
