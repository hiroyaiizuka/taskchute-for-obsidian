import { t } from '@/i18n'
import { readTaskActions, type TaskAction } from '../TaskActionsConfig'

/**
 * The ⚡ on a task row that has start actions (LEV-338). Its tooltip lists
 * them in run order. `resolveAiTaskTitle` names a `run_ai_task` target.
 * With `onClick` it opens the same "⚡ Actions" dialog as the ⚙ menu
 * (beta.5 feedback ④), like the 🔔 opens the reminder settings.
 */
export function renderTaskActionsBadge(
  container: HTMLElement,
  frontmatter: Record<string, unknown> | undefined,
  resolveAiTaskTitle: (taskId: string) => string | undefined,
  onClick?: () => void,
): void {
  const actions = readTaskActions(frontmatter)
  if (actions.length === 0) return
  const lines = [
    t('taskActions.badgeTitle', 'Actions when started:'),
    ...actions.map((action, index) => `${index + 1}. ${describeAction(action, resolveAiTaskTitle)}`),
  ]
  const label = lines.join('\n')
  const badge = container.createSpan({
    cls: `task-actions-badge${onClick ? ' is-clickable' : ''}`,
    text: '⚡',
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

function describeAction(
  action: TaskAction,
  resolveAiTaskTitle: (taskId: string) => string | undefined,
): string {
  if (action.type === 'open_url') {
    return t('taskActions.describe.openUrl', 'Open {url}', { url: action.url })
  }
  return t('taskActions.describe.runAiTask', 'Start AI task "{name}"', {
    name: resolveAiTaskTitle(action.taskId) ?? action.taskId,
  })
}
