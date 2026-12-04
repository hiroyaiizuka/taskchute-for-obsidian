import { Modal, Notice, type App } from 'obsidian'
import { t } from '@/i18n'
import { createModalFooter } from '@/ui/components/modalFooter'
import type { GoalPickerItem } from '@/features/goal/goalPickerItems'
import { closeOpenLinkPanel, createLinkRow, type LinkCandidate, type LinkRow } from '@/ui/task/AiTaskLinkRows'

export interface ProjectEditModalOptions {
  app: App
  /** 'create' makes a project; 'edit' changes its name and instructions. */
  mode: 'create' | 'edit'
  /** The project's name: the title of the dialog, and the name field's value when editing. */
  projectName?: string
  instructions?: string
  /**
   * LEV-421: the goals the project may link to, shown only while goals are
   * on. Undefined hides the field.
   */
  goals?: readonly GoalPickerItem[]
  currentGoalPath?: string | null
  /** Rejects to keep the dialog open (the error is reported by the caller). */
  onSubmit: (value: ProjectEditValue) => Promise<void>
  /**
   * 'create' mode, for Pro: makes the button row "Just create" and "Create
   * with AI", the latter calling this instead of onSubmit.
   */
  onSubmitWithAi?: (value: ProjectEditValue) => Promise<void>
}

export interface ProjectEditValue {
  title: string
  /** '' when creating: the create dialog has no instructions field. */
  instructions: string
  /** undefined when the goal field was not shown; null means "No goal". */
  goalPath: string | null | undefined
}

/**
 * Creates a project, or edits one's AI instructions (LEV-419). The
 * instructions field, shown only when editing, works like Copilot for
 * Obsidian's "Project instructions": what is written here is saved to the
 * project's instructions note and handed to its AI tasks at the start of
 * every run.
 */
export class ProjectEditModal extends Modal {
  private titleInput: HTMLInputElement | null = null
  private instructionsInput: HTMLTextAreaElement | null = null
  private goalRow: LinkRow | null = null
  private goalLinksEl: HTMLElement | null = null
  private saving = false

  constructor(private readonly options: ProjectEditModalOptions) {
    super(options.app)
  }

  /**
   * Opens with the cursor in the name when creating, and in the instructions
   * when editing (Obsidian moves focus during open()).
   */
  openWithFocus(): void {
    this.open()
    ;(this.options.mode === 'create' ? this.titleInput : this.instructionsInput)?.focus()
  }

