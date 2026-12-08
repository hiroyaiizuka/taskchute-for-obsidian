/**
 * Goals (LEV-420): "why, and how far" — one note per goal, nested into a
 * tree by `parent_goal`. A separate mechanism from projects.
 *
 *   parent_goal: "[[Parent goal]]"   # none: a top-level goal
 *   status: in-progress              # todo / in-progress / done
 *   due: 2026-12-23                  # optional
 *   order: 3                         # optional: place among its siblings (drag and drop)
 *
 * Every reader here is tolerant: a hand-written frontmatter of the wrong
 * shape is read as "not set", never an error.
 */
import { normalizePath } from 'obsidian'
import type { TaskChuteSettings } from '@/types'
import { readWikilinkPath } from '@/utils/wikilink'

export const GOAL_PARENT_KEY = 'parent_goal'
export const GOAL_STATUS_KEY = 'status'
export const GOAL_DUE_KEY = 'due'
export const GOAL_ORDER_KEY = 'order'

/**
 * Keys on project and task notes that only the goal tree reads: the place
 * among their siblings there (apart from the task list's own order), and a
 * task's parent task (a subtask).
 *
 *   goal_order: 2
 *   parent_task: "[[Parent task]]"
 */
export const GOAL_TREE_ORDER_KEY = 'goal_order'
export const PARENT_TASK_KEY = 'parent_task'

export const GOAL_STATUSES = ['todo', 'in-progress', 'done'] as const
export type GoalStatus = (typeof GOAL_STATUSES)[number]

export interface GoalFields {
  /** Link path of the parent goal, or null for a top-level goal. */
  parentLink: string | null
  status: GoalStatus
  /** YYYY-MM-DD, or null. */
  due: string | null
  /** Place among its siblings, or null (after the ordered ones, by name). */
  order: number | null
}

export function isGoalFeatureEnabled(settings: Pick<TaskChuteSettings, 'goalFeatureEnabled'>): boolean {
  return settings.goalFeatureEnabled === true
}

export function getGoalFolderPath(settings: Pick<TaskChuteSettings, 'goalsFolder'>): string | null {
  const raw = settings.goalsFolder
  if (typeof raw !== 'string' || raw.trim() === '') return null
  return normalizePath(raw.trim())
}

export function readGoalFields(frontmatter: Record<string, unknown> | null | undefined): GoalFields {
  const fm = frontmatter && typeof frontmatter === 'object' ? frontmatter : {}
  return {
    parentLink: readWikilinkPath(fm[GOAL_PARENT_KEY]),
    status: readGoalStatus(fm[GOAL_STATUS_KEY]),
    due: readDue(fm[GOAL_DUE_KEY]),
    order: readOrder(fm[GOAL_ORDER_KEY]),
  }
}

function readGoalStatus(value: unknown): GoalStatus {
  if (typeof value !== 'string') return 'todo'
  const normalized = value.trim().toLowerCase().replace(/[\s_]+/g, '-')
  if (normalized === 'done' || normalized === 'completed') return 'done'
  if (normalized === 'in-progress') return 'in-progress'
  return 'todo'
}

/** A saved place among siblings (a number, or a numeric string), or null. */
export function readOrder(value: unknown): number | null {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  return typeof number === 'number' && Number.isFinite(number) ? number : null
}

/** Saved places first, in order; 0 when neither, or both the same, decide. */
export function compareOrder(left: number | null, right: number | null): number {
  if (left !== null && right !== null) return left - right
  if (left !== null) return -1
  if (right !== null) return 1
  return 0
}

/**
 * Siblings in their saved order (`order`), then the rest by name. Shared by
 * every list of goals so the tree, the picker and the dialogs agree.
 */
export function compareGoals(
  left: { name: string; order: number | null },
  right: { name: string; order: number | null },
): number {
  return compareOrder(left.order, right.order) || left.name.localeCompare(right.name, 'ja')
}

function readDue(value: unknown): string | null {
  // YAML turns an unquoted date into a Date.
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10)
  }
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed)
  if (!match) return null
  // A day the calendar does not have (2026-02-31) is malformed, like any
  // other hand-written mistake.
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? trimmed
    : null
}

/** The body a new goal note starts with. */
export function goalNoteTemplate(headings: {
  purpose: string
  successLine: string
  notes: string
}): string {
  return [`## ${headings.purpose}`, '', '', `## ${headings.successLine}`, '', '', `## ${headings.notes}`, '', ''].join(
    '\n',
  )
}

/**
 * The file name prefix new goal notes get (settings: "File name prefix",
 * ` Goal - ` by default), like projects'. Set from the settings when they load
 * and when the field changes; read where a goal's name is shown or a goal
 * note is made, so the many places that only hold a goal's file need no
 * settings of their own.
 */
let goalTitlePrefix = ''

/**
 * A goal note's file name as it can be saved: no characters a file name or a
 * link cannot hold, single spaces, no dots at either end.
 */
export function sanitizeGoalFileName(name: string): string {
  return name
    .normalize('NFKC')
    .replace(/\p{C}+/gu, '')
    .replace(/[\\/:|<>?*"#^[\]]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .replace(/\.+$/, '')
    .trim()
}

/**
 * Keeps the prefix as it ends up in a file name (`Ｇｏａｌ - ` becomes
 * `Goal - `), so making, showing and matching a goal all compare against
 * the same text.
 */
export function setGoalTitlePrefix(prefix: string | null | undefined): void {
  // Sanitized with a name after it, as it is when a goal is made: only the
  // ends of a whole file name lose dots and spaces, so `Goal.` and `Goal - ` keep theirs.
  const sample = sanitizeGoalFileName(`${prefix ?? ''}x`)
  goalTitlePrefix = sample.endsWith('x') ? sample.slice(0, -1) : ''
}

/** The name people see for a goal note: its file name without the prefix. */
export function goalName(basename: string): string {
  return goalTitlePrefix && basename.startsWith(goalTitlePrefix)
    ? basename.slice(goalTitlePrefix.length).trimStart() || basename
    : basename
}

/**
 * The goal name someone means by what they typed: `Ｇｏａｌ - Launch` is the goal
 * `Launch`, compared as it would be saved, like {@link goalFileName} does.
 */
export function goalNameFromInput(input: string): string {
  const trimmed = input.trim()
  const saved = sanitizeGoalFileName(trimmed)
  if (goalTitlePrefix && saved.startsWith(goalTitlePrefix)) return goalName(saved)
  return goalName(trimmed)
}

/** The file name for a new goal called `name`: the prefix put in front, once. */
export function goalFileName(name: string): string {
  const trimmed = name.trim()
  // Compared as it will be saved: `Ｇｏａｌ - Launch` already has `Goal - `.
  if (!goalTitlePrefix || sanitizeGoalFileName(trimmed).startsWith(goalTitlePrefix)) return trimmed
  return `${goalTitlePrefix}${trimmed}`
}
