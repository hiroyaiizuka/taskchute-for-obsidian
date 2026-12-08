import { App, Platform, SuggestModal } from 'obsidian'
import { t } from '@/i18n'
import { goalName, goalNameFromInput } from '../GoalConfig'
import type { GoalNote } from '../GoalRepository'

export type GoalChoice =
  | { kind: 'goal'; goal: GoalNote; current: boolean }
  | { kind: 'remove' }
  | { kind: 'create'; name: string }

export interface GoalPickerModalOptions {
  /** The task or project whose goal is chosen, for the placeholder. */
  displayTitle: string
  goals: readonly GoalNote[]
  /** The goal the note itself links to (not an inherited one). */
  currentGoalPath: string | null
  /** Shown when the task currently inherits its project's goal. */
  inheritedFrom?: { projectName: string; goalName: string } | null
  /** An empty path removes the note's own goal link. */
  onSubmit: (goalPath: string) => Promise<void>
  /**
   * Creates a top-level goal with the typed name and links it (beta.5
   * feedback ③). Without it, the picker offers existing goals only.
   */
  onCreate?: (name: string) => Promise<void>
}

/** Picks a task's or a project's goal (LEV-421), like the project picker. */
export class GoalPickerModal extends SuggestModal<GoalChoice> {
  constructor(app: App, private readonly options: GoalPickerModalOptions) {
    super(app)
    this.modalEl.addClass('taskchute-goal-picker')
    this.setPlaceholder(
      options.inheritedFrom
        ? t(
            'goals.picker.placeholderInherited',
            'Goal for "{title}" (now inherited from the project "{project}": {goal})',
            {
              title: options.displayTitle,
              project: options.inheritedFrom.projectName,
              goal: options.inheritedFrom.goalName,
            },
          )
        : t('goals.picker.placeholder', 'Find a goal for "{title}"', { title: options.displayTitle }),
    )
    this.emptyStateText = t('goals.picker.empty', 'No goals yet. Type a name to create one and link it.')
    if (!Platform.isMobile) {
      this.setInstructions([
        { command: '↑↓', purpose: t('goals.picker.move', 'Move') },
        { command: '↵', purpose: t('goals.picker.choose', 'Choose') },
        { command: 'esc', purpose: t('goals.picker.close', 'Close without changes') },
      ])
    }
  }

  getSuggestions(query: string): GoalChoice[] {
    // A name typed with the file name prefix finds the same goal as one without it.
    // Matched as it would be saved too (`Ｇｏａｌ - Launch` is `Launch`), and
    // literally, so a goal whose file name predates the prefix still turns up.
    const typed = goalNameFromInput(query)
    const literal = goalName(query.trim()).toLowerCase()
    const needle = typed.toLowerCase()
    const goals: GoalChoice[] = this.options.goals
      .filter((goal) => {
        const name = goal.name.toLowerCase()
        return name.includes(needle) || name.includes(literal)
      })
      .map((goal) => ({
        kind: 'goal',
        goal,
        current: goal.file.path === this.options.currentGoalPath,
      }))
    // Typed text that is not already a goal's name can become a new goal.
    const create: GoalChoice[] =
      // Not when either form is a goal's name: `Ｇｏａｌ - Legacy` may be an old goal's whole name.
      this.options.onCreate && typed && !this.options.goals.some((goal) => goal.name === typed || goal.name === query.trim())
        ? [{ kind: 'create', name: typed }]
        : []
    return this.options.currentGoalPath && !needle ? [{ kind: 'remove' }, ...goals] : [...goals, ...create]
  }

  renderSuggestion(choice: GoalChoice, el: HTMLElement): void {
    el.addClass('taskchute-goal-picker__choice')
    if (choice.kind === 'create') {
      el.addClass('taskchute-goal-picker__create')
      el.setText(t('goals.picker.create', '+ Create the goal "{name}" and link it', { name: choice.name }))
      return
    }
    if (choice.kind === 'remove') {
      el.setText(
        this.options.inheritedFrom === undefined
          ? t('goals.picker.remove', 'Remove goal')
          : t('goals.picker.removeTask', "Remove this task's own goal"),
      )
      return
    }
    el.createSpan({ text: choice.goal.name })
    if (choice.current) el.createSpan({ cls: 'taskchute-goal-picker__current', text: '✓' })
  }

  onChooseSuggestion(choice: GoalChoice): void {
    if (choice.kind === 'goal' && choice.current) return
    if (choice.kind === 'create') {
      void this.options.onCreate?.(choice.name)
      return
    }
    void this.options.onSubmit(choice.kind === 'remove' ? '' : choice.goal.file.path)
  }
}
