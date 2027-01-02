/**
 * AI Task - a past conversation as its agent's own file holds it
 *
 * The readers turn the lines into the updates the agent's adapter sends when
 * it replays the session, so that the conversation can be shown without
 * starting the agent. A form a reader does not know by name throws: the
 * conversation is then left to the agent, never shown with a gap.
 */

import type { ContentBlock, SessionUpdate, ToolCallContent } from '@agentclientprotocol/sdk'
import type { AgentSessionFile, SessionFileSystem } from './AgentSessionTypes'
import { isRecord, type JsonRecord } from './jsonLines'
import { forEachJsonLine } from './sessionText'

export function unknownForm(what: string): never {
  throw new Error(`Unknown form in a session file: ${what}`)
}

/** What `updatesOf` makes of every line of the file; null when a line cannot be read or has a form it does not know. */
export async function readConversation(
  fs: SessionFileSystem,
  file: AgentSessionFile,
  updatesOf: (rows: JsonRecord[]) => SessionUpdate[],
): Promise<SessionUpdate[] | null> {
  try {
    let lines = 0
    const rows: JsonRecord[] = []
    const accept = () => {
      lines += 1
      return true
    }
    await forEachJsonLine(fs, file.path, file.size, accept, (row) => rows.push(row))
    return rows.length === lines ? updatesOf(rows) : null
  } catch {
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
