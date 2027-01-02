/**
 * AI Task - a past conversation as its agent's own file holds it
 *
 * The readers turn the lines into the updates the agent's adapter sends when
 * it replays the session, so that the conversation can be shown without
 * starting the agent. What may have been said in a form a reader does not know
 * is never left out in silence: a `GAP` stands in its place. When it is not
 * certain which lines are the conversation, all of it is left to the agent.
 */

import type { ContentBlock, SessionUpdate, ToolCallContent } from '@agentclientprotocol/sdk'
import type { AgentSessionFile, SessionFileSystem } from './AgentSessionTypes'
import { isRecord, type JsonRecord } from './jsonLines'
import { forEachJsonLine } from './sessionText'

export function unknownForm(what: string): never {
  throw new Error(`Unknown form in a session file: ${what}`)
}

/** What was said is in a file that is not known. */
export class UnknownPlace extends Error {}

/** Stands where something of the conversation could not be read. Known by being this object. */
export const GAP: SessionUpdate = { sessionUpdate: 'session_info_update' }
/** Stands before and after what the user sent while the agent worked, which is a message of its own. */
export const NEXT_MESSAGE: SessionUpdate = { sessionUpdate: 'session_info_update' }

/** What `read` gives; `instead` and a gap when it finds a form it does not know. */
export function orGap(read: () => SessionUpdate[], instead: SessionUpdate[] = []): SessionUpdate[] {
  try {
    return read()
  } catch {
    return [...instead, GAP]
  }
}

/** Whether a line of a kind that is not known may hold something that was said. */
export function mayHoldWords(value: unknown): boolean {
  return isRecord(value) && ['message', 'prompt', 'text', 'content', 'item', 'origin'].some((key) => Boolean(value[key]))
}

/** What `updatesOf` makes of the lines of the file; null when nothing can be shown, or not for certain. Rejects when it cannot be read. */
export async function readConversation(
  fs: SessionFileSystem,
  file: AgentSessionFile,
  updatesOf: (rows: JsonRecord[]) => SessionUpdate[],
): Promise<SessionUpdate[] | null> {
  let lines = 0
  let lastRead = 0
  const rows: JsonRecord[] = []
  const accept = () => {
    lines += 1
    return true
  }
  await forEachJsonLine(fs, file.path, file.size, accept, (row) => {
    lastRead = lines
    rows.push(row)
  })
  try {
    if (rows.length === 0 && lines > 0) return null
    const updates = updatesOf(rows)
    // The last line may still be on its way into the file.
    if (rows.length < lastRead) updates.push(GAP)
    return updates.includes(GAP) && updates.every((each) => each === GAP || each === NEXT_MESSAGE) ? null : updates
  } catch (error) {
    if (error instanceof UnknownPlace) throw error
    return null
  }
}

/** The string at `key`; undefined when there is none. */
export function stringAt(record: JsonRecord, key: string): string | undefined {
  const value = record[key]
  if (value === undefined || value === null) return undefined
  return typeof value === 'string' ? value : unknownForm(key)
}

/** The number at `key`; undefined when there is none. */
export function numberAt(record: JsonRecord, key: string): number | undefined {
  const value = record[key]
  if (value === undefined || value === null) return undefined
  return typeof value === 'number' ? value : unknownForm(key)
}

export function recordAt(record: JsonRecord, key: string): JsonRecord {
  const value = record[key]
  return isRecord(value) ? value : unknownForm(key)
}

export function recordsAt(record: JsonRecord, key: string): JsonRecord[] {
  const value = record[key]
  return Array.isArray(value) && value.every(isRecord) ? value : unknownForm(key)
}

export function textChunk(
  sessionUpdate: 'user_message_chunk' | 'agent_message_chunk' | 'agent_thought_chunk',
  text: string,
): SessionUpdate[] {
  return text === '' ? [] : [{ sessionUpdate, content: { type: 'text', text } }]
}

export function shown(content: ContentBlock): ToolCallContent {
  return { type: 'content', content }
}

export function shownText(text: string): ToolCallContent {
  return shown({ type: 'text', text })
}
