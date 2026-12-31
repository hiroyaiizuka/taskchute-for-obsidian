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

export interface BotOwner {
  id: string
  /** Empty for Bots created before their creation date was recorded. */
  createdAt: string
}

/** Vault paths of the notes a chat was started from. */
export interface ChatOrigin {
  project?: string
  /** Only of a goal's own chat, not of its projects'. */
  goal?: string
  task?: string
  /** The folder of the Bot it is with. */
  bot?: string
  /** Local identity. A different Bot may later use the same folder. */
  botOwner?: BotOwner
  /** What was handed over; a goal path from its top. */
  passed?: readonly PassedNote[]
}

export interface ChatThread extends ChatOrigin {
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

export class ChatThreadStore {
  private readonly threads: Map<string, ChatThread>
  private readonly pendingBotBindings = new Set<ChatThread>()

  private previous?: string
  private unreadable = false

  constructor(private readonly storage: ChatThreadStorage) {
    this.threads = this.load()
  }

  list(): ChatThread[] {
    return [...this.threads.values()]
  }

  find(host: string, sessionId: string | undefined): ChatThread | undefined {
    return sessionId === undefined ? undefined : this.threads.get(threadKey(host, sessionId))
  }

  /** Keeps a chat the first time it is seen; what it was started from stays as it was then. */
  keep(thread: ChatThread): void {
    const key = threadKey(thread.host, thread.sessionId)
    if (this.threads.has(key)) return
    this.threads.set(key, thread)
    for (const oldest of this.threads.keys()) {
      if (this.threads.size <= KEPT) break
      this.threads.delete(oldest)
    }
    this.save()
  }

  /** An unavailable disk must not prevent continuing the same chat. */
  bindBot(thread: ChatThread, owner: BotOwner): boolean {
    if (!thread.bot || this.find(thread.host, thread.sessionId) !== thread || thread.botOwner) return false
    thread.botOwner = owner
    if (!this.save()) this.pendingBotBindings.add(thread)
    return true
  }

  botBindingPending(thread: ChatThread): boolean {
    return this.pendingBotBindings.has(thread)
  }

  /** Another pane wrote first. Retry only the identity on its latest copy. */
  private retryBotBindings(): void {
    if (!this.pendingBotBindings.size) return
    const latest = new ChatThreadStore(this.storage)
    let changed = false
    for (const thread of this.pendingBotBindings) {
      const { host, sessionId } = thread
      const stored = latest.find(host, sessionId)
      if (!stored || stored.id !== thread.id || stored.bot !== thread.bot || stored.botOwner ||
          this.find(host, sessionId) !== thread || !thread.botOwner) continue
      stored.botOwner = thread.botOwner
      changed = true
    }
    if (changed && latest.save()) this.pendingBotBindings.clear()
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

  alignBot(owner: BotOwner, room: string): void {
    let changed = false
    for (const thread of this.threads.values()) {
      if (thread.bot && thread.bot !== room && thread.botOwner?.id === owner.id && thread.botOwner.createdAt === owner.createdAt) {
        thread.bot = room
        changed = true
      }
    }
    if (changed) this.save()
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
      if (stored != null && (!Array.isArray(items) || !items.every(isThread))) this.unreadable = true
      if (!Array.isArray(items)) return new Map()
      return new Map(items.filter(isThread).map(withPassed).map((thread) => [threadKey(thread.host, thread.sessionId), thread]))
    } catch {
      this.unreadable = true
      return new Map()
    }
  }

  private save(): boolean {
    try {
      const read = () => JSON.stringify(this.storage.loadLocalStorage?.(CHAT_THREADS_STORAGE_KEY) ?? null)
      if (this.unreadable) return false
      if (read() !== this.previous) {
        this.retryBotBindings()
        return false
      }
      const value = JSON.stringify({ version: 1, threads: this.list() })
      this.storage.saveLocalStorage?.(CHAT_THREADS_STORAGE_KEY, JSON.parse(value))
      if (read() !== value) return false
      this.previous = value
      this.pendingBotBindings.clear()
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

function isThread(value: unknown): value is ChatThread {
  if (typeof value !== 'object' || value === null) return false
  const thread = value as Record<string, unknown>
  return (
    ['id', 'host', 'sessionId', 'name'].every((key) => typeof thread[key] === 'string') &&
    ['startedAt', 'learned'].every((key) => ['number', 'undefined'].includes(typeof thread[key])) &&
    ORIGIN_KEYS.every((key) => thread[key] === undefined || typeof thread[key] === 'string') &&
    (thread.botOwner === undefined || (!!thread.bot && typeof thread.botOwner === 'object' && thread.botOwner !== null &&
      'id' in thread.botOwner && typeof thread.botOwner.id === 'string' && !!thread.botOwner.id &&
      'createdAt' in thread.botOwner && typeof thread.botOwner.createdAt === 'string')) &&
    (thread.finished === undefined || (Array.isArray(thread.finished) && thread.finished.every(Array.isArray)))
  )
}
