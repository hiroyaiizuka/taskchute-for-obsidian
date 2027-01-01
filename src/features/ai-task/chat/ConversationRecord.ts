import { AI_TASK_HOSTS, type AiTaskHost, type Row } from '../types'
import type { ChatDraft } from './ChatConversation'

export interface ConversationTarget {
  chatId: string
  /** Stable across renames, different even for a replacement at the same path. */
  subjectId: string
  path: string
  role: string
  host: AiTaskHost
  sessionId: string | null
  /** A caller-verified version of the conversation history, or '' when unknown. */
  history: string
}

export interface ConversationDraft {
  text: string
  needsImage: boolean
  notes?: Row['notes']
  /** A different row was authorized against newer evidence. */
  requiresConfirmation?: true
}

export interface ConversationRow extends ConversationDraft {
  id: string
  attempt: number
  state: 'waiting' | 'unconfirmed'
}

export interface ConversationRecord {
  target: ConversationTarget
  /** An existing chat opened while its session was unavailable is never a new reservation. */
  needsSession?: true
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
    [t.chatId, t.subjectId, t.path, t.role].every(present) && (t.history === '' || present(t.history)) &&
    AI_TASK_HOSTS.some(host => t.host === host) && (t.sessionId === null || present(t.sessionId))
}

export function sameDestination(a: ConversationTarget, b: ConversationTarget): boolean {
  return a.chatId === b.chatId && a.subjectId === b.subjectId && a.role === b.role && a.host === b.host
}

export function matches(saved: ConversationTarget, live: ConversationTarget): boolean {
  return sameDestination(saved, live) && saved.sessionId === live.sessionId && saved.history === live.history
}

type Note = NonNullable<Row['notes']>[number]

function validNote(value: unknown): value is Note {
  return fields(value, ['kind', 'path', 'name', 'folder']) && value.kind === 'note' &&
    present(value.path) && typeof value.name === 'string' && (value.folder === undefined || value.folder === true)
}

export type ConversationInput = Pick<Row, 'text' | 'notes' | 'hasImage'> &
  Partial<Pick<ChatDraft, 'attachments' | 'hadImages'>> & { needsImage?: boolean }

export function draftOf(input: ConversationInput): ConversationDraft | undefined {
  const { text, attachments, notes, hadImages, hasImage, needsImage } = input
  if ((attachments !== undefined && notes !== undefined) ||
      [attachments, notes].some(list => list !== undefined && !Array.isArray(list)) ||
      [hadImages, hasImage, needsImage].some(flag => flag !== undefined && typeof flag !== 'boolean')) {
    throw new Error('Invalid attachment metadata')
  }
  const saved: Note[] = []
  let image = !!(needsImage || hadImages || hasImage)
  for (const item of attachments ?? notes ?? []) {
    if (item.kind === 'image' && attachments !== undefined) {
      image = true
      continue
    }
    if (item.kind !== 'note') throw new Error('Invalid attachment kind')
    const { kind, path, name, folder } = item
    const note = { kind, path, name, ...(folder === undefined ? {} : { folder }) }
    if (!validNote(note)) throw new Error('Invalid note')
    saved.push(note)
  }
  if (text !== '' || image || saved.length) return { text, needsImage: image, ...(saved.length ? { notes: saved } : {}) }
}

function hasContent(value: Record<string, unknown>): boolean {
  return typeof value.text === 'string' && typeof value.needsImage === 'boolean' &&
    (value.requiresConfirmation === undefined || value.requiresConfirmation === true) &&
    (value.notes === undefined || (Array.isArray(value.notes) && value.notes.length > 0 && value.notes.every(validNote))) &&
    (value.text.length > 0 || value.needsImage || value.notes !== undefined)
}

function validRow(row: unknown): row is ConversationRow {
  return fields(row, ['id', 'text', 'needsImage', 'notes', 'attempt', 'state', 'requiresConfirmation']) && present(row.id) &&
    hasContent(row) && (present(row.text) || row.needsImage === true || row.notes !== undefined) &&
    typeof row.attempt === 'number' && Number.isSafeInteger(row.attempt) &&
    (row.state === 'waiting' ? row.attempt === 0 : row.state === 'unconfirmed' && row.attempt > 0)
}

export function validRecord(value: unknown, id: string): value is ConversationRecord {
  if (!fields(value, ['target', 'revision', 'draft', 'rows', 'needsSession']) || !validTarget(value.target) ||
      (value.needsSession !== undefined && (value.needsSession !== true || value.target.sessionId !== null)) ||
      value.target.chatId !== id || !present(value.revision)) return false
  const { draft, rows } = value
  return (draft === undefined || (fields(draft, ['text', 'needsImage', 'notes', 'requiresConfirmation']) && hasContent(draft))) &&
    Array.isArray(rows) && (draft !== undefined || rows.length > 0) && rows.every(validRow) &&
    new Set(rows.map(r => r.id)).size === rows.length
}
