/**
 * AI Task - board view predicate
 *
 * Single source of truth for what the 'human' / 'ai' / 'mixed' board views
 * show: 'human' hides tasks whose frontmatter has a strict `ai_task: true`,
 * 'ai' also shows legacy timers at AI note paths, 'mixed' shows everything.
 * Shared by the task list filter (TaskListRenderer) and the keyboard
 * selection re-validation (TaskChuteView) so the two can never disagree.
 */

import type { AiTaskBoardView } from '../types'

/** Minimal structural slice of TaskInstance consulted by the predicate */
export interface BoardViewFilterableInstance {
  task?: {
    frontmatter?: Record<string, unknown>
  }
}

// A legacy timer does not take the current note's AI configuration, but its
// path tells which board to look for it on.
const legacyAiRows = new WeakSet<BoardViewFilterableInstance>()

export function showLegacyTimerOnAiBoard(inst: BoardViewFilterableInstance): void {
  legacyAiRows.add(inst)
}

/** True when the instance is visible under the given board view */
export function matchesAiTaskBoardView(
  inst: BoardViewFilterableInstance,
  view: AiTaskBoardView,
): boolean {
  if (view === 'mixed') return true
  const isAiTask = legacyAiRows.has(inst) || inst.task?.frontmatter?.['ai_task'] === true
  return isAiTask === (view === 'ai')
}
