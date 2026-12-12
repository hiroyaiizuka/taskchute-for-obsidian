import { Modal, Notice, type App } from 'obsidian'
import { t } from '@/i18n'
import { createModalFooter } from '@/ui/components/modalFooter'
import { applyIcon } from '@/ui/icons'
import { closeOpenLinkPanel, createLinkRow, type LinkRow } from '@/ui/task/AiTaskLinkRows'
import { goalNoteCandidates } from '@/ui/task/aiTaskLinkCandidates'
import type { GoalNote } from '../GoalRepository'
import type { GoalStatus } from '../GoalConfig'

export interface GoalFormValue {
  name: string
  /** Path of the chosen parent goal, or '' for a top-level goal. */
  parentPath: string
  due: string | null
  /** The status to keep ('edit' mode keeps what the goal had); 'todo' otherwise. */
  status: GoalStatus
  /** 'edit' mode: the projects chosen to sit under this goal. */
  projectPaths?: string[]
  /** 'edit' mode: new projects to make and link to this goal, by name. */
  newProjectNames?: string[]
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
   * 'create' mode, for Pro: "Create with AI" on the left of Cancel and
   * Create, calling this instead of onSubmit.
   */
  onSubmitWithAi?: (value: GoalFormValue) => Promise<void>
}

/** "Create goal", "Edit goal" and "Change parent goal". Works on mobile: DOM only. */
export class GoalFormModal extends Modal {
  private nameInput: HTMLInputElement | null = null
  private parentRow: LinkRow | null = null
  private parentLinksEl: HTMLElement | null = null
  private dueInput: HTMLInputElement | null = null
  /** 'edit' mode: the chosen projects (path → name) and the new ones to make (names). */
  private readonly chosenProjects = new Map<string, string>()
  private readonly newProjects = new Set<string>()
  /** A chosen project's goal now, when it is another one: it moves here on save. */
  private readonly projectNotes = new Map<string, string>()
  private projectChipsEl: HTMLElement | null = null
  private projectLinksEl: HTMLElement | null = null
  private saving = false

  constructor(private readonly options: GoalFormModalOptions) {
    super(options.app)
  }

