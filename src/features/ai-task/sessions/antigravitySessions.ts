/**
 * Antigravity CLI sessions:
 * - Transcripts: ~/.gemini/antigravity-cli/brain/<uuid>/.system_generated/logs/transcript.jsonl
 * - Metadata DB: ~/.gemini/antigravity-cli/conversation_summaries.db
 *   (`conversation_summaries` table keyed by `conversation_id`, carrying
 *   `workspace_uris`, `title`, `preview`, `last_modified_time`).
 *
 * Every read is defensive: a missing DB, unreadable SQLite table, or changed
 * transcript format falls back cleanly instead of throwing. Verified on agy
 * v1.5.28.
 */

import type {
  AgentSessionFile,
  AgentSessionSource,
  AgentSessionSummary,
  SessionFileSystem,
} from './AgentSessionTypes'
import { checkedSessionId, isAgentSessionId, joinSessionPath } from './AgentSessionTypes'
import { preview, readJsonLineEnds, type JsonRecord } from './jsonLines'
import { forEachJsonLine, joinMessages } from './sessionText'

const SUMMARY_TABLE = 'conversation_summaries'
const SUMMARY_KEY = 'conversation_id'

function folderName(cwd: string): string {
  return cwd.replace(/[\\/]+$/u, '').split(/[\\/]/u).pop() || cwd
}

/** Convert a `file://` URI (POSIX or Windows) into a local directory path. */
function fileUriToPath(uri: string): string | null {
  const trimmed = uri.trim()
  if (trimmed.length === 0) return null
  if (!/^file:\/\//iu.test(trimmed)) return trimmed
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'file:') return null
    const decoded = decodeURIComponent(parsed.pathname)
    // Windows file URIs look like file:///C:/Users/... -> /C:/Users/...
    if (/^\/[A-Za-z]:\//u.test(decoded)) {
      return decoded.slice(1)
    }
    if (parsed.host && parsed.host.toLowerCase() !== 'localhost') {
      return `//${parsed.host}${decoded}`
    }
    return decoded
  } catch {
    return null
  }
}

/** Parse `workspace_uris` (`["file:///..."]`) and return the first usable path. */
export function parseAntigravityWorkspaceUri(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (typeof entry !== 'string') continue
        const converted = fileUriToPath(entry)
        if (converted) return converted
      }
      return null
    }
    if (typeof parsed === 'string') return fileUriToPath(parsed)
    return null
  } catch {
    return fileUriToPath(raw)
  }
}

/** Extract the user's own prompt text from a transcript line, stripping wrapper tags. */
function userText(line: JsonRecord): string | undefined {
  const type = line['type']
  if (type !== 'USER_INPUT' && type !== 'user_input') return undefined
  // Skip SDK/system injected user turns (e.g. Reason Network notifications).
  const source = line['source']
  if (typeof source === 'string' && source.startsWith('SYSTEM')) return undefined
  const raw = line['content']
  if (typeof raw !== 'string') return undefined
  const requestMatch = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/u.exec(raw)
  const extracted = (requestMatch ? requestMatch[1] : raw).trim()
  if (extracted.length === 0 || extracted.startsWith('<')) return undefined
  return extracted
}

