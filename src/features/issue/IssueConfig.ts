/**
 * Issues and hypotheses (LEV-756): what someone wants to find out, and what
 * they try for it, one note each, in one folder.
 *
 *   issue_type: hypothesis           # question, anything else, or nothing: an issue
 *   status: testing                  # see QUESTION_STATUSES / HYPOTHESIS_STATUSES
 *   note_id: 1f0c…                   # its mark: stays the same whatever the note is called
 *   parent_issue: "[[Issue - …]]"    # the issue it is under, and the mark of that one:
 *   parent_issue_id: 8a2e…           # see IssueRefs for how the two are read
 *   project: "[[…]]"                 # or goal: "[[…]]"; the project wins when it is there
 *   order: 3                         # optional: place among its siblings
 *   aim: 30                          # optional: text or a number
 *   result: 12                       # hypotheses only: text or a number
 *   due: 2026-12-31                  # optional
 *
 * Every reader here is tolerant: a field of the wrong shape is read as "not
 * set", never an error, and the note is left as it is.
 */
import { normalizePath } from 'obsidian'
import type { TaskChuteSettings } from '@/types'
import { readGoalFields, readOrder } from '@/features/goal/GoalConfig'
import { readWikilinkPath } from '@/utils/wikilink'

export const ISSUE_TYPE_KEY = 'issue_type'
export const ISSUE_STATUS_KEY = 'status'
export const ISSUE_ID_KEY = 'note_id'
export const ISSUE_PARENT_KEY = 'parent_issue'
export const ISSUE_PARENT_ID_KEY = 'parent_issue_id'
export const ISSUE_GOAL_KEY = 'goal'
export const ISSUE_PROJECT_KEY = 'project'
export const ISSUE_ORDER_KEY = 'order'
export const ISSUE_AIM_KEY = 'aim'
export const ISSUE_RESULT_KEY = 'result'
export const ISSUE_DUE_KEY = 'due'

/** On a task: the issue or hypothesis it is for, and the mark of that one. */
export const TASK_ISSUE_KEY = 'issue'
export const TASK_ISSUE_ID_KEY = 'issue_id'

export type IssueType = 'question' | 'hypothesis'

/** The first one is what an unknown or missing status reads as. */
export const QUESTION_STATUSES = ['open', 'answered'] as const
export const HYPOTHESIS_STATUSES = ['idea', 'prototype', 'testing', 'won', 'lost', 'unclear'] as const
export type QuestionStatus = (typeof QUESTION_STATUSES)[number]
export type HypothesisStatus = (typeof HYPOTHESIS_STATUSES)[number]

/** A number stays a number. */
export type IssueValue = string | number

export type IssueTargetKind = 'goal' | 'project'

interface SharedFields {
  /** Link path of the issue above, as written, or null. */
  parentLink: string | null
  /** What it is for, both as written: which one counts depends on where they lead (`pickOwnLink`). */
  goalLink: string | null
  projectLink: string | null
  order: number | null
  aim: IssueValue | null
  /** YYYY-MM-DD, or null. */
  due: string | null
}

export type IssueFields =
  | (SharedFields & { type: 'question'; status: QuestionStatus })
  | (SharedFields & { type: 'hypothesis'; status: HypothesisStatus; result: IssueValue | null })

export function isIssueFeatureEnabled(settings: Pick<TaskChuteSettings, 'issueFeatureEnabled'>): boolean {
  return settings.issueFeatureEnabled === true
}

export function getIssueFolderPath(settings: Pick<TaskChuteSettings, 'issuesFolder'>): string | null {
  const raw = settings.issuesFolder
  if (typeof raw !== 'string' || raw.trim() === '') return null
  return normalizePath(raw.trim())
}

export function readIssueFields(frontmatter: Record<string, unknown> | null | undefined): IssueFields {
  const fm = frontmatter && typeof frontmatter === 'object' ? frontmatter : {}
  const shared: SharedFields = {
    parentLink: readWikilinkPath(fm[ISSUE_PARENT_KEY]),
    goalLink: readWikilinkPath(fm[ISSUE_GOAL_KEY]),
    projectLink: readWikilinkPath(fm[ISSUE_PROJECT_KEY]),
    order: readOrder(fm[ISSUE_ORDER_KEY]),
    aim: readValue(fm[ISSUE_AIM_KEY]),
    // A goal's due date is written the same way.
    due: readGoalFields({ due: fm[ISSUE_DUE_KEY] }).due,
  }
  if (word(fm[ISSUE_TYPE_KEY]) !== 'hypothesis') {
    return { ...shared, type: 'question', status: readStatus(QUESTION_STATUSES, fm[ISSUE_STATUS_KEY]) }
  }
  return {
    ...shared,
    type: 'hypothesis',
    status: readStatus(HYPOTHESIS_STATUSES, fm[ISSUE_STATUS_KEY]),
    result: readValue(fm[ISSUE_RESULT_KEY]),
  }
}

function readStatus<T extends string>(statuses: readonly [T, ...T[]], value: unknown): T {
  const written = word(value)
  return statuses.find((status) => status === written) ?? statuses[0]
}

function word(value: unknown): string | null {
  return typeof value === 'string' ? value.trim().toLowerCase() : null
}

function readValue(value: unknown): IssueValue | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  return typeof value === 'string' && value.trim() !== '' ? value : null
}
