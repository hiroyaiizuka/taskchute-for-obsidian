/**
 * AI Task - agent session history: shared shapes
 *
 * Each AI CLI keeps its own past sessions on this device (Claude Code under
 * ~/.claude, Codex under ~/.codex, Cursor under ~/.cursor). The history reads
 * those files directly — none of the CLIs offers a machine-readable list —
 * and never copies a conversation: it only keeps a short summary per file
 * for the list, and lets the CLI resume the session itself.
 */

import type { SessionUpdate } from '@agentclientprotocol/sdk'
import type { AiTaskHost } from '../types'

/** The few file operations the history needs, all read-only. */
export interface SessionFileSystem {
  homeDirectory(): string | undefined
  listEntries(path: string): Promise<Array<{ name: string; isFile: boolean; isDirectory: boolean }>>
  stat(path: string): Promise<{ size: number; mtimeMs: number; isDirectory: boolean } | null>
  /** Up to `length` bytes from `position`, decoded as UTF-8. */
  readRange(path: string, position: number, length: number): Promise<string>
  /**
   * The rows of a key/value table of a SQLite file (every row, or those whose
   * key is in `keys`); null when it cannot be read. Absent where the runtime
   * has no SQLite reader.
   */
  readSqliteTable?(
    path: string,
    table: { name: string; key: string; value: string },
    keys?: readonly string[],
  ): Promise<Map<string, string | Uint8Array> | null>
}

/** One session file found on disk, before it is read. */
export interface AgentSessionFile {
  host: AiTaskHost
  /** The id the CLI resumes the session by. */
  id: string
  path: string
  size: number
  mtimeMs: number
  /**
   * What else the summary is read from, when not only this file (Antigravity's
   * title database): a change here reads the summary again.
   */
  revision?: string
}

/** What the list shows for one session. */
export interface AgentSessionSummary {
  host: AiTaskHost
  id: string
  path: string
  /** The folder the session ran in. */
  cwd: string
  title: string
  /** The first thing the user asked, when the CLI's files hold it. */
  firstText?: string
  /** The last message of the conversation, when the CLI's files hold it. */
  lastText?: string
}

/** What a session's file says of the permission of its last message. */
export interface LastMode {
  /** By the agent's own name for it; not there when the file does not say it for certain. */
  mode?: string
  /** When that message was sent. */
  at?: number
}

/** How one agent's sessions are found, read, and resumed. */
export interface AgentSessionSource {
  listFiles(fs: SessionFileSystem): Promise<AgentSessionFile[]>
  /**
   * When the user or the agent last said something in the session, as the
   * CLI recorded it; null when the files do not say. The list is ordered by
   * it and shows it, because a session file also changes when nobody talks.
   */
  lastMessageAt(fs: SessionFileSystem, file: AgentSessionFile): Promise<number | null>
  /** null when the file cannot be read as a session (unknown or changed format). */
  summarize(fs: SessionFileSystem, file: AgentSessionFile): Promise<AgentSessionSummary | null>
  /**
   * Every message of the conversation (the user's and the agent's words, not
   * tool calls or their output), joined, for full-text search. null when the
   * file cannot be read as a session.
   */
  conversationText?(fs: SessionFileSystem, file: AgentSessionFile): Promise<string | null>
  /**
   * The same messages one by one, in order (the first is what the session
   * was started with). null when the file cannot be read as a session.
   */
  conversationMessages?(fs: SessionFileSystem, file: AgentSessionFile): Promise<string[] | null>
  /**
   * The updates the agent sends when it replays the session in `cwd`, taken
   * from the file. null when the file holds something the reader does not
   * know: then only the agent can show the conversation. Rejects when the
   * file cannot be read, or does not say where the conversation is.
   */
  conversationUpdates?(fs: SessionFileSystem, file: AgentSessionFile, cwd: string): Promise<SessionUpdate[] | null>
  /**
   * The permission the session was last talked in; undefined when its file
   * has no message of the person.
   */
  lastMode?(fs: SessionFileSystem, file: AgentSessionFile): Promise<LastMode | undefined>
  /** A file beside the session's own that changes what the agent says of the session. */
  besidePath?(path: string): string
  /** The CLI arguments that resume the session in a terminal. */
  resumeArgs(id: string): string[]
}

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu

/**
 * Whether `id` is shaped like the ids the CLIs give their sessions: a UUID.
 * The id is read from a file or folder name and goes into the CLI's
 * arguments, so a name like `--settings` or `../x` must not pass (LEV-388).
 */
export function isAgentSessionId(id: string): boolean {
  return SESSION_ID.test(id)
}

/** The id itself, or a thrown error when it is not one (see isAgentSessionId). */
export function checkedSessionId(id: string): string {
  if (!isAgentSessionId(id)) throw new Error('Not a valid session id')
  return id
}

/** Joins path parts with the separator the home folder uses. */
export function joinSessionPath(home: string, ...parts: string[]): string {
  const sep = home.includes('\\') && !home.includes('/') ? '\\' : '/'
  return [home.replace(/[\\/]+$/u, ''), ...parts].join(sep)
}