  /** Opens with the cursor in the first field (Obsidian moves focus during open()). */
  openWithFocus(): void {
    this.open()
    ;(this.nameInput ?? this.parentRow?.el.querySelector('input'))?.focus()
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

    // The same goal search as every other goal field: focus to see every goal
    // (the goals above each one beside it), type to narrow, × for none.
    const parentGroup = form.createDiv({ cls: 'form-group goal-form-parent-field' })
    this.parentLinksEl = parentGroup.createDiv({ cls: 'ai-task-links goal-form-parent' })
    const parents = goalNoteCandidates(this.options.parents)
    this.parentRow = createLinkRow(this.parentLinksEl, {
      app: this.app,
      kind: 'parent-goal',
      icon: '🎯',
      label: t('goals.parentLabel', 'Parent goal'),
      unsetText: t('goals.screen.noParent', 'None (top level)'),
      clearLabel: t('taskChuteView.addTask.links.clear', 'Remove'),
      searchPlaceholder: t('goals.screen.noParent', 'None (top level)'),
      emptyText: t('taskChuteView.addTask.links.noGoals', 'No goals yet'),
      noMatchText: t('taskChuteView.addTask.links.noMatch', 'Nothing by that name'),
      candidates: () => parents,
      onChange: () => {},
    })
    this.parentRow.set(parents.find((goal) => goal.id === this.options.initialParentPath) ?? null)

    // A goal carries no state of its own: progress is read from its projects and tasks.
    if (mode === 'create' || mode === 'edit') {
      const dueGroup = form.createDiv({ cls: 'form-group' })
      dueGroup.createEl('label', { cls: 'form-label', text: t('goals.create.dueLabel', 'Due date (optional)') })
      this.dueInput = dueGroup.createEl('input', { cls: 'form-input goal-form-due', type: 'date' })
      this.dueInput.value = this.options.initialDue ?? ''
    }

    if (mode === 'edit' && this.options.projects) this.renderProjects(form, this.options.projects)

    // Pro: "Create with AI" on the left, apart from Cancel and Create (the project dialog's shape).
    const withAi = mode === 'create' ? this.options.onSubmitWithAi : undefined
    createModalFooter(this.contentEl, [
      ...(withAi
        ? [
            {
              text: t('goals.create.submitWithAi', 'Create with AI'),
              icon: 'bot',
              role: 'secondary' as const,
              cls: ['goal-form-create-ai'],
              onClick: () => {
                void this.submit(withAi)
              },
            },
          ]
        : []),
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
    this.parentRow = null
    this.parentLinksEl = null
    this.dueInput = null
    this.chosenProjects.clear()
    this.newProjects.clear()
    this.projectChipsEl = null
    this.projectLinksEl = null
    this.contentEl.empty()
  }

  /**
   * "Projects": laid out like the project dialog's tasks. The chosen ones
   * are a list, one a line, each with ×, and under it the same name search
   * as the add-task dialog's goal and recipe rows, as many as wanted. A project has one goal, so choosing one under another goal moves
   * it here (its goal shows before its name). A name that matches none can
   * be made as a new project, linked to this goal on save.
   */
  private renderProjects(form: HTMLElement, projects: readonly GoalFormProject[]): void {
    const group = form.createDiv({ cls: 'form-group goal-form-projects' })
    group.createEl('label', { cls: 'form-label', text: t('goals.edit.projectsLabel', 'Projects') })
    const byPath = new Map(projects.map((project) => [project.path, project]))
    for (const path of this.options.initialProjectPaths ?? []) {
      const project = byPath.get(path)
      if (project) this.chosenProjects.set(path, project.name)
    }
    this.projectChipsEl = group.createDiv({ cls: 'goal-form-projects__list' })
    this.projectLinksEl = group.createDiv({ cls: 'ai-task-links goal-form-projects__search' })
    const row = createLinkRow(this.projectLinksEl, {
      app: this.app,
      kind: 'goal-project',
      icon: '📁',
      label: t('goals.edit.projectSearchLabel', 'Project'),
      unsetText: t('taskChuteView.addTask.links.unset', 'Not set'),
      clearLabel: t('taskChuteView.addTask.links.clear', 'Remove'),
      searchPlaceholder: t('goals.edit.projectSearch', 'Find a project by name'),
      emptyText: t('goals.edit.noProjects', 'No projects yet.'),
      noMatchText: t('taskChuteView.addTask.links.noMatch', 'Nothing by that name'),
      candidates: () =>
        projects
          .filter((project) => !this.chosenProjects.has(project.path))
          .map((project) => ({
            id: project.path,
            name: project.name,
            ...(project.otherGoalName ? { context: project.otherGoalName } : {}),
          })),
      onChange: (picked) => {
        if (!picked) return
        row.set(null)
        this.chosenProjects.set(picked.id, picked.name)
        if (picked.context) this.projectNotes.set(picked.id, picked.context)
        this.renderProjectChips()
      },
      create: {
        text: (typed) => t('goals.edit.createProject', '+ Create “{name}” as a new project', { name: typed }),
        onCreate: (name) => {
          this.newProjects.add(name)
          this.renderProjectChips()
        },
        // Every project, the chosen ones too, and the ones already to be made.
        exists: (typed) => this.newProjects.has(typed) || projects.some((project) => project.name === typed),
      },
    })
    this.renderProjectChips()
  }

  /** The chosen projects, one a line, as the project dialog lists its tasks. */
  private renderProjectChips(): void {
    const el = this.projectChipsEl
    if (!el) return
    el.empty()
    if (this.chosenProjects.size === 0 && this.newProjects.size === 0) {
      el.createDiv({ cls: 'goal-form-projects__empty', text: t('goals.edit.noProjects', 'No projects yet.') })
      return
    }
    const item = (name: string, note: string | null, remove: () => void) => {
      const row = el.createDiv({ cls: 'goal-form-projects__item' })
      row.createSpan({ cls: 'goal-form-projects__name', text: name })
      if (note) row.createSpan({ cls: 'goal-form-projects__note', text: note })
      const button = row.createEl('button', {
        cls: 'clickable-icon goal-form-projects__remove',
        attr: { type: 'button' },
      })
      const label = t('goals.edit.removeProject', 'Remove "{name}"', { name })
      applyIcon(button, 'x')
      button.setAttr('aria-label', label)
      button.setAttr('title', label)
      button.addEventListener('click', (event) => {
        event.preventDefault()
        remove()
        this.renderProjectChips()
      })
    }
    for (const [path, name] of this.chosenProjects) {
      item(name, this.projectNotes.get(path) ?? null, () => this.chosenProjects.delete(path))
    }
    for (const name of this.newProjects) {
      item(name, t('goals.edit.newProject', 'New'), () => this.newProjects.delete(name))
    }
  }

  /** Escape with the parent or project dropdown open closes only the dropdown. */
  close(): void {
    if (this.parentLinksEl && closeOpenLinkPanel(this.parentLinksEl)) return
    if (this.projectLinksEl && closeOpenLinkPanel(this.projectLinksEl)) return
    super.close()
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
        parentPath: this.parentRow?.value?.id ?? '',
        due: /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : null,
        status: this.options.initialStatus ?? 'todo',
        projectPaths: this.options.projects ? [...this.chosenProjects.keys()] : undefined,
        newProjectNames: this.options.projects ? [...this.newProjects] : undefined,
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
