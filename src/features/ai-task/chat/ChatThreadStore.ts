/**
 * What each chat was started from (LEV-434), kept on this device: the agents'
 * own files only know the folder they ran in. A chat keeps its project when
 * its task is moved to another one later, and follows its notes' renames.
 */

import type { App } from 'obsidian'
import type { AiTaskHost } from '../types'

export const CHAT_THREADS_STORAGE_KEY = 'taskchute-plus.ai-chat-threads'
const KEPT = 2000
const KEPT_TURNS = 100

/** A note whose text an AI was given before the first message. */
export interface PassedNote {
  kind: 'goal' | 'instructions' | 'memory'
  path: string
}

/** The role and vault paths a chat was started with. */
export interface ChatOrigin {
  role?: 'coordinator' | 'asked'
  project?: string
  /** Only of a goal's own chat, not of its projects'. */
  goal?: string
  task?: string
  /** The folder of the Bot it is with. */
  bot?: string
  /** What was handed over; a goal path from its top. */
  passed?: readonly PassedNote[]
}

export interface ChatThread extends ChatOrigin {
  /** The original task card verified when its queue went to a checked chat. */
  checkedCard?: string
  /** The id of the run that started it. */
  id: string
  host: AiTaskHost
  /** The agent's own id. */
  sessionId: string
  name: string
  /** Unknown of one that was started before it was kept, or outside of here. */
  startedAt?: number
  /** How many of the user's messages, and the replies to them, the project's memory was made from. */
  learned?: number
  /** Answered to the end, and not in the project's memory yet. */
  finished?: FinishedTurn[]
}

/** The number of the user's message, and a hash of it and the reply; never the words. */
export type FinishedTurn = [number, string]

export interface ChatThreadStorage {
  loadLocalStorage?: (key: string) => unknown
  saveLocalStorage?: (key: string, value: unknown) => void
}

const ORIGIN_KEYS = ['project', 'goal', 'task', 'bot'] as const
const PASSED_KINDS: readonly unknown[] = ['goal', 'instructions', 'memory']

type StoredThread = Omit<ChatThread, 'role'> & { role?: unknown }

export function isChatRole(role: unknown): role is ChatOrigin['role'] {
  return role === undefined || role === 'coordinator' || role === 'asked'
}

function hasKnownRole(thread: StoredThread): thread is ChatThread {
  return isChatRole(thread.role)
}

export class ChatThreadStore {
  private readonly threads: Map<string, ChatThread>
  private readonly reserved = new Map<string, StoredThread[]>()

  private previous?: string
  private unreadable = false

  constructor(private readonly storage: ChatThreadStorage) {
    this.threads = this.load()
  }

  list(): ChatThread[] {
    return [...this.threads.values()]
  }

  rememberCard(thread: ChatThread, key: string): void {
    if (thread.checkedCard || this.find(thread.host, thread.sessionId) !== thread) return
    thread.checkedCard = key
    if (!this.save()) delete thread.checkedCard
  }

  find(host: string, sessionId: string | undefined): ChatThread | undefined {
    return sessionId === undefined ? undefined : this.threads.get(threadKey(host, sessionId))
  }

  /** False only when it is certain that nothing is kept here of this run or its conversation. */
  mayKnow(runId: string, host: string, sessionId: string | undefined): boolean {
    const isIt = (thread: StoredThread) => thread.id === runId || (thread.host === host && thread.sessionId === sessionId)
    return this.unreadable || this.list().some(isIt) || [...this.reserved.values()].flat().some(isIt)
  }

  /** Keeps a chat the first time it is seen; what it was started from stays as it was then. */
  keep(thread: ChatThread): void {
    const key = threadKey(thread.host, thread.sessionId)
    const known = this.threads.get(key)
    if (this.reserved.has(key) || !isChatRole(thread.role) || (known && known.role !== thread.role)) {
      console.warn('[AiTask] Cannot keep a chat with an unknown or conflicting role')
      return
    }
    if (known) return
    this.threads.set(key, thread)
    for (const oldest of this.threads.keys()) {
      if (this.threads.size <= KEPT) break
      this.threads.delete(oldest)
    }
    this.save()
  }

  /** What was handed over in the end. */
  passed(host: string, sessionId: string | undefined, passed: readonly PassedNote[] | undefined): void {
    const thread = this.find(host, sessionId)
    if (!thread || JSON.stringify(thread.passed) === JSON.stringify(passed)) return
    if (passed) thread.passed = passed
    else delete thread.passed
    this.save()
  }

  /** Its AI answered these to the end. Only a project has a memory. */
  finished(host: string, sessionId: string | undefined, turns: readonly FinishedTurn[]): void {
    const thread = this.find(host, sessionId)
    if (!thread?.project || thread.bot || !turns.length) return
    thread.finished = [...(thread.finished ?? []), ...turns].slice(-KEPT_TURNS)
    this.save()
  }

  /** The project's memory was made from `count` messages by now; what is left to learn is kept with it. */
  learned(host: string, sessionId: string, count: number): void {
    const thread = this.find(host, sessionId)
    if (!thread) return
    const before = thread.learned
    thread.learned = count
    if (!this.save()) thread.learned = before
  }

