/**
 * AI Task - the session history list
 *
 * Lists the past sessions of every agent that ran in the vault's folder, the
 * one talked in last first, a page at a time. A session file also changes
 * when nobody talks (the CLI writes other lines to it), so the order and the
 * time shown are when the user or the agent last said something, read from
 * the end of each file on refresh and reused until the file changes; a file
 * that does not say is placed by its time. The rest of a file is only read
 * when its page is asked for, and its summary is reused until the file
 * changes. Sessions whose folder is gone are left out, and so are archived
 * ones unless asked for.
 *
 * Search covers the whole conversation. Each session's messages are extracted
 * once and kept (SessionTextStore, on this device) until its file changes;
 * prepareSearch extracts the folder's sessions in the background so the first
 * search does not wait for it. A search still extracts whatever is missing.
 */

import type { SessionUpdate } from '@agentclientprotocol/sdk'
import type { AiTaskHost } from '../types'
import type { AgentSessionFile, AgentSessionSource, AgentSessionSummary, SessionFileSystem } from './AgentSessionTypes'
import { isAgentSessionId, joinSessionPath } from './AgentSessionTypes'
import { SessionArchiveStore, sessionArchiveKey } from './SessionArchiveStore'
import { searchWords } from './sessionSearch'
import { snippetAround } from './sessionText'
import { MemorySessionTextStore, type SessionTextStore } from './SessionTextStore'

export interface AgentSessionPageRequest {
  /** The folder whose sessions to list (the vault's). */
  folder: string
  query?: string
  /** true lists only archived sessions; false only the others. */
  archived?: boolean
  /** Lists only these (see sessionArchiveKey), whatever folder they ran in. */
  only?: ReadonlySet<string>
  /** Lists these too, whatever folder they ran in. */
  also?: ReadonlySet<string>
  /** What the sessions are called in the list, where it is not their own title. */
  names?: ReadonlyMap<string, string>
  /** Leaves these out. */
  except?: ReadonlySet<string>
  /** Where the previous page stopped; omit for the first page. */
  cursor?: number
  limit?: number
}

export interface AgentSessionListItem extends AgentSessionSummary {
  archived: boolean
  /** When the user or the agent last said something (the file's time when that is unknown). */
  updatedAt: number
  /** Where the search words occur in the conversation, when searching. */
  matchText?: string
}

interface ConversationText {
  size: number
  mtimeMs: number
  text: string
  lower: string
}

/** A session as its file holds it. */
export interface RecordedConversation {
  /** Another one when the file has changed. */
  version: string
  /** What the agent would replay; null when only the agent can tell. */
  updates: readonly SessionUpdate[] | null
  /** Its file was there and was read. */
  isThere?: true
  /** The permission it was last talked in, when the file says so. */
  mode?: string
}

const isGone = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'ENOENT'

export interface AgentSessionPage {
  items: AgentSessionListItem[]
  /** null when there is nothing more to list. */
  nextCursor: number | null
}

export const SESSION_PAGE_SIZE = 50
/** Session files read at once for their last message's time. */
const MESSAGE_TIME_READS = 8

// Desktop only: asked once a home folder is known.
declare const process: { env: Record<string, string | undefined> }
/** What a person sets to have a CLI keep its sessions somewhere else than where they are looked for. */
const MOVES_SESSIONS: Partial<Record<string, readonly string[]>> = {
  claude: ['CLAUDE_CONFIG_DIR'],
  codex: ['CODEX_HOME'],
  cursor: ['CURSOR_CONFIG_DIR', 'XDG_CONFIG_HOME'],
  antigravity: ['ANTIGRAVITY_GEMINI_DIR', 'ANTIGRAVITY_APP_DATA_DIR', 'GEMINI_HOME'],
}
/** Where a CLI keeps conversations that are not in the list. Cursor has those of the chat pane there. */
const BESIDE_LIST: Partial<Record<string, readonly string[]>> = {
  cursor: ['.cursor', 'acp-sessions'],
  antigravity: ['.gemini', 'antigravity-cli', 'conversations'],
}

interface ListedSession {
  file: AgentSessionFile
  updatedAt: number
}

