import { AI_TASK_HOSTS, type AiTaskHost } from '../types'

export interface ConversationTarget {
  chatId: string
  /** Stable across renames, different even for a replacement at the same path. */
  subjectId: string
  path: string
  role: string
  host: AiTaskHost
  sessionId: string | null
  /** A caller-verified version of the conversation history, including its current run. */
  history: string
}

export interface ConversationDraft {
  text: string
  needsImage: boolean
}

export interface ConversationRow extends ConversationDraft {
  id: string
  attempt: number
  state: 'waiting' | 'unconfirmed'
}

export interface ConversationRecord {
  target: ConversationTarget
  revision: string
  draft?: ConversationDraft
  rows: ConversationRow[]
}

export function present(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function fields(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => keys.includes(key))
}

export function validTarget(t: unknown): t is ConversationTarget {
  return fields(t, ['chatId', 'subjectId', 'path', 'role', 'host', 'sessionId', 'history']) &&
    [t.chatId, t.subjectId, t.path, t.role, t.history].every(present) &&
    AI_TASK_HOSTS.some(host => t.host === host) && (t.sessionId === null || present(t.sessionId))
}

export function sameDestination(a: ConversationTarget, b: ConversationTarget): boolean {
  return a.chatId === b.chatId && a.subjectId === b.subjectId && a.role === b.role && a.host === b.host
}

export function matches(saved: ConversationTarget, live: ConversationTarget): boolean {
  return sameDestination(saved, live) && saved.sessionId === live.sessionId && saved.history === live.history
}

function hasContent(value: Record<string, unknown>): boolean {
  return typeof value.text === 'string' && typeof value.needsImage === 'boolean' &&
    (value.text.length > 0 || value.needsImage)
}

function validRow(row: unknown): row is ConversationRow {
  return fields(row, ['id', 'text', 'needsImage', 'attempt', 'state']) && present(row.id) &&
    hasContent(row) && (present(row.text) || row.needsImage === true) &&
    typeof row.attempt === 'number' && Number.isSafeInteger(row.attempt) &&
    (row.state === 'waiting' ? row.attempt === 0 : row.state === 'unconfirmed' && row.attempt > 0)
}

export function validRecord(value: unknown, id: string): value is ConversationRecord {
  if (!fields(value, ['target', 'revision', 'draft', 'rows']) || !validTarget(value.target) ||
      value.target.chatId !== id || !present(value.revision)) return false
  const { draft, rows } = value
  return (draft === undefined || (fields(draft, ['text', 'needsImage']) && hasContent(draft))) &&
    Array.isArray(rows) && (draft !== undefined || rows.length > 0) && rows.every(validRow) &&
    new Set(rows.map(r => r.id)).size === rows.length
}
