import { parseYaml, stringifyYaml } from 'obsidian'

export interface NoteParts {
  fields: Record<string, unknown>
  body: string
}

/**
 * A Bot's notes are read whole rather than from the metadata cache, which
 * learns of a note only a moment after it was written.
 */
export function readNoteParts(text: string): NoteParts {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(text)
  if (!match) return { fields: {}, body: text.trim() }
  let fields: unknown
  try {
    fields = parseYaml(match[1])
  } catch {
    fields = null
  }
  return {
    fields: typeof fields === 'object' && fields !== null ? (fields as Record<string, unknown>) : {},
    body: match[2].trim(),
  }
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
