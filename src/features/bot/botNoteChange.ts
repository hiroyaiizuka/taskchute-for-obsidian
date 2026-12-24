import { textOf } from '@/utils/aiAnswer'
import { safeNoteName } from '@/utils/safeNoteName'
import { MAX_NOTE_LINE } from './botPrompt'
import { AGENTS_NOTE, MEMORY_NOTE, SKILLS_FOLDER, SOUL_NOTE } from './botNoteNames'

const MAX_LINES = 6
const MAX_SKILLS = 3
const MAX_SKILL = 6000

/** What a Bot wants in a note of its own. */
export type NoteChange =
  | { note: string; add: readonly string[]; remove: readonly string[] }
  /** The whole text of a skill. */
  | { note: string; text: string }

/** What was written, as it has to be known to take it back. */
export type WrittenNote =
  | { note: string; added: readonly string[]; removed: readonly string[] }
  /** `before` is null where there was no such skill. */
  | { note: string; text: string; before: string | null }

/** What the block says; null when it is not one. One entry that is wrong does not take the others along. */
export function readNoteChanges(code: string): NoteChange[] | null {
  let value: unknown
  try {
    value = JSON.parse(code)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const said = value as Record<string, unknown>
  const changes: NoteChange[] = []
  for (const note of [SOUL_NOTE, AGENTS_NOTE, MEMORY_NOTE]) {
    const change = said[note]
    if (typeof change !== 'object' || change === null) continue
    const { add, remove } = change as Record<string, unknown>
    const lines = { add: linesOf(add), remove: linesOf(remove) }
    if (lines.add.length + lines.remove.length > 0) changes.push({ note, ...lines })
  }
  const { skills } = said
  for (const skill of Array.isArray(skills) ? (skills as unknown[]).slice(0, MAX_SKILLS) : []) {
    if (typeof skill !== 'object' || skill === null) continue
    const { name, text } = skill as Record<string, unknown>
    const file = typeof name === 'string' ? safeNoteName(name).trim() : ''
    if (!file || typeof text !== 'string' || text.trim() === '' || text.length > MAX_SKILL) continue
    changes.push({ note: `${SKILLS_FOLDER}/${file}.md`, text: `${text.trim()}\n` })
  }
  return changes
}

function linesOf(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.flatMap((line) => bare(textOf(line, MAX_NOTE_LINE) ?? '') || []))].slice(0, MAX_LINES)
}

/** A line of a list without what makes it one. */
function bare(line: string): string {
  return line.trim().replace(/^[-*+]\s+/u, '')
}

/** `text` with the lines taken out and put at its end, and those that this really did. */
export function changeLines(text: string, add: readonly string[], remove: readonly string[]): { text: string; added: string[]; removed: string[] } {
  const removed: string[] = []
  const kept = text.split('\n').filter((line) => {
    const said = bare(line)
    if (said === '' || !remove.includes(said)) return true
    removed.push(said)
    return false
  })
  const known = new Set(kept.map(bare))
  const added = add.filter((line) => !known.has(line))
  if (added.length + removed.length === 0) return { text, added, removed }
  const before = kept.join('\n').trimEnd()
  const isList = /^[-*+]\s/u.test(before.slice(before.lastIndexOf('\n') + 1).trim())
  const list = added.map((line) => `- ${line}`).join('\n')
  const parts = [before, list].filter((part) => part !== '')
  return { text: parts.length === 0 ? '' : `${parts.join(isList ? '\n' : '\n\n')}\n`, added, removed }
}
