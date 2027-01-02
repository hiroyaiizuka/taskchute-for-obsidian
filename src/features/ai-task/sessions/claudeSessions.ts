/**
 * Claude Code sessions: ~/.claude/projects/<folder>/<session id>.jsonl
 *
 * The folder name encodes the working directory lossily (on Windows both
 * `C--Users-…` and `c--Users-…` occur), so the directory is taken from the
 * `cwd` the lines carry instead. Only `user`, `assistant`, `ai-title` and
 * `custom-title` lines are read; every other line type (there are dozens,
 * and new ones appear) is skipped. Full-text search reads the user's and the
 * agent's words only, never tool results. Showing a conversation reads every
 * line (see claudeConversation). Verified on 2.1.296.
 */

import type { AgentSessionFile, AgentSessionSource, AgentSessionSummary, LastMode, SessionFileSystem } from './AgentSessionTypes'
import { checkedSessionId, isAgentSessionId, joinSessionPath } from './AgentSessionTypes'
import { claudeUpdates } from './claudeConversation'
import { readConversation } from './conversationRecords'
import { isRecord, readJsonLineEnds, type JsonRecord } from './jsonLines'
import { lastMessage, sessionSummary } from './sessionSummary'
import { forEachJsonLine, joinMessages, lastJsonLine, WHOLE_LINES, lineTime } from './sessionText'

/** Text the user typed: a string, or text blocks (tool results and wrapped commands are not). */
function userText(line: JsonRecord): string | undefined {
  if (line['type'] !== 'user' || line['isMeta'] === true) return undefined
  const message = line['message']
  if (!isRecord(message)) return undefined
  const content = message['content']
  const text =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content
          .filter((block): block is JsonRecord => isRecord(block) && block['type'] === 'text')
          .map((block) => (typeof block['text'] === 'string' ? block['text'] : ''))
          .join('\n')
        : ''
  const trimmed = text.trim()
  // Slash commands and system notes arrive wrapped in <tags>.
  if (trimmed.length === 0 || trimmed.startsWith('<')) return undefined
  return trimmed
}

function assistantText(line: JsonRecord): string | undefined {
  if (line['type'] !== 'assistant') return undefined
  const message = line['message']
  if (!isRecord(message) || !Array.isArray(message['content'])) return undefined
  const text = message['content']
    .filter((block): block is JsonRecord => isRecord(block) && block['type'] === 'text')
    .map((block) => (typeof block['text'] === 'string' ? block['text'] : ''))
    .join('\n')
    .trim()
  return text.length > 0 ? text : undefined
}

/** A line that may hold a message; a user line that carries a tool result is tool output, often huge. */
function mayBeMessage(raw: string): boolean {
  return raw.includes('"type":"assistant"') || (raw.includes('"type":"user"') && !raw.includes('"type":"tool_result"'))
}

/** As the adapter reads it when it resumes: the CLI's own `permission-mode` lines can disagree. */
function mayTellMode(raw: string): boolean {
  return raw.includes('"permissionMode"') || raw.includes('"plan_mode_exit"') || raw.includes('"human"')
}

function messageOf(line: JsonRecord): string | undefined {
  return userText(line) ?? assistantText(line)
}

function lastString(lines: JsonRecord[], type: string, key: string): string | undefined {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]
    if (line['type'] === type && typeof line[key] === 'string' && line[key].trim()) return line[key].trim()
  }
  return undefined
}

/** Says where the session was rewound to, which the adapter follows. */
const rewindPath = (path: string): string => joinSessionPath(path.slice(0, -'.jsonl'.length), 'rewind.json')

/** Every message of the conversation, in order. */
async function conversationMessagesOf(fs: SessionFileSystem, file: AgentSessionFile): Promise<string[]> {
  const messages: string[] = []
  await forEachJsonLine(fs, file.path, file.size, mayBeMessage, (line) => {
    const text = messageOf(line)
    if (text) messages.push(text)
  })
  return messages
}

export const claudeSessions: AgentSessionSource = {
  async listFiles(fs: SessionFileSystem): Promise<AgentSessionFile[]> {
    const home = fs.homeDirectory()
    if (!home) return []
    const root = joinSessionPath(home, '.claude', 'projects')
    const files: AgentSessionFile[] = []
    for (const folder of await fs.listEntries(root)) {
      if (!folder.isDirectory) continue
      const dir = joinSessionPath(root, folder.name)
      for (const entry of await fs.listEntries(dir)) {
        if (!entry.isFile || !entry.name.endsWith('.jsonl')) continue
        // The name is the id `--resume` is given: only a session id is listed.
        const id = entry.name.slice(0, -'.jsonl'.length)
        if (!isAgentSessionId(id)) continue
        const path = joinSessionPath(dir, entry.name)
        const stat = await fs.stat(path)
        if (!stat) continue
        files.push({ host: 'claude', id, path, size: stat.size, mtimeMs: stat.mtimeMs })
      }
    }
    return files
  },

  async lastMessageAt(fs, file): Promise<number | null> {
    const time = await lastJsonLine(fs, file.path, file.size, mayBeMessage, (line) => (messageOf(line) ? lineTime(line) : undefined))
    return time ?? null
  },

  async summarize(fs, file): Promise<AgentSessionSummary | null> {
    const { head, tail } = await readJsonLineEnds(fs, file.path, file.size)
    const all = [...head, ...tail]
    const cwd = all.map((line) => line['cwd']).find((value): value is string => typeof value === 'string' && value.length > 0)
    if (!cwd) return null
    const firstText = head.map(userText).find((text) => text !== undefined)
    const name =
      lastString(tail, 'custom-title', 'customTitle') ??
      lastString(head, 'custom-title', 'customTitle') ??
      lastString(tail, 'ai-title', 'aiTitle') ??
      lastString(head, 'ai-title', 'aiTitle')
    return sessionSummary(file, { cwd, name, firstText, lastText: lastMessage(tail, assistantText, userText) })
  },

  async conversationText(fs, file): Promise<string | null> {
    return joinMessages(await conversationMessagesOf(fs, file))
  },

  conversationMessages: conversationMessagesOf,

  async conversationUpdates(fs, file, cwd) {
    return (await fs.stat(rewindPath(file.path))) ? null : readConversation(fs, file, (rows) => claudeUpdates(rows, cwd))
  },

  async lastMode(fs, file) {
    let leftPlan = false
    const last = await lastJsonLine<LastMode>(fs, file.path, file.size, mayTellMode, (line) => {
      if (line['isSidechain'] === true) return undefined
      // Of leaving a plan only that it was left is written, not what came after.
      if (isRecord(line['attachment']) && line['attachment']['type'] === 'plan_mode_exit') leftPlan = true
      if (line['type'] !== 'user') return undefined
      const own = line['permissionMode']
      const at = lineTime(line)
      if (typeof own === 'string' && own.trim()) return { mode: own.trim(), at }
      // Each message of the person says it: an older one does not speak for this.
      return isRecord(line['origin']) && line['origin']['kind'] === 'human' ? { at } : undefined
    }, ...WHOLE_LINES)
    return leftPlan && last?.mode === 'plan' ? { at: last.at } : last
  },

  besidePath: rewindPath,

  resumeArgs: (id) => ['--resume', checkedSessionId(id)],
}
