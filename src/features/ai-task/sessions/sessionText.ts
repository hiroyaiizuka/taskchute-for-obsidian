/**
 * AI Task - the whole conversation of a session, as text to search
 *
 * Full-text search reads every line of a session file once, which for a
 * Claude Code session can mean tens of MB, almost all of it tool output.
 * The file is read a chunk at a time (never whole), and a line is only parsed
 * when a cheap look at the raw text says it may hold a message: JSON.parse is
 * what makes a full read slow, and a tool result is never searched.
 */

import type { SessionFileSystem } from './AgentSessionTypes'
import { withoutUnseenOrCut } from '../chat/unseen'
import { isRecord, type JsonRecord } from './jsonLines'

/** Bytes read at a time; grows for a line longer than this. */
export const TEXT_CHUNK_BYTES = 1024 * 1024

const encoder = new TextEncoder()

/**
 * Calls `onRecord` for each JSON line of the file that `accept` lets through,
 * reading `chunkBytes` at a time. A chunk ends at its last complete line, so
 * neither a line nor a multibyte character is ever cut.
 */
export async function forEachJsonLine(
  fs: SessionFileSystem,
  path: string,
  size: number,
  accept: (rawLine: string) => boolean,
  onRecord: (record: JsonRecord) => void,
  chunkBytes = TEXT_CHUNK_BYTES,
): Promise<void> {
  const handle = (line: string) => {
    if (line.length === 0 || !accept(line)) return
    try {
      const parsed: unknown = JSON.parse(line)
      if (isRecord(parsed)) onRecord(parsed)
    } catch {
      // A line in a format this plugin does not know: skip it.
    }
  }
  let position = 0
  let length = chunkBytes
  while (position < size) {
    const last = position + length >= size
    const text = await fs.readRange(path, position, last ? size - position : length)
    if (last) {
      for (const line of text.split('\n')) handle(line)
      return
    }
    const end = text.lastIndexOf('\n')
    if (end < 0) {
      // One line longer than the chunk: read more of it at once.
      length *= 2
      continue
    }
    const complete = text.slice(0, end)
    for (const line of complete.split('\n')) handle(line)
    position += encoder.encode(complete).length + 1
    length = chunkBytes
  }
}

/** For what an older line must not answer: a message with pictures is read whole, however long. */
export const WHOLE_LINES = [undefined, Infinity] as const

/** Bytes read first from the end of a file when looking for its newest line; doubles while there are more to read. */
const LAST_LINE_CHUNK_BYTES = 64 * 1024
const LAST_LINE_MAX_CHUNK_BYTES = 4 * 1024 * 1024

/**
 * What `pick` makes of the newest JSON line of the file that `accept` lets
 * through and `pick` does not turn down, reading backwards from the end as far
 * as it takes (to the start of the file at most); undefined when no line has it.
 * A line longer than `maxChunkBytes` is passed by.
 */
export async function lastJsonLine<T>(
  fs: SessionFileSystem,
  path: string,
  size: number,
  accept: (rawLine: string) => boolean,
  pick: (record: JsonRecord) => T | undefined,
  chunkBytes = LAST_LINE_CHUNK_BYTES,
  maxChunkBytes = LAST_LINE_MAX_CHUNK_BYTES,
): Promise<T | undefined> {
  let end = size
  let length = chunkBytes
  // Set while stepping back through one line longer than the cap: the rest
  // of it, up to the next newline found, is dropped unread.
  let skipping = false
  while (end > 0) {
    const start = Math.max(0, end - length)
    const text = await fs.readRange(path, start, end - start)
    // Unless the read starts the file, its first line may be cut: it is read whole next time.
    const cut = start > 0 ? text.indexOf('\n') : -1
    if (start > 0 && cut < 0) {
      if (length < maxChunkBytes && !skipping) {
        length = Math.min(length * 2, maxChunkBytes)
      } else {
        // A line longer than the cap (a large tool output or image): not
        // worth reading whole, so step back past it.
        skipping = true
        end -= leastBytes(text)
      }
      continue
    }
    const lines = text.slice(cut + 1).split('\n')
    if (skipping) {
      lines.pop()
      skipping = false
    }
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index]
      if (line.length === 0 || !accept(line)) continue
      try {
        const parsed: unknown = JSON.parse(line)
        const value = isRecord(parsed) ? pick(parsed) : undefined
        if (value !== undefined) return value
      } catch {
        // A line in a format this plugin does not know: skip it.
      }
    }
    if (start === 0) return undefined
    end -= leastBytes(text.slice(cut))
    length = Math.min(length * 2, maxChunkBytes)
  }
  return undefined
}

/**
 * The fewest bytes `text` can have been decoded from. A byte that is not
 * UTF-8 decodes to U+FFFD, which is 3 bytes again, so each U+FFFD counts as
 * 1. Stepping back by no more than this keeps the line before whole; the
 * next read may then end a little past it, inside lines already looked at.
 */
function leastBytes(text: string): number {
  let replaced = 0
  for (let index = text.indexOf('\uFFFD'); index >= 0; index = text.indexOf('\uFFFD', index + 1)) replaced += 1
  return encoder.encode(text).length - 2 * replaced
}

/** The time a line's `timestamp` (ISO 8601) names, or undefined when it has none. */
export function lineTime(line: JsonRecord): number | undefined {
  const value = line['timestamp']
  const time = typeof value === 'string' ? Date.parse(value) : Number.NaN
  return Number.isFinite(time) ? time : undefined
}

/** Joins the messages of a conversation into one searchable text. */
export function joinMessages(messages: readonly string[]): string {
  return messages.map((message) => withoutUnseenOrCut(message).trim()).filter((message) => message.length > 0).join('\n')
}

/** The text around the first place `word` occurs, for the list. */
export function snippetAround(text: string, lower: string, word: string, before = 40, after = 100): string | undefined {
  const at = lower.indexOf(word)
  if (at < 0) return undefined
  // toLowerCase keeps the length for the scripts that matter here; if it did
  // not, cut the lowered text rather than misplace the cut in the original.
  const source = lower.length === text.length ? text : lower
  const start = Math.max(0, at - before)
  const end = Math.min(source.length, at + word.length + after)
  const flat = source.slice(start, end).replace(/\s+/gu, ' ').trim()
  return `${start > 0 ? '…' : ''}${flat}${end < source.length ? '…' : ''}`
}
