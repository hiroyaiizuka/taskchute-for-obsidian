import { App, Platform, SuggestModal } from 'obsidian'
import { t } from '@/i18n'
import type { GoalNote } from '../GoalRepository'

export type GoalChoice =
  | { kind: 'goal'; goal: GoalNote; current: boolean }
  | { kind: 'remove' }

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
    this.emptyStateText = t('goals.picker.empty', 'No goals yet. Open goals from the menu and create one there.')
    if (!Platform.isMobile) {
      this.setInstructions([
        { command: '↑↓', purpose: t('goals.picker.move', 'Move') },
        { command: '↵', purpose: t('goals.picker.choose', 'Choose') },
        { command: 'esc', purpose: t('goals.picker.close', 'Close without changes') },
      ])
    }
  }

  getSuggestions(query: string): GoalChoice[] {
    const needle = query.trim().toLowerCase()
    const goals: GoalChoice[] = this.options.goals
      .filter((goal) => goal.name.toLowerCase().includes(needle))
      .map((goal) => ({
        kind: 'goal',
        goal,
        current: goal.file.path === this.options.currentGoalPath,
      }))
    return this.options.currentGoalPath && !needle ? [{ kind: 'remove' }, ...goals] : goals
  }

  renderSuggestion(choice: GoalChoice, el: HTMLElement): void {
    el.addClass('taskchute-goal-picker__choice')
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
    void this.options.onSubmit(choice.kind === 'remove' ? '' : choice.goal.file.path)
  }
}
