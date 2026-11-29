import { t } from '@/i18n'

/** The 🎯 on a task row with a goal (LEV-421); the tooltip names it. */
export function renderTaskGoalBadge(
  container: HTMLElement,
  goal: { goalName: string; inheritedFromProject: string | null } | null,
): void {
  if (!goal) return
  const label = goal.inheritedFromProject
    ? t('goals.badgeInherited', 'Goal: {goal} (from the project "{project}")', {
        goal: goal.goalName,
        project: goal.inheritedFromProject,
      })
    : t('goals.badge', 'Goal: {goal}', { goal: goal.goalName })
  container.createSpan({
    cls: `task-goal-badge${goal.inheritedFromProject ? ' is-inherited' : ''}`,
    text: '🎯',
    attr: { 'aria-label': label, title: label },
  })
}
