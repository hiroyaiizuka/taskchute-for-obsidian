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
import { readJsonLineEnds, type JsonRecord } from './jsonLines'
import { folderName, lastMessage, sessionSummary } from './sessionSummary'
import { forEachJsonLine, joinMessages } from './sessionText'

const SUMMARY_TABLE = 'conversation_summaries'
const SUMMARY_KEY = 'conversation_id'
const USER_REQUEST_PATTERN = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/gu

interface SummaryTables {
  workspaces: Map<string, string>
  titles: Map<string, string>
  previews: Map<string, string>
  modifiedTimes: Map<string, string>
}

interface SummaryTableCacheEntry {
  dbPath: string
  /** Size and mtime of the database and its -wal file. */
  fingerprint: string
  promise: Promise<SummaryTables>
}

const summaryTableCache = new WeakMap<SessionFileSystem, SummaryTableCacheEntry>()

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

  let sawTag = false
  for (const match of raw.matchAll(USER_REQUEST_PATTERN)) {
    sawTag = true
    const candidate = match[1].trim()
    if (candidate.length === 0 || candidate.startsWith('Reason Network:')) continue
    return candidate
  }
  if (sawTag) return undefined

  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.startsWith('<') || trimmed.startsWith('Reason Network:')) {
    return undefined
  }
  return trimmed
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

function decodeSqliteValue(value: string | Uint8Array): string {
  return typeof value === 'string' ? value : new TextDecoder('utf-8').decode(value)
}

async function readSummaryTableColumn(
  fs: SessionFileSystem,
  dbPath: string,
  column: string,
): Promise<Map<string, string>> {
  const result = new Map<string, string>()
  if (!fs.readSqliteTable) return result
  try {
    const rows = await fs.readSqliteTable(dbPath, {
      name: SUMMARY_TABLE,
      key: SUMMARY_KEY,
      value: column,
    })
    if (!rows) return result
    for (const [key, value] of rows.entries()) {
      result.set(key, decodeSqliteValue(value))
    }
    return result
  } catch {
    return result
  }
}

async function loadAllSummaryTables(
  fs: SessionFileSystem,
  dbPath: string,
): Promise<SummaryTables> {
  const [workspaces, titles, previews, modifiedTimes] = await Promise.all([
    readSummaryTableColumn(fs, dbPath, 'workspace_uris'),
    readSummaryTableColumn(fs, dbPath, 'title'),
    readSummaryTableColumn(fs, dbPath, 'preview'),
    readSummaryTableColumn(fs, dbPath, 'last_modified_time'),
  ])
  return { workspaces, titles, previews, modifiedTimes }
}

async function getSummaryTables(
  fs: SessionFileSystem,
  dbPath: string,
): Promise<SummaryTables> {
  if (!fs.readSqliteTable) {
    return {
      workspaces: new Map(),
      titles: new Map(),
      previews: new Map(),
      modifiedTimes: new Map(),
    }
  }
  const fingerprint = await summaryDbFingerprint(fs, dbPath)
  if (fingerprint) {
    const cached = summaryTableCache.get(fs)
    if (cached && cached.dbPath === dbPath && cached.fingerprint === fingerprint) {
      return cached.promise
    }
    const promise = loadAllSummaryTables(fs, dbPath)
    summaryTableCache.set(fs, { dbPath, fingerprint, promise })
    return promise
  }
  // When stat(dbPath) returns null (e.g. test mocks that only stub
  // readSqliteTable), still read the DB without skipping.
  return loadAllSummaryTables(fs, dbPath)
}

/** The summary database's size and time, its -wal file's included; null when there is no database. */
async function summaryDbFingerprint(fs: SessionFileSystem, dbPath: string): Promise<string | null> {
  const stat = await fs.stat(dbPath).catch(() => null)
  if (!stat || stat.isDirectory) return null
  // In WAL mode a commit may touch only the -wal file until a checkpoint.
  const wal = await fs.stat(`${dbPath}-wal`).catch(() => null)
  return [stat.size, stat.mtimeMs, wal?.size ?? -1, wal?.mtimeMs ?? -1].join(':')
}

