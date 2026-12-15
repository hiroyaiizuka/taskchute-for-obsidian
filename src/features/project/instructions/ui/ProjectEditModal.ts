import type { AiLaunchChoice } from '@/features/ai-task/config/aiLaunchChoice'
import { aiPickerWithin } from '@/features/goal/ui/AiLaunchPicker'
import { Modal, Notice, type App, type Scope } from 'obsidian'
import { t } from '@/i18n'
import { createModalFooter } from '@/ui/components/modalFooter'
import { applyIcon } from '@/ui/icons'
import type { GoalPickerItem } from '@/features/goal/goalPickerItems'
import { closeOpenLinkPanel, createLinkRow, type LinkCandidate, type LinkRow } from '@/ui/task/AiTaskLinkRows'

export interface ProjectEditModalOptions {
  app: App
  /** 'create' makes a project; 'edit' changes its name and instructions. */
  mode: 'create' | 'edit'
  /** The project's name: the title of the dialog, and the name field's value when editing. */
  projectName?: string
  /** 'edit' mode: its AGENTS.md as written. Left out, there is no instructions field (not Pro). */
  instructions?: string
  /** 'edit' mode: the project's tasks with their subtasks, each renamable and removable. */
  tasks?: readonly ProjectEditTask[]
  /** 'edit' mode: the tasks outside the project, found by name to add to it. */
  addableTasks?: readonly LinkCandidate[]
  /**
   * LEV-421: the goals the project may link to, shown only while goals are
   * on. Undefined hides the field.
   */
  goals?: readonly GoalPickerItem[]
  currentGoalPath?: string | null
  /** Rejects to keep the dialog open (the error is reported by the caller). */
  onSubmit: (value: ProjectEditValue) => Promise<void>
  /**
   * For Pro: the button on the left, "Create with AI" ('create') or
   * "Brainstorm with AI" ('edit'), calling this instead of onSubmit.
   */
  chooseAi?: (anchor: HTMLElement, scope: Scope, goalPath?: string | null) => Promise<AiLaunchChoice | null>
  onSubmitWithAi?: (value: ProjectEditValue, choice?: AiLaunchChoice, signal?: AbortSignal) => Promise<void>
  /** Why that button can't be used here (shown greyed out, with this as its tooltip), or null. */
  withAiUnavailableReason?: string | null
}

export interface ProjectEditTask {
  path: string
  name: string
  subtasks: readonly ProjectEditTask[]
}

export interface ProjectEditValue {
  title: string
  /** Null where the dialog has no instructions field: leave them as they are. */
  instructions: string | null
  /** undefined when the goal field was not shown; null means "No goal". */
  goalPath: string | null | undefined
  /** Tasks given a new name (not removed ones). */
  renamedTasks: { path: string; name: string }[]
  /** Tasks to take out of the project: a removed task takes its subtasks with it. */
  removedTaskPaths: string[]
  /** Tasks from outside to link to the project. */
  addedTaskPaths: string[]
  /** New tasks to make and link to the project, by name ("+ Create “…” as a new task"). */
  newTaskNames: string[]
}

/**
 * Creates a project, or edits one's AI instructions (LEV-419). The
 * instructions field, shown only when editing, works like Copilot for
 * Obsidian's "Project instructions": what is written here is saved to the
 * project's instructions note and handed to its AI tasks at the start of
 * every run.
 */
/** A task row added in this dialog: its row, its name field, and the name it came with. */
interface AddedTaskRow {
  item: HTMLElement
  input: HTMLInputElement
  name: string
}

export class ProjectEditModal extends Modal {
  private titleInput: HTMLInputElement | null = null
  private instructionsInput: HTMLTextAreaElement | null = null
  /** Each task's row, its name as it was, and the tasks above it. */
  private readonly taskRows = new Map<
    string,
    { row: HTMLElement; input: HTMLInputElement; button: HTMLButtonElement; name: string; ancestors: string[] }
  >()
  /** The tasks whose own "Remove" is on. */
  private readonly removedTasks = new Set<string>()
  /** Tasks picked from outside the project, in the order they were added, with their row's name field. */
  private readonly addedTasks = new Map<string, AddedTaskRow>()
  /** New tasks, by the name they were made with; the field holds the name they will get. */
  private readonly newTasks = new Map<string, AddedTaskRow>()
  private addTaskLinksEl: HTMLElement | null = null
  private goalRow: LinkRow | null = null
  private goalLinksEl: HTMLElement | null = null
  private saving = false
  private pendingLaunch?: AbortController