  /** A note, or a folder of notes, was renamed or moved. */
  rename(oldPath: string, path: string): void {
    let changed = false
    // In place: what is kept of a chat elsewhere is found by this very object.
    for (const thread of this.threads.values()) if (moveOrigin(thread, oldPath, path)) changed = true
    if (changed) this.save()
  }

  private load(): Map<string, ChatThread> {
    try {
      const stored = this.storage.loadLocalStorage?.(CHAT_THREADS_STORAGE_KEY)
      this.previous = JSON.stringify(stored ?? null)
      const items = typeof stored === 'object' && stored !== null && 'threads' in stored ? stored.threads : undefined
      if (stored != null && (!Array.isArray(items) || !items.every(isStoredThread))) this.unreadable = true
      if (!Array.isArray(items)) return new Map()
      const byKey = new Map<string, StoredThread[]>()
      for (const thread of items.filter(isStoredThread)) {
        const key = threadKey(thread.host, thread.sessionId)
        const rows = byKey.get(key)
        if (rows) rows.push(thread)
        else byKey.set(key, [thread])
      }
      const threads = new Map<string, ChatThread>()
      for (const [key, rows] of byKey) {
        const thread = rows[rows.length - 1]
        if (!hasKnownRole(thread) || rows.some((row) => row.role !== thread.role)) {
          this.reserved.set(key, rows)
          continue
        }
        threads.set(key, withPassed(thread))
      }
      return threads
    } catch {
      this.unreadable = true
      return new Map()
    }
  }

  forgetRefusedCoordinator(thread: ChatThread): boolean {
    const key = threadKey(thread.host, thread.sessionId)
    if (thread.role !== 'coordinator' || thread.learned !== 0 || thread.finished?.length ||
        this.threads.get(key) !== thread || !this.save(thread)) return false
    return this.threads.delete(key)
  }

  /** Nothing was ever said in this chat after all. */
  forget(thread: ChatThread): void {
    if (this.threads.get(threadKey(thread.host, thread.sessionId)) === thread && this.save(thread)) {
      this.threads.delete(threadKey(thread.host, thread.sessionId))
    }
  }

  private save(omit?: ChatThread): boolean {
    try {
      const read = () => JSON.stringify(this.storage.loadLocalStorage?.(CHAT_THREADS_STORAGE_KEY) ?? null)
      if (this.unreadable || read() !== this.previous) return false
      const threads: StoredThread[] = omit ? this.list().filter(thread => thread !== omit) : this.list()
      for (const rows of this.reserved.values()) threads.push(...rows)
      const value = JSON.stringify({ version: 1, threads })
      this.storage.saveLocalStorage?.(CHAT_THREADS_STORAGE_KEY, JSON.parse(value))
      if (read() !== value) return false
      this.previous = value
      return true
    } catch { return false }
  }
}

/** The store of this vault on this device. */
export function chatThreadStoreOf(app: App): ChatThreadStore {
  const storage = app as unknown as ChatThreadStorage
  return new ChatThreadStore({
    loadLocalStorage: (key) => storage.loadLocalStorage?.(key),
    saveLocalStorage: (key, value) => storage.saveLocalStorage?.(key, value),
  })
}

/** Follows a rename of a note, or of a folder of notes, in place. Returns whether it was about this chat. */
export function moveOrigin(origin: ChatOrigin, oldPath: string, path: string): boolean {
  let moved = false
  for (const key of ORIGIN_KEYS) {
    const was = origin[key]
    if (was !== oldPath && !was?.startsWith(`${oldPath}/`)) continue
    origin[key] = path + was.slice(oldPath.length)
    moved = true
  }
  const follow = (was: string): string => (was === oldPath || was.startsWith(`${oldPath}/`) ? path + was.slice(oldPath.length) : was)
  if (origin.passed?.some((note) => follow(note.path) !== note.path)) {
    origin.passed = origin.passed.map((note) => ({ ...note, path: follow(note.path) }))
    moved = true
  }
  return moved
}

/** As the archive names a session, so that one key finds both. */
export function threadKey(host: string, sessionId: string): string {
  return `${host}:${sessionId}`
}

/** As kept by 3.2.0-beta.14 and before, a chat only knew of the instructions. */
function withPassed({ passed, instructions, ...thread }: ChatThread & { instructions?: unknown }): ChatThread {
  const notes = (Array.isArray(passed) ? (passed as unknown[]) : [{ kind: 'instructions', path: instructions }]).filter(isPassedNote)
  return notes.length > 0 ? { ...thread, passed: notes } : thread
}

function isPassedNote(value: unknown): value is PassedNote {
  if (typeof value !== 'object' || value === null) return false
  const { kind, path } = value as Record<string, unknown>
  return PASSED_KINDS.includes(kind) && typeof path === 'string'
}

function isStoredThread(value: unknown): value is StoredThread {
  if (typeof value !== 'object' || value === null) return false
  const thread = value as Record<string, unknown>
  return (
    ['id', 'host', 'sessionId', 'name'].every((key) => typeof thread[key] === 'string') &&
    ['startedAt', 'learned'].every((key) => ['number', 'undefined'].includes(typeof thread[key])) &&
    ORIGIN_KEYS.every((key) => thread[key] === undefined || typeof thread[key] === 'string') &&
    (thread.finished === undefined || (Array.isArray(thread.finished) && thread.finished.every(Array.isArray)))
  )
}
