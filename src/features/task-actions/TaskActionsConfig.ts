/**
 * Task actions (LEV-338): what happens the moment a task is started.
 *
 * Stored as `task_actions` in the task note's frontmatter:
 *
 *   task_actions:
 *     - type: open_url
 *       url: https://zoom.us/j/123456789
 *       open_in: browser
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

/**
 * Where an `open_url` action opens its URL. `obsidian` (the default, and what
 * an omitted `open_in` means) hands it to Obsidian, which shows http(s) links
 * in its Web viewer when that core plugin is on. `browser` skips Obsidian and
 * asks the OS, so the default browser — or Zoom, Teams, … for their own
 * links — takes it.
 */
export type TaskActionOpenIn = 'obsidian' | 'browser'

export const TASK_ACTION_OPEN_IN_KEY = 'open_in'

export interface OpenUrlTaskAction {
  type: 'open_url'
  url: string
  openIn: TaskActionOpenIn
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
      if (!url) return null
      // An unknown value reads as the default rather than dropping the
      // action: the URL is still worth opening.
      const openIn: TaskActionOpenIn =
        record[TASK_ACTION_OPEN_IN_KEY] === 'browser' ? 'browser' : 'obsidian'
      return { type: 'open_url', url, openIn }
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
  return actions.map((action): Record<string, string> => {
    if (action.type === 'run_ai_task') {
      return { type: 'run_ai_task', taskId: action.taskId }
    }
    // The default is left out, so notes written before open_in existed and
    // ones that never change it look the same.
    return action.openIn === 'browser'
      ? { type: 'open_url', url: action.url, [TASK_ACTION_OPEN_IN_KEY]: 'browser' }
      : { type: 'open_url', url: action.url }
  })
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

/**
 * Schemes an action never opens: ones that run script, and ones that make the
 * OS open a local or network file (a note synced in could point one at an
 * executable). A path with no scheme, such as \\server\share, is refused too.
 */
const BLOCKED_SCHEMES = new Set([
  'javascript',
  'data',
  'vbscript',
  'file',
  'smb',
  'afp',
  'nfs',
  'ftp',
  'sftp',
  'search-ms',
  'ms-msdt',
])
const SCHEME_PATTERN = /^([a-z][a-z0-9+.-]*):/i

/**
 * The scheme of `url`, lower-cased, or null. Whitespace and control characters
 * are stripped first, as browsers do, so `\tjavascript:` is read as javascript.
 */
function taskActionUrlScheme(url: string): string | null {
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  const match = SCHEME_PATTERN.exec(url.replace(/[\u0000- ]+/g, ''))
  return match ? match[1].toLowerCase() : null
}

/** Whether `url` may be opened: it has a scheme, and not a blocked one. */
export function isOpenableTaskActionUrl(url: string): boolean {
  const scheme = taskActionUrlScheme(url)
  return scheme !== null && !BLOCKED_SCHEMES.has(scheme)
}

/**
 * Who opens `url`: Obsidian (window.open) or the OS. "Open in" only decides
 * for web links. obsidian:// stays in Obsidian. App links (zoommtg:, …) go to
 * the OS, since Obsidian's Web viewer launches nothing for them.
 */
export function resolveTaskActionOpener(url: string, openIn: TaskActionOpenIn): "obsidian" | "os" {
  const scheme = taskActionUrlScheme(url)
  if (scheme === "http" || scheme === "https") return openIn === "browser" ? "os" : "obsidian"
  if (scheme === "obsidian") return "obsidian"
  return "os"
}