  constructor(private readonly options: ProjectEditModalOptions) {
    super(options.app)
  }

  /**
   * Opens with the cursor in the name when creating, and in the instructions
   * (or the name, without them) when editing (Obsidian moves focus during open()).
   */
  openWithFocus(): void {
    this.open()
    ;(this.options.mode === 'create' ? this.titleInput : (this.instructionsInput ?? this.titleInput))?.focus()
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

    if (mode === 'edit' && this.options.instructions !== undefined) this.renderInstructions(form)
    if (mode === 'edit' && this.options.tasks) this.renderTasks(form, this.options.tasks)

    // Pro: "Create with AI" / "Brainstorm with AI" on the left, apart from Cancel and Create / Save.
    let aiButton: HTMLButtonElement
    const withAi = this.options.onSubmitWithAi
    const aiUnavailable = this.options.withAiUnavailableReason ?? null
    createModalFooter(this.contentEl, [
      ...(withAi
        ? [
            {
              text:
                mode === 'create'
                  ? t('projectCreate.createWithAi', 'Create with AI')
                  : t('projectInstructions.brainstorm', 'Brainstorm with AI'),
              role: 'secondary' as const,
              cls: ['project-edit-ai'],
              icon: 'bot',
              attr: aiUnavailable ? { title: aiUnavailable } : undefined,
              ref: (button: HTMLButtonElement) => {
                aiButton = button
                if (this.options.chooseAi) button.setAttribute('aria-haspopup', 'dialog')
                button.disabled = aiUnavailable !== null
              },
              onClick: () => {
                if (this.saving) return
                if (!this.options.chooseAi) {
                  void this.submit(withAi)
                  return
                }
                void this.options.chooseAi(aiButton, this.scope, this.goalRow ? this.goalRow.value?.id ?? null : undefined).then(choice => {
                  if (!choice || !aiButton.isConnected || this.saving) return
                  const launch = new AbortController()
                  void this.submit(value => withAi(value, choice, launch.signal), launch)
                })
              },
            },
          ]
        : []),
      { text: t('common.cancel', 'Cancel'), role: 'cancel', onClick: () => this.close() },
      {
        text: mode === 'create' ? t('projectCreate.create', 'Create') : t('projectInstructions.save', 'Save'),
        role: 'primary',
        onClick: () => {
          void this.submit()
        },
      },
    ])
  }

  /**
   * The project's tasks, subtasks indented under theirs: each name can be
   * changed, and "Remove" takes the task (with its subtasks) out of the
   * project on save. Its note stays.
   */
  private renderTasks(form: HTMLElement, tasks: readonly ProjectEditTask[]): void {
    const group = form.createDiv({ cls: 'form-group project-edit-tasks' })
    group.createEl('label', { cls: 'form-label', text: t('projectInstructions.tasksLabel', 'Tasks') })
    const empty =
      tasks.length === 0
        ? group.createDiv({ cls: 'project-edit-tasks__empty', text: t('projectInstructions.noTasks', 'No tasks yet.') })
        : null
    const list = group.createDiv({ cls: 'project-edit-tasks__list' })
    if (this.options.addableTasks) this.renderAddTask(group, list, this.options.addableTasks, empty)
    const draw = (task: ProjectEditTask, depth: number, ancestors: string[]) => {
      const row = list.createDiv({ cls: 'project-edit-tasks__item' })
      row.style.setProperty('--project-edit-task-depth', String(depth))
      const input = row.createEl('input', {
        cls: 'form-input project-edit-tasks__name',
        type: 'text',
        attr: { 'aria-label': t('projectInstructions.taskNameLabel', 'Name of "{name}"', { name: task.name }) },
      })
      input.value = task.name
      const button = row.createEl('button', {
        cls: 'clickable-icon project-edit-tasks__remove',
        attr: { type: 'button' },
      })
      button.addEventListener('click', (event) => {
        event.preventDefault()
        if (this.removedTasks.has(task.path)) this.removedTasks.delete(task.path)
        else this.removedTasks.add(task.path)
        refresh()
      })
      this.taskRows.set(task.path, { row, input, button, name: task.name, ancestors })
      for (const subtask of task.subtasks) draw(subtask, depth + 1, [...ancestors, task.path])
    }
    // A task removed with its parent follows the parent, so its own button waits.
    const refresh = () => {
      for (const [path, { row, input, button }] of this.taskRows) {
        const withParent = this.removedWithParent(path)
        row.classList.toggle('is-removed', withParent || this.removedTasks.has(path))
        input.disabled = withParent || this.removedTasks.has(path)
        button.disabled = withParent
        setIconButton(
          button,
          this.removedTasks.has(path) ? 'rotate-ccw' : 'x',
          this.removedTasks.has(path) ? t('projectInstructions.taskKeep', 'Keep') : t('projectInstructions.taskRemove', 'Remove'),
        )
      }
    }
    for (const task of tasks) draw(task, 0, [])
    refresh()
  }