  onOpen(): void {
    const { mode } = this.options
    this.contentEl.empty()
    this.modalEl.addClass('taskchute-modal', 'project-edit-modal')
    this.setTitle(
      mode === 'create'
        ? t('projectCreate.heading', 'Create project')
        : t('projectInstructions.editTitle', 'Edit "{name}"', {
            name: this.options.projectName ?? '',
          }),
    )
    const form = this.contentEl.createDiv({ cls: 'task-form project-edit-form' })

    {
      const group = form.createDiv({ cls: 'form-group' })
      group.createEl('label', {
        cls: 'form-label',
        text: t('projectCreate.titleLabel', 'Project title'),
      })
      this.titleInput = group.createEl('input', {
        cls: 'form-input project-edit-title',
        type: 'text',
        attr: { placeholder: t('projectCreate.titlePlaceholder', 'e.g., Launch marketing site') },
      })
      if (mode === 'edit') this.titleInput.value = this.options.projectName ?? ''
      // Enter in the one-line title saves, as the old name dialog did.
      this.titleInput.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' || event.isComposing) return
        event.preventDefault()
        void this.submit()
      })
    }

    if (this.options.goals) {
      const goalGroup = form.createDiv({ cls: 'form-group project-goal-field' })
      goalGroup.createEl('label', { cls: 'form-label', text: t('goals.projectGoalLabel', 'Goal') })
      goalGroup.createDiv({
        cls: 'project-instructions-description',
        text: t('goals.projectGoalDesc', "The project's tasks take this goal unless they have one of their own."),
      })
      // The same row as the add-task dialog's goal: focus to see every goal,
      // type to narrow, × to clear.
      const candidates = goalLinkCandidates(this.options.goals)
      this.goalLinksEl = goalGroup.createDiv({ cls: 'ai-task-links project-goal-links' })
      this.goalRow = createLinkRow(this.goalLinksEl, {
        app: this.app,
        kind: 'goal',
        icon: '🎯',
        label: t('taskChuteView.addTask.links.goal', 'Goal'),
        unsetText: t('taskChuteView.addTask.links.unset', 'Not set'),
        clearLabel: t('taskChuteView.addTask.links.clear', 'Remove'),
        searchPlaceholder: t('taskChuteView.addTask.links.searchGoal', 'Find a goal by name'),
        emptyText: t('taskChuteView.addTask.links.noGoals', 'No goals yet'),
        noMatchText: t('taskChuteView.addTask.links.noMatch', 'Nothing by that name'),
        candidates: () => candidates,
        onChange: () => {},
      })
      const current = candidates.find((goal) => goal.id === this.options.currentGoalPath)
      if (current) this.goalRow.set(current)
    }

    if (mode === 'edit') this.renderInstructions(form)

    const withAi = mode === 'create' ? this.options.onSubmitWithAi : undefined
    createModalFooter(this.contentEl, [
      { text: t('common.cancel', 'Cancel'), role: 'cancel', onClick: () => this.close() },
      {
        text: withAi
          ? t('projectCreate.createPlain', 'Just create')
          : mode === 'create'
            ? t('projectCreate.create', 'Create')
            : t('projectInstructions.save', 'Save'),
        role: 'primary',
        onClick: () => {
          void this.submit()
        },
      },
      ...(withAi
        ? [
            {
              text: t('projectCreate.createWithAi', 'Create with AI'),
              role: 'primary' as const,
              cls: ['mod-cta', 'project-edit-create-ai'],
              onClick: () => {
                void this.submit(withAi)
              },
            },
          ]
        : []),
    ])
  }

  private renderInstructions(form: HTMLElement): void {
    const group = form.createDiv({ cls: 'form-group project-instructions-field' })
    group.createEl('label', {
      cls: 'form-label',
      text: t('projectInstructions.heading', 'AI instructions'),
    })
    group.createDiv({
      cls: 'project-instructions-description',
      text: t(
        'projectInstructions.description',
        "Handed to this project's AI at the start of every run.",
      ),
    })
    this.instructionsInput = group.createEl('textarea', {
      cls: 'form-input project-instructions-input',
      attr: {
        rows: '8',
        placeholder: t(
          'projectInstructions.placeholder',
          'Example: reply in plain words and ask before deleting files.',
        ),
      },
    })
    this.instructionsInput.value = this.options.instructions ?? ''
  }

  /** Escape with the goal dropdown open closes only the dropdown. */
  close(): void {
    if (this.goalLinksEl && closeOpenLinkPanel(this.goalLinksEl)) return
    super.close()
  }

  onClose(): void {
    this.titleInput = null
    this.instructionsInput = null
    this.goalRow = null
    this.goalLinksEl = null
    this.contentEl.empty()
  }

  private async submit(handler: (value: ProjectEditValue) => Promise<void> = this.options.onSubmit): Promise<void> {
    if (this.saving) return
    const title = this.titleInput?.value.trim() ?? this.options.projectName ?? ''
    if (!title) {
      new Notice(t('projectCreate.validation.title', 'Enter a project title'))
      this.titleInput?.focus()
      return
    }
    this.saving = true
    try {
      await handler({
        title,
        instructions: this.instructionsInput?.value ?? '',
        goalPath: this.goalRow ? (this.goalRow.value?.id ?? null) : undefined,
      })
      this.close()
    } catch {
      // The caller has already told the user what went wrong.
    } finally {
      this.saving = false
    }
  }
}

/** Every goal as a row candidate, its parents as context ("Launch › Get students"). */
function goalLinkCandidates(goals: readonly GoalPickerItem[]): LinkCandidate[] {
  const byPath = new Map(goals.map((goal) => [goal.path, goal]))
  return goals.map((goal) => {
    const names: string[] = []
    const seen = new Set<string>()
    let parent = goal.parentPath ? byPath.get(goal.parentPath) : undefined
    while (parent && !seen.has(parent.path)) {
      seen.add(parent.path)
      names.unshift(parent.name)
      parent = parent.parentPath ? byPath.get(parent.parentPath) : undefined
    }
    return { id: goal.path, name: goal.name, ...(names.length > 0 ? { context: names.join(' › ') } : {}) }
  })
}
