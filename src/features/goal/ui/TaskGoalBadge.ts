import { t } from '@/i18n'

/**
 * The 🎯 on a task row with a goal (LEV-421); the tooltip names it. With
 * `onClick` it opens the same goal picker as the ⚙ menu (beta.5 feedback ④),
 * like the 🔔 opens the reminder settings.
 */
export function renderTaskGoalBadge(
  container: HTMLElement,
  goal: { goalName: string; inheritedFromProject: string | null } | null,
  onClick?: () => void,
): void {
  if (!goal) return
  const label = goal.inheritedFromProject
    ? t('goals.badgeInherited', 'Goal: {goal} (from the project "{project}")', {
        goal: goal.goalName,
        project: goal.inheritedFromProject,
      })
    : t('goals.badge', 'Goal: {goal}', { goal: goal.goalName })
  const badge = container.createSpan({
    cls: `task-goal-badge${goal.inheritedFromProject ? ' is-inherited' : ''}${onClick ? ' is-clickable' : ''}`,
    text: '🎯',
    attr: { 'aria-label': label, title: label },
  })
  if (!onClick) return
  badge.setAttr('role', 'button')
  badge.setAttr('tabindex', '0')
  badge.addEventListener('click', (event) => {
    event.stopPropagation()
    onClick()
  })
  badge.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    event.stopPropagation()
    onClick()
  })
}