  /**
   * The task row: the same row as the goal field (📝 Task), to find a task outside the
   * project by name. A picked task joins the list (with "Undo") and is
   * linked to the project on save; the row empties for the next one.
   */
  private renderAddTask(
    group: HTMLElement,
    list: HTMLElement,
    candidates: readonly LinkCandidate[],
    empty: HTMLElement | null,
  ): void {
    this.addTaskLinksEl = group.createDiv({ cls: 'ai-task-links project-edit-tasks__add' })
    const row = createLinkRow(this.addTaskLinksEl, {
      app: this.app,
      kind: 'project-task',
      icon: '📝',
      label: t('projectInstructions.addTask', 'Task'),
      unsetText: t('taskChuteView.addTask.links.unset', 'Not set'),
      clearLabel: t('taskChuteView.addTask.links.clear', 'Remove'),
      searchPlaceholder: t('projectInstructions.searchTask', 'Find a task by name'),
      emptyText: t('projectInstructions.noOtherTasks', 'No other tasks'),
      noMatchText: t('taskChuteView.addTask.links.noMatch', 'Nothing by that name'),
      candidates: () => candidates.filter((task) => !this.addedTasks.has(task.id)),
      onChange: (picked) => {
        if (!picked) return
        row.set(null)
        if (this.addedTasks.has(picked.id)) return
        empty?.remove()
        const item = this.addedItem(list, picked.name, picked.context ?? null, () => this.addedTasks.delete(picked.id))
        this.addedTasks.set(picked.id, { ...item, name: picked.name })
      },
      // Not found: made on save, for today like the goal tree's "+", and linked to the project.
      create: {
        text: (typed) => t('projectInstructions.createTask', '+ Create “{name}” as a new task', { name: typed }),
        onCreate: (name) => {
          if (this.newTasks.has(name)) return
          empty?.remove()
          const item = this.addedItem(list, name, t('projectInstructions.newTask', 'New'), () => this.newTasks.delete(name))
          this.newTasks.set(name, { ...item, name })
        },
        // Every task: in the project already, picked to add, or still to pick.
        exists: (typed) =>
          this.newTasks.has(typed) ||
          candidates.some((task) => task.name === typed) ||
          hasTaskNamed(this.options.tasks ?? [], typed),
      },
    })
  }

  /**
   * A row in the list for a task that joins on save, with "Undo": its name
   * is a field like the project's own tasks, so it can be changed too.
   */
  private addedItem(
    list: HTMLElement,
    name: string,
    note: string | null,
    onUndo: () => void,
  ): { item: HTMLElement; input: HTMLInputElement } {
    const item = list.createDiv({ cls: 'project-edit-tasks__item is-added' })
    const input = item.createEl('input', {
      cls: 'form-input project-edit-tasks__name',
      type: 'text',
      attr: { 'aria-label': t('projectInstructions.taskNameLabel', 'Name of "{name}"', { name }) },
    })
    input.value = name
    if (note) item.createSpan({ cls: 'project-edit-tasks__added-from', text: note })
    const undo = item.createEl('button', {
      cls: 'clickable-icon project-edit-tasks__remove',
      attr: { type: 'button' },
    })
    setIconButton(undo, 'x', t('projectInstructions.taskUndoAdd', 'Undo'))
    undo.addEventListener('click', (event) => {
      event.preventDefault()
      onUndo()
      item.remove()
    })
    return { item, input }
  }

