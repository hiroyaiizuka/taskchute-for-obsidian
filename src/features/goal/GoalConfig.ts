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

function readOrder(value: unknown): number | null {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  return typeof number === 'number' && Number.isFinite(number) ? number : null
}

/**
 * Siblings in their saved order (`order`), then the rest by name. Shared by
 * every list of goals so the tree, the picker and the dialogs agree.
 */
export function compareGoals(
  left: { name: string; order: number | null },
  right: { name: string; order: number | null },
): number {
  if (left.order !== null && right.order !== null && left.order !== right.order) return left.order - right.order
  if (left.order !== null && right.order === null) return -1
  if (left.order === null && right.order !== null) return 1
  return left.name.localeCompare(right.name, 'ja')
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
