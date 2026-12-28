import { parseYaml, stringifyYaml } from 'obsidian'
import type { BotAnswerVia, BotItemExchange } from './botTypes'

export interface NoteParts {
  fields: Record<string, unknown>
  body: string
}

/**
 * A Bot's notes are read whole rather than from the metadata cache, which
 * learns of a note only a moment after it was written. Null when its fields
 * cannot be read, so that they are not written over.
 */
export function readNoteParts(text: string): NoteParts | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(text)
  if (!match) return null
  let fields: unknown
  try {
    fields = parseYaml(match[1])
  } catch {
    return null
  }
  if (typeof fields !== 'object' || fields === null) return null
  return { fields: fields as Record<string, unknown>, body: match[2].trim() }
}

export function writeNoteParts({ fields, body }: NoteParts): string {
  return `---\n${stringifyYaml(fields).trimEnd()}\n---\n${body.trim() ? `${body.trim()}\n` : ''}`
}

/** A string field, or null. YAML reads a bare time as a date. */
export function textField(fields: Record<string, unknown>, key: string): string | null {
  const value = fields[key]
  if (value instanceof Date) return value.toISOString()
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

export function countField(fields: Record<string, unknown>, key: string): number {
  const value = fields[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

export function viaField(fields: Record<string, unknown>): BotAnswerVia | null {
  const value = fields['answeredVia']
  return value === 'ui' || value === 'cli' ? value : null
}

/**
 * Reads structured exchanges recorded on an item note. An older note (or an
 * external CLI edit) that only wrote top-level `answer` keeps that user turn
 * without guessing any Bot reply from `runs/*.md`.
 */
export function readItemExchanges(fields: Record<string, unknown>): BotItemExchange[] {
  const inProgress = fields['status'] === 'in_progress'
  const raw = fields['exchanges']
  const list: BotItemExchange[] = []
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry !== 'object' || entry === null) continue
      const record = entry as Record<string, unknown>
      const answer = textField(record, 'answer')
      const id = textField(record, 'id')
      if (!answer || !id) continue
      const answeredAt = textField(record, 'answeredAt') ?? ''
      list.push({
        id,
        answer,
        answeredAt,
        answeredVia: viaField(record),
        pending: inProgress && record['pending'] === true && !textField(record, 'reply'),
        reply: textField(record, 'reply'),
        repliedAt: textField(record, 'repliedAt'),
        movedTo: textField(record, 'movedTo'),
      })
    }
  }
  const topAnswer = textField(fields, 'answer')
  const last = list[list.length - 1]
  const answeredAt = textField(fields, 'answeredAt') ?? ''
  if (topAnswer && (!last || (inProgress && (last.answer !== topAnswer || last.answeredAt !== answeredAt)))) {
    list.push({
      id: `legacy:${textField(fields, 'itemId') ?? ''}:${list.length}:${answeredAt}:${topAnswer}`,
      answer: topAnswer,
      answeredAt,
      answeredVia: viaField(fields),
      pending: inProgress,
      reply: null,
      repliedAt: null,
      movedTo: null,
    })
  }
  return list
}
