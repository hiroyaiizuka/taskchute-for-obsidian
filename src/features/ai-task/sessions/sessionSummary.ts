/**
 * AI Task - the list entry every agent's session reader ends with
 *
 * Each reader only knows where its CLI keeps sessions and how one line reads;
 * turning what it found into a summary is the same for every agent.
 */

import type { AgentSessionFile, AgentSessionSummary } from './AgentSessionTypes'
import { withoutUnseenOrCut } from '../chat/unseen'
import { preview, type JsonRecord } from './jsonLines'

/** The last folder name of a path, for a session with nothing better to call it. */
export function folderName(cwd: string): string {
  return cwd.replace(/[\\/]+$/u, '').split(/[\\/]/u).pop() || cwd
}

/** The newest line's text that one of `readers` (tried in order) finds. */
export function lastMessage(
  lines: readonly JsonRecord[],
  ...readers: ReadonlyArray<(line: JsonRecord) => string | undefined>
): string | undefined {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    for (const read of readers) {
      const text = read(lines[index])
      if (text !== undefined) return text
    }
  }
  return undefined
}

/**
 * The list entry for `file`. The title is the CLI's own name for the session,
 * else the start of the first message, else `fallbackTitle`; null when none
 * of them exists.
 */
export function sessionSummary(
  file: AgentSessionFile,
  parts: {
    cwd: string
    name?: string
    firstText?: string
    lastText?: string
    fallbackTitle?: string
  },
): AgentSessionSummary | null {
  const [name, firstText, lastText] = [parts.name, parts.firstText, parts.lastText].map((text) => withoutUnseenOrCut(text ?? '').trim())
  const title = name || (firstText ? preview(firstText, 80) : parts.fallbackTitle)
  if (!title) return null
  return {
    host: file.host,
    id: file.id,
    path: file.path,
    cwd: parts.cwd,
    title,
    ...(firstText ? { firstText: preview(firstText) } : {}),
    ...(lastText ? { lastText: preview(lastText) } : {}),
  }
}
