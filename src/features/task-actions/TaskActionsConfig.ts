/**
 * Task actions (LEV-338): what happens the moment a task is started.
 *
 * Stored as `task_actions` in the task note's frontmatter:
 *
 *   task_actions:
 *     - type: open_url
 *       url: https://zoom.us/j/123456789
 *     - type: run_ai_task
 *       taskId: tc-task-…
 *
 * The reader is a pure function that never mutates its input. Unknown types,
 * unknown triggers and malformed entries are dropped, so an action written by
 * a newer version is never misread (and run) by an older one.
 */

export const TASK_ACTIONS_FRONTMATTER_KEY = 'task_actions'

/** The only trigger the MVP accepts; an omitted trigger means this one. */
export type TaskActionTrigger = 'start'

export interface OpenUrlTaskAction {
  type: 'open_url'
  url: string
}

export interface RunAiTaskAction {
  type: 'run_ai_task'
  taskId: string
}

export type TaskAction = OpenUrlTaskAction | RunAiTaskAction
export type TaskActionType = TaskAction['type']

const SUPPORTED_TRIGGERS = new Set<string>(['start'])

/** Read the start actions of a task, in order. Never throws. */
export function readTaskActions(
  frontmatter: Record<string, unknown> | null | undefined,
): TaskAction[] {
  if (!frontmatter || typeof frontmatter !== 'object') return []
  const raw = frontmatter[TASK_ACTIONS_FRONTMATTER_KEY]
  if (!Array.isArray(raw)) return []
  const actions: TaskAction[] = []
  for (const entry of raw) {
    const action = readTaskAction(entry)
    if (action) actions.push(action)
  }
  return actions
}

function readTaskAction(entry: unknown): TaskAction | null {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null
  const record = entry as Record<string, unknown>
  const trigger = record['trigger']
  if (trigger !== undefined && (typeof trigger !== 'string' || !SUPPORTED_TRIGGERS.has(trigger))) {
    return null
  }
  switch (record['type']) {
    case 'open_url': {
      const url = typeof record['url'] === 'string' ? record['url'].trim() : ''
      return url ? { type: 'open_url', url } : null
    }
    case 'run_ai_task': {
      const taskId = typeof record['taskId'] === 'string' ? record['taskId'].trim() : ''
      return taskId ? { type: 'run_ai_task', taskId } : null
    }
    default:
      return null
  }
}

/** The frontmatter value for `actions`, or undefined when there are none. */
export function serializeTaskActions(
  actions: readonly TaskAction[],
): Array<Record<string, string>> | undefined {
  if (actions.length === 0) return undefined
  return actions.map((action): Record<string, string> =>
    action.type === 'open_url'
      ? { type: 'open_url', url: action.url }
      : { type: 'run_ai_task', taskId: action.taskId },
  )
}

/**
 * Write `actions` into a frontmatter object (as processFrontMatter hands it),
 * removing the key when the list is empty.
 */
export function applyTaskActionsToFrontmatter(
  frontmatter: Record<string, unknown>,
  actions: readonly TaskAction[],
): void {
  const value = serializeTaskActions(actions)
  if (value) {
    frontmatter[TASK_ACTIONS_FRONTMATTER_KEY] = value
  } else {
    delete frontmatter[TASK_ACTIONS_FRONTMATTER_KEY]
  }
}

const BLOCKED_SCHEMES = new Set(['javascript', 'data', 'vbscript'])
const SCHEME_PATTERN = /^([a-z][a-z0-9+.-]*):/i

/**
 * Whether `url` may be opened. It needs a scheme of its own (https:, zoommtg:,
 * shortcuts:, obsidian:, …); script-carrying schemes are refused. Leading
 * whitespace and control characters are stripped first, since browsers ignore
 * them too and `\tjavascript:` would otherwise slip through.
 */
export function isOpenableTaskActionUrl(url: string): boolean {
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  const normalized = url.replace(/[\u0000- ]+/g, '')
  const match = SCHEME_PATTERN.exec(normalized)
  if (!match) return false
  return !BLOCKED_SCHEMES.has(match[1].toLowerCase())
}