/** Extract assistant reply text from a transcript line. */
function assistantText(line: JsonRecord): string | undefined {
  const type = line['type']
  if (
    type !== 'PLANNER_RESPONSE' &&
    type !== 'AGENT_RESPONSE' &&
    type !== 'agent_response'
  ) {
    return undefined
  }
  const raw = line['content']
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

async function readSummaryColumn(
  fs: SessionFileSystem,
  dbPath: string,
  column: string,
  id: string,
): Promise<string | undefined> {
  if (!fs.readSqliteTable) return undefined
  try {
    const rows = await fs.readSqliteTable(
      dbPath,
      { name: SUMMARY_TABLE, key: SUMMARY_KEY, value: column },
      [id],
    )
    const value = rows?.get(id)
    if (typeof value === 'string') return value
    if (value instanceof Uint8Array) return new TextDecoder('utf-8').decode(value)
    return undefined
  } catch {
    return undefined
  }
}

function parseModifiedTime(raw: string | undefined, fallbackMs: number): number {
  if (!raw || raw.trim().length === 0) return fallbackMs
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? parsed : fallbackMs
}

export const antigravitySessions: AgentSessionSource = {
  async listFiles(fs: SessionFileSystem): Promise<AgentSessionFile[]> {
    const home = fs.homeDirectory()
    if (!home) return []
    const brainRoot = joinSessionPath(home, '.gemini', 'antigravity-cli', 'brain')
    const files: AgentSessionFile[] = []
    for (const entry of await fs.listEntries(brainRoot)) {
      if (!entry.isDirectory || !isAgentSessionId(entry.name)) continue
      const path = joinSessionPath(
        brainRoot,
        entry.name,
        '.system_generated',
        'logs',
        'transcript.jsonl',
      )
      const stat = await fs.stat(path)
      if (!stat || stat.isDirectory) continue
      files.push({
        host: 'antigravity',
        id: entry.name,
        path,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      })
    }
    return files
  },

  async summarize(fs, file): Promise<AgentSessionSummary | null> {
    const home = fs.homeDirectory()
    if (!home) return null
    const dbPath = joinSessionPath(
      home,
      '.gemini',
      'antigravity-cli',
      'conversation_summaries.db',
    )
    const rawWorkspaces = await readSummaryColumn(fs, dbPath, 'workspace_uris', file.id)
    const cwd = parseAntigravityWorkspaceUri(rawWorkspaces)
    if (!cwd) return null

    const [dbTitle, dbPreview, dbModified] = await Promise.all([
      readSummaryColumn(fs, dbPath, 'title', file.id),
      readSummaryColumn(fs, dbPath, 'preview', file.id),
      readSummaryColumn(fs, dbPath, 'last_modified_time', file.id),
    ])

    let firstText: string | undefined
    let lastText: string | undefined
    try {
      const { head, tail } = await readJsonLineEnds(fs, file.path, file.size)
      firstText = head.map(userText).find((text) => text !== undefined)
      for (let index = tail.length - 1; index >= 0 && lastText === undefined; index -= 1) {
        lastText = assistantText(tail[index]) ?? userText(tail[index])
      }
    } catch {
      // Unreadable transcript degrades to metadata from conversation_summaries.db.
    }

    const trimmedTitle = dbTitle?.trim()
    const trimmedPreview = dbPreview?.trim()
    const effectiveFirst = firstText ?? (trimmedPreview || undefined)
    const title =
      (trimmedTitle && trimmedTitle.length > 0 ? trimmedTitle : undefined) ??
      (effectiveFirst ? preview(effectiveFirst, 80) : folderName(cwd))

    return {
      host: 'antigravity',
      id: file.id,
      path: file.path,
      cwd,
      title,
      ...(effectiveFirst ? { firstText: preview(effectiveFirst) } : {}),
      ...(lastText ? { lastText: preview(lastText) } : {}),
      updatedAt: parseModifiedTime(dbModified, file.mtimeMs),
    }
  },

  async conversationText(fs, file): Promise<string | null> {
    const messages: string[] = []
    try {
      await forEachJsonLine(
        fs,
        file.path,
        file.size,
        (raw) =>
          raw.includes('"USER_INPUT"') ||
          raw.includes('"PLANNER_RESPONSE"') ||
          raw.includes('"AGENT_RESPONSE"') ||
          raw.includes('"user_input"') ||
          raw.includes('"agent_response"'),
        (line) => {
          const text = userText(line) ?? assistantText(line)
          if (text) messages.push(text)
        },
      )
    } catch {
      return null
    }
    return joinMessages(messages)
  },

  resumeArgs: (id) => ['--resume', checkedSessionId(id)],
}