  private removedWithParent(path: string): boolean {
    return (this.taskRows.get(path)?.ancestors ?? []).some((ancestor) => this.removedTasks.has(ancestor))
  }

  private renderInstructions(form: HTMLElement): void {
    const group = form.createDiv({ cls: 'form-group project-instructions-field' })
    group.createEl('label', {
      cls: 'form-label',
      text: t('projectInstructions.heading', 'AI instructions'),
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

  followInstructionLinks(update: (draft: string) => string): void {
    if (this.instructionsInput) this.instructionsInput.value = update(this.instructionsInput.value)
  }

  /** Escape dismisses the innermost picker before the dialog. */
  close(): void {
    const cancel = aiPickerWithin(this.contentEl)
    if (cancel) {
      cancel()
      return
    }
    if (this.pendingLaunch) this.pendingLaunch.abort()
    else {
      if (this.goalLinksEl && closeOpenLinkPanel(this.goalLinksEl)) return
      if (this.addTaskLinksEl && closeOpenLinkPanel(this.addTaskLinksEl)) return
    }
    super.close()
  }

  onClose(): void {
    this.pendingLaunch?.abort()
    this.titleInput = null
    this.instructionsInput = null
    this.taskRows.clear()
    this.removedTasks.clear()
    this.addedTasks.clear()
    this.newTasks.clear()
    this.addTaskLinksEl = null
    this.goalRow = null
    this.goalLinksEl = null
    this.contentEl.empty()
  }

  private async submit(
    handler: (value: ProjectEditValue) => Promise<void> = this.options.onSubmit,
    launch?: AbortController,
  ): Promise<void> {
    if (this.saving) return
    const title = this.titleInput?.value.trim() ?? this.options.projectName ?? ''
    if (!title) {
      new Notice(t('projectCreate.validation.title', 'Enter a project title'))
      this.titleInput?.focus()
      return
    }
    this.saving = true
    this.pendingLaunch = launch
    // Cancel stays usable while saving and resolving the selected executable.
    const locked = launch ? Array.from(this.contentEl.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>(
      'input:enabled, textarea:enabled, button:enabled:not(.mod-cancel)',
    )) : []
    for (const control of locked) control.disabled = true
    try {
      const removed = [...this.taskRows.keys()].filter(
        (path) => this.removedTasks.has(path) || this.removedWithParent(path),
      )
      const renamedTasks: ProjectEditValue['renamedTasks'] = []
      for (const [path, { input, name }] of [...this.taskRows, ...this.addedTasks]) {
        const next = input.value.trim()
        if (next !== name && !removed.includes(path)) renamedTasks.push({ path, name: next })
      }
      // A new task is made under the name its field has now (left empty, it is not made).
      const newTaskNames = [
        ...new Set([...this.newTasks.values()].map(({ input }) => input.value.trim()).filter(Boolean)),
      ]
      await handler({
        title,
        instructions: this.instructionsInput ? this.instructionsInput.value : null,
        goalPath: this.goalRow ? (this.goalRow.value?.id ?? null) : undefined,
        renamedTasks,
        removedTaskPaths: removed,
        addedTaskPaths: [...this.addedTasks.keys()],
        newTaskNames,
      })
      this.pendingLaunch = undefined
      if (!launch?.signal.aborted) this.close()
    } catch {
      // The caller has already told the user what went wrong.
    } finally {
      this.pendingLaunch = undefined
      for (const control of locked) control.disabled = false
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

/** An icon-only button: the icon, and its name for screen readers and on hover. */
function setIconButton(button: HTMLElement, icon: string, label: string): void {
  applyIcon(button, icon)
  button.setAttr('aria-label', label)
  button.setAttr('title', label)
}

/** Whether a task in the list, or a subtask under one, has this name. */
function hasTaskNamed(tasks: readonly ProjectEditTask[], name: string): boolean {
  return tasks.some((task) => task.name === name || hasTaskNamed(task.subtasks, name))
}
