import { translationsOf } from '@/i18n'
import type { AiRunRecord } from '../types'

/** Localized names for runs that have none of their own. */
export interface RunTabFallbackLabels {
  /** "Terminal": a shell session with nothing running and no name. */
  terminal: string
  /** "Untitled run": a task run whose task has no name. */
  untitled: string
}

type RunTabRecord = Pick<AiRunRecord, 'host' | 'taskName' | 'terminalLabel' | 'labelSource'>

/** What + and split name their shell sessions, in every language. */
const SHELL_SESSION_NAMES: ReadonlySet<string> = new Set([
  'Terminal',
  ...translationsOf('taskChuteView.aiTask.shellSessionName'),
])

/**
 * Whether a shell session's tab names the program running in it. A record
 * a release before LEV-600 made carries no labelSource: a session named
 * like a + terminal (or not at all) was one.
 */
function namesProgram(record: RunTabRecord): boolean {
  if (record.labelSource !== undefined) return record.labelSource === 'program'
  const name = record.taskName.trim()
  return name.length === 0 || SHELL_SESSION_NAMES.has(name)
}

/**
 * The name a run's tab (and sidebar row) shows.
 *
 *   - a run started from an AI task: the task's name, the same as its sidebar
 *     row, whether it runs in a terminal or headless
 *   - a session started with a name (a goal or project session, a resumed
 *     conversation): that name, whatever the agent in it calls itself
 *   - a + or split terminal: the program running in it (its title, else its
 *     name — see ShellTitleTracker), and "Terminal" otherwise
 */
export function runTabLabel(record: RunTabRecord, fallback: RunTabFallbackLabels): string {
  if (record.host === 'shell') {
    const label = record.terminalLabel?.trim()
    if (label && namesProgram(record)) return label
    const name = record.taskName.trim()
    return name.length > 0 ? name : fallback.terminal
  }
  const name = record.taskName.trim()
  return name.length > 0 ? name : fallback.untitled
}

/**
 * The tab's (and row's) tooltip: its name, and below it what the program
 * running in a named session calls itself.
 */
export function runTabTooltip(record: RunTabRecord, fallback: RunTabFallbackLabels): string {
  const name = runTabLabel(record, fallback)
  if (record.host !== 'shell') return name
  const label = record.terminalLabel?.trim()
  return label && label !== name ? `${name}\n${label}` : name
}