/** `map` over `items`, at most `limit` at a time, results in order. */
async function mapLimited<T, R>(items: readonly T[], limit: number, map: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const work = async () => {
    while (next < items.length) {
      const index = next
      next += 1
      results[index] = await map(items[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, work))
  return results
}

/** Folder paths compared the way the OS does: `\\` as `/`, case-blind on Windows drives. */
export function normalizeFolder(path: string): string {
  const slashed = path.replace(/\\/gu, '/').replace(/\/+$/u, '')
  return /^[a-z]:\//iu.test(slashed) ? slashed.toLowerCase() : slashed
}

export function isInsideFolder(cwd: string, folder: string): boolean {
  const inner = normalizeFolder(cwd)
  const outer = normalizeFolder(folder)
  return outer.length > 0 && (inner === outer || inner.startsWith(`${outer}/`))
}

export class AgentSessionHistory {
  private sessions: ListedSession[] = []
  private readonly messageTimes = new Map<string, { size: number; mtimeMs: number; revision?: string; at: number | null }>()
  private readonly summaries = new Map<string, { size: number; mtimeMs: number; revision?: string; summary: AgentSessionSummary | null }>()
  private readonly folderExists = new Map<string, boolean>()
  private readonly texts = new Map<string, ConversationText>()
  private readonly extracting = new Map<string, Promise<ConversationText | null>>()
  private textsLoaded: Promise<void> | null = null
  /** Bumps when a refresh starts, so a background pass that began before it stops. */
  private generation = 0
  /** The generation of the refresh whose listing is shown; an older one finishing later is dropped. */
  private shownGeneration = 0

  constructor(
    private readonly fs: SessionFileSystem,
    /** One reader per agent that keeps sessions. */
    private readonly sources: ReadonlyMap<AiTaskHost, AgentSessionSource>,
    private readonly archive: SessionArchiveStore,
    private readonly textStore: SessionTextStore = new MemorySessionTextStore(),
  ) {}

  /** Lists the session files again and orders them by their last message. */
  async refresh(): Promise<void> {
    this.generation += 1
    const generation = this.generation
    // What cannot be read is left out of the list.
    const fs: SessionFileSystem = { ...this.fs, listEntries: (path) => this.fs.listEntries(path).catch(() => []) }
    const lists = await Promise.all(
      Array.from(this.sources.values()).map((source) =>
        source.listFiles(fs).catch(() => [] as AgentSessionFile[]),
      ),
    )
    const files = lists.flat()
    const times = await mapLimited(files, MESSAGE_TIME_READS, (file) => this.lastMessageAt(file))
    if (generation < this.shownGeneration) return
    this.shownGeneration = generation
    this.sessions = files
      .map((file, index) => ({ file, updatedAt: times[index] ?? file.mtimeMs }))
      .sort((left, right) => right.updatedAt - left.updatedAt)
    const paths = new Set(files.map((file) => file.path))
    for (const cache of [this.summaries, this.messageTimes]) {
      for (const path of Array.from(cache.keys())) {
        if (!paths.has(path)) cache.delete(path)
      }
    }
    this.folderExists.clear()
    const existing = new Set(files.map((file) => sessionArchiveKey(file.host, file.id)))
    this.archive.prune(existing)
    await this.loadTexts()
    const gone = Array.from(this.texts.keys()).filter((path) => !paths.has(path))
    for (const path of gone) this.texts.delete(path)
    await this.textStore.remove(gone)
  }

  /**
   * Extracts the conversations of the folder's sessions that are not kept
   * yet (or changed), newest first, in the background. Stops when a refresh
   * starts or another listing is shown, whichever comes first.
   */
  async prepareSearch(folder: string): Promise<void> {
    const generation = this.generation
    const listing = this.sessions
    for (const { file } of listing) {
      if (generation !== this.generation || listing !== this.sessions) return
      const summary = await this.summarize(file)
      if (!summary || !isInsideFolder(summary.cwd, folder)) continue
      await this.conversation(file)
      // Let the window paint and the user type between sessions.
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    }
  }

  async page(request: AgentSessionPageRequest): Promise<AgentSessionPage> {
    const words = searchWords(request.query ?? '')
    const limit = request.limit ?? SESSION_PAGE_SIZE
    const items: AgentSessionListItem[] = []
    for (let index = request.cursor ?? 0; index < this.sessions.length; index += 1) {
      const { file, updatedAt } = this.sessions[index]
      const key = sessionArchiveKey(file.host, file.id)
      const archived = this.archive.has(key)
      if (archived !== (request.archived ?? false)) continue
      if (request.except?.has(key) || request.only?.has(key) === false) continue
      const summary = await this.summarize(file)
      if (!summary || (!request.only && !request.also?.has(key) && !isInsideFolder(summary.cwd, request.folder))) continue
      let matchText: string | undefined
      if (words.length > 0) {
        const match = await this.search(file, summary, words, request.names?.get(key))
        if (!match) continue
        matchText = match.snippet
      }
      if (!(await this.exists(summary.cwd))) continue
      items.push({ ...summary, archived, updatedAt, ...(matchText ? { matchText } : {}) })
      if (items.length >= limit) {
        return { items, nextCursor: index + 1 < this.sessions.length ? index + 1 : null }
      }
    }
    return { items, nextCursor: null }
  }

  isArchived(host: AiTaskHost, id: string): boolean {
    return this.archive.has(sessionArchiveKey(host, id))
  }

  archiveSession(host: AiTaskHost, id: string): void {
    this.archive.archive(sessionArchiveKey(host, id))
  }

  restoreSession(host: AiTaskHost, id: string): void {
    this.archive.restore(sessionArchiveKey(host, id))
  }

  /**
   * Whether a session can still be resumed: its file and its folder are
   * still there. Checked right before resuming, because a CLI asked for a
   * missing id may report success (Claude Code) or quietly start a new
   * conversation (Cursor) instead of failing.
   */
  async canResume(session: Pick<AgentSessionSummary, 'path' | 'cwd'>): Promise<boolean> {
    const file = await this.fs.stat(session.path)
    const folder = await this.fs.stat(session.cwd)
    return file !== null && !file.isDirectory && folder !== null && folder.isDirectory
  }

  /**
   * Whether the agent certainly keeps no session of that id. False as well
   * when nobody can tell: a folder cannot be read or may be another one, or
   * something in it has the id and is no session that the list shows.
   */
  async isMissing(host: string, id: string): Promise<boolean> {
    const source = this.sources.get(host as AiTaskHost)
    const home = this.fs.homeDirectory()
    if (!source || !home || MOVES_SESSIONS[host]?.some((name) => process.env[name] !== undefined)) return false
    let isNamed = false
    const listEntries: SessionFileSystem['listEntries'] = async (path) => {
      const entries = await this.fs.listEntries(path)
      isNamed ||= entries.some(({ name }) => name.includes(id))
      return entries
    }
    try {
      const files = await source.listFiles({ ...this.fs, listEntries })
      const beside = BESIDE_LIST[host]
      if (beside) await listEntries(joinSessionPath(home, ...beside))
      return !isNamed && !files.some((file) => file.id === id)
    } catch {
      return false
    }
  }

  /** A chat of the pane that its CLI keeps where the list does not look. */
  async unlisted(host: string, id: string): Promise<AgentSessionListItem | undefined> {
    const home = this.fs.homeDirectory()
    if (host !== 'cursor' || !home || !isAgentSessionId(id)) return undefined
    const path = joinSessionPath(home, '.cursor', 'acp-sessions', id, 'meta.json')
    const stat = await this.fs.stat(path)
    const summary = stat && (await this.summarize({ host, id, path, size: stat.size, mtimeMs: stat.mtimeMs }))
    return summary ? { ...summary, archived: this.archive.has(sessionArchiveKey(host, id)), updatedAt: stat.mtimeMs } : undefined
  }

  /** Cursor keeps chats started over ACP outside its ordinary list. Only look up this Bot's ids. */
  async cursorChats(folder: string, ids: string[]): Promise<AgentSessionListItem[]> {
    const only = new Set(ids.map(id => sessionArchiveKey('cursor', id)))
    const { items } = await this.page({ folder, only, limit: Infinity })
    const listed = new Map(items.map(item => [item.id, item]))
    const chats = await mapLimited(ids, MESSAGE_TIME_READS, async id =>
      listed.get(id) ?? await this.unlisted('cursor', id))
    return chats.filter((item): item is AgentSessionListItem => !!item && !item.archived && item.cwd === folder)
  }

  /** A listed session's whole conversation, as search reads it; null when it cannot be read. */
  async conversationOf(session: Pick<AgentSessionSummary, 'host' | 'id' | 'path'>): Promise<string | null> {
    const stat = await this.fs.stat(session.path)
    if (stat === null || stat.isDirectory) return null
    const file = { host: session.host, id: session.id, path: session.path, size: stat.size, mtimeMs: stat.mtimeMs }
    return (await this.conversation(file))?.text ?? null
  }

  /**
   * The message a listed session was started with, whole; null when it
   * cannot be read. Read afresh: it is asked for only when a session is
   * opened again.
   */
  async firstMessageOf(session: Pick<AgentSessionSummary, 'host' | 'id' | 'path'>): Promise<string | null> {
    const source = this.sources.get(session.host)
    if (!source?.conversationMessages) return null
    const stat = await this.fs.stat(session.path)
    if (stat === null || stat.isDirectory) return null
    const file = { host: session.host, id: session.id, path: session.path, size: stat.size, mtimeMs: stat.mtimeMs }
    try {
      return (await source.conversationMessages(this.fs, file))?.[0] ?? null
    } catch {
      return null
    }
  }

  /**
   * The conversation of a session as its agent replays it, read from its
   * file; null when the file is gone. Rejects when that cannot be told.
   */
  async recordOf(session: Pick<AgentSessionSummary, 'host' | 'id' | 'path' | 'cwd'>): Promise<RecordedConversation | null> {
    const source = this.sources.get(session.host)
    const stat = await this.fs.stat(session.path)
    if (stat === null || stat.isDirectory) {
      // Only opening it says why it is not seen.
      const error: unknown = source?.conversationUpdates && (await this.fs.readRange(session.path, 0, 0).catch((reason: unknown) => reason))
      if (isGone(error)) return null
      throw new Error('The file of the session cannot be seen')
    }
    const file = { host: session.host, id: session.id, path: session.path, size: stat.size, mtimeMs: stat.mtimeMs }
    const version = await this.versionOf(session, stat)
    try {
      const updates = await source?.conversationUpdates?.(this.fs, file, session.cwd)
      if (updates === undefined) return { version, updates: null }
      const mode = await source?.lastMode?.(this.fs, file).catch(() => undefined)
      return { version, updates, isThere: true, ...(mode && { mode }) }
    } catch (error) {
      return isGone(error) ? null : { version, updates: null }
    }
  }

  /** The permission the session was last talked in; undefined when its file does not say so for certain. */
  async modeOf({ host, id, path }: Pick<AgentSessionSummary, 'host' | 'id' | 'path'>): Promise<string | undefined> {
    const stat = await this.fs.stat(path)
    if (stat === null || stat.isDirectory) return undefined
    return this.sources.get(host)?.lastMode?.(this.fs, { host, id, path, size: stat.size, mtimeMs: stat.mtimeMs })
  }

  /** The `version` recordOf gives now, without reading the file; null when it is gone. */
  async recordVersion(session: Pick<AgentSessionSummary, 'host' | 'path'>): Promise<string | null> {
    const stat = await this.fs.stat(session.path)
    return stat === null || stat.isDirectory ? null : this.versionOf(session, stat)
  }

  private async versionOf({ host, path }: Pick<AgentSessionSummary, 'host' | 'path'>, own: { size: number; mtimeMs: number }): Promise<string> {
    const besidePath = this.sources.get(host)?.besidePath?.(path)
    const beside = besidePath === undefined ? null : await this.fs.stat(besidePath)
    return [own, beside].flatMap((stat) => (stat ? `${stat.size}:${stat.mtimeMs}` : [])).join(' ')
  }

  /**
   * The newest session in `folder` that was started with a message holding
   * `needle`; null when there is none. Lists the sessions again first, and
   * reads only the conversations that mention it somewhere.
   */
  async findStartedWith(folder: string, needle: string): Promise<AgentSessionListItem | null> {
    await this.refresh()
    for (const { file, updatedAt } of this.sessions) {
      const summary = await this.summarize(file)
      if (!summary || !isInsideFolder(summary.cwd, folder)) continue
      const text = await this.conversation(file)
      if (!text?.text.includes(needle)) continue
      if (!(await this.firstMessageOf(file))?.includes(needle)) continue
      const archived = this.archive.has(sessionArchiveKey(file.host, file.id))
      return { ...summary, archived, updatedAt }
    }
    return null
  }

  /** When the session's last message was said, read once per change of the file; null when it does not say. */
  private async lastMessageAt(file: AgentSessionFile): Promise<number | null> {
    const cached = this.messageTimes.get(file.path)
    if (cached && cached.size === file.size && cached.mtimeMs === file.mtimeMs && cached.revision === file.revision) {
      return cached.at
    }
    let at: number | null = null
    try {
      at = (await this.sources.get(file.host)?.lastMessageAt(this.fs, file)) ?? null
    } catch {
      // Unreadable this time (a lock on Windows, too many open files): placed
      // by the file's time, and read again next refresh rather than kept, as
      // an idle session's file may never change again.
      return null
    }
    this.messageTimes.set(file.path, { size: file.size, mtimeMs: file.mtimeMs, revision: file.revision, at })
    return at
  }

  private async summarize(file: AgentSessionFile): Promise<AgentSessionSummary | null> {
    const cached = this.summaries.get(file.path)
    if (cached && cached.size === file.size && cached.mtimeMs === file.mtimeMs && cached.revision === file.revision) {
      return cached.summary
    }
    const source = this.sources.get(file.host)
    let summary: AgentSessionSummary | null = null
    try {
      summary = source ? await source.summarize(this.fs, file) : null
    } catch {
      summary = null
    }
    this.summaries.set(file.path, { size: file.size, mtimeMs: file.mtimeMs, revision: file.revision, summary })
    return summary
  }

  /**
   * Whether every word is in the session's title, its name or its conversation, and the
   * text around the first word found in the conversation.
   */
  private async search(
    file: AgentSessionFile,
    summary: AgentSessionSummary,
    words: readonly string[],
    name = '',
  ): Promise<{ snippet?: string } | null> {
    const known = [name, summary.title, summary.firstText ?? '', summary.lastText ?? ''].join('\n').toLowerCase()
    const conversation = await this.conversation(file)
    const lower = conversation?.lower ?? ''
    if (!words.every((word) => known.includes(word) || lower.includes(word))) return null
    if (!conversation) return {}
    for (const word of words) {
      const snippet = snippetAround(conversation.text, conversation.lower, word)
      if (snippet) return { snippet }
    }
    return {}
  }

  /** The session's conversation, extracted once and kept until the file changes. */
  private async conversation(file: AgentSessionFile): Promise<ConversationText | null> {
    await this.loadTexts()
    const kept = this.texts.get(file.path)
    if (kept && kept.size === file.size && kept.mtimeMs === file.mtimeMs) return kept
    const running = this.extracting.get(file.path)
    if (running) return running
    const work = this.extract(file).finally(() => this.extracting.delete(file.path))
    this.extracting.set(file.path, work)
    return work
  }

  private async extract(file: AgentSessionFile): Promise<ConversationText | null> {
    const source = this.sources.get(file.host)
    if (!source?.conversationText) return null
    let text: string | null
    try {
      text = await source.conversationText(this.fs, file)
    } catch {
      text = null
    }
    if (text === null) return null
    const entry = { size: file.size, mtimeMs: file.mtimeMs, text, lower: text.toLowerCase() }
    this.texts.set(file.path, entry)
    await this.textStore.put({ path: file.path, size: file.size, mtimeMs: file.mtimeMs, text }).catch(() => undefined)
    return entry
  }

  private loadTexts(): Promise<void> {
    if (!this.textsLoaded) {
      this.textsLoaded = this.textStore
        .loadAll()
        .then((entries) => {
          for (const entry of entries) {
            if (!this.texts.has(entry.path)) {
              this.texts.set(entry.path, { size: entry.size, mtimeMs: entry.mtimeMs, text: entry.text, lower: entry.text.toLowerCase() })
            }
          }
        })
        .catch(() => undefined)
    }
    return this.textsLoaded
  }

  private async exists(folder: string): Promise<boolean> {
    const known = this.folderExists.get(folder)
    if (known !== undefined) return known
    const stat = await this.fs.stat(folder)
    const present = stat !== null && stat.isDirectory
    this.folderExists.set(folder, present)
    return present
  }
}