function summaryDbPath(home: string): string {
  return joinSessionPath(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db')
}

/** Every message of the conversation, in order. */
async function conversationMessagesOf(fs: SessionFileSystem, file: AgentSessionFile): Promise<string[] | null> {
  let targetPath = file.path
  let targetSize = file.size
  if (/[\\/]transcript\.jsonl$/u.test(file.path)) {
    const fullPath = file.path.replace(/transcript\.jsonl$/u, 'transcript_full.jsonl')
    const fullStat = await fs.stat(fullPath).catch(() => null)
    if (fullStat && !fullStat.isDirectory) {
      targetPath = fullPath
      targetSize = fullStat.size
    }
  }

  const messages: string[] = []
  try {
    await forEachJsonLine(
      fs,
      targetPath,
      targetSize,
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
  return messages
}

export const antigravitySessions: AgentSessionSource = {
  async listFiles(fs: SessionFileSystem): Promise<AgentSessionFile[]> {
    const home = fs.homeDirectory()
    if (!home) return []
    const brainRoot = joinSessionPath(home, '.gemini', 'antigravity-cli', 'brain')
    // Titles and folders come from the summary database, which changes without the transcript.
    const revision = await summaryDbFingerprint(fs, summaryDbPath(home))
    const files: AgentSessionFile[] = []
    for (const entry of await fs.listEntries(brainRoot)) {
      if (!entry.isDirectory || !isAgentSessionId(entry.name)) continue
      const logsDir = joinSessionPath(brainRoot, entry.name, '.system_generated', 'logs')
      // The full transcript first: it is what the conversation search reads, so its
      // size and time are what tell the kept text is stale.
      let chosen: { path: string; size: number; mtimeMs: number } | null = null
      for (const name of ['transcript_full.jsonl', 'transcript.jsonl']) {
        const path = joinSessionPath(logsDir, name)
        const stat = await fs.stat(path)
        if (stat && !stat.isDirectory) {
          chosen = { path, size: stat.size, mtimeMs: stat.mtimeMs }
          break
        }
      }
      if (!chosen) continue
      files.push({ host: 'antigravity', id: entry.name, ...chosen, ...(revision ? { revision } : {}) })
    }
    return files
  },

  async lastMessageAt(fs, file): Promise<number | null> {
    // The transcript's lines carry no time: the summary database's is the conversation's.
    const home = fs.homeDirectory()
    if (!home) return null
    const raw = (await getSummaryTables(fs, summaryDbPath(home))).modifiedTimes.get(file.id)
    const time = raw ? Date.parse(raw) : Number.NaN
    return Number.isFinite(time) ? time : null
  },

  async summarize(fs, file): Promise<AgentSessionSummary | null> {
    const home = fs.homeDirectory()
    if (!home) return null
    const tables = await getSummaryTables(fs, summaryDbPath(home))
    const rawWorkspaces = tables.workspaces.get(file.id)
    const cwd = parseAntigravityWorkspaceUri(rawWorkspaces)
    if (!cwd) return null

    const dbTitle = tables.titles.get(file.id)
    const dbPreview = tables.previews.get(file.id)

    let firstText: string | undefined
    let lastText: string | undefined
    try {
      const { head, tail } = await readJsonLineEnds(fs, file.path, file.size)
      firstText = head.map(userText).find((text) => text !== undefined)
      lastText = lastMessage(tail, assistantText, userText)
    } catch {
      // Unreadable transcript degrades to metadata from conversation_summaries.db.
    }

    return sessionSummary(file, {
      cwd,
      name: dbTitle,
      firstText: firstText ?? (dbPreview?.trim() || undefined),
      lastText,
      fallbackTitle: folderName(cwd),
    })
  },

  async conversationText(fs, file): Promise<string | null> {
    const messages = await conversationMessagesOf(fs, file)
    return messages ? joinMessages(messages) : null
  },

  conversationMessages: conversationMessagesOf,

  resumeArgs: (id) => [`--resume=${checkedSessionId(id)}`],
}
