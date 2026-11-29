import { t } from '@/i18n'
import { readTaskActions, type TaskAction } from '../TaskActionsConfig'

/**
 * The ⚡ on a task row that has start actions (LEV-338). Its tooltip lists
 * them in run order. `resolveAiTaskTitle` names a `run_ai_task` target.
 */
export function renderTaskActionsBadge(
  container: HTMLElement,
  frontmatter: Record<string, unknown> | undefined,
  resolveAiTaskTitle: (taskId: string) => string | undefined,
): void {
  const actions = readTaskActions(frontmatter)
  if (actions.length === 0) return
  const lines = [
    t('taskActions.badgeTitle', 'Actions when started:'),
    ...actions.map((action, index) => `${index + 1}. ${describeAction(action, resolveAiTaskTitle)}`),
  ]
  const label = lines.join('\n')
  container.createSpan({
    cls: 'task-actions-badge',
    text: '⚡',
    attr: { 'aria-label': label, title: label },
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
