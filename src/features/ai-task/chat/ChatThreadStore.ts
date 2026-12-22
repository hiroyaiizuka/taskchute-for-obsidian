/**
 * What each chat was started from (LEV-434), kept on this device: the agents'
 * own files only know the folder they ran in. A chat keeps its project when
 * its task is moved to another one later, and follows its notes' renames.
 */

import type { App } from 'obsidian'
import type { AiTaskHost } from '../types'

export const CHAT_THREADS_STORAGE_KEY = 'taskchute-plus.ai-chat-threads'
const KEPT = 2000

/** Vault paths of the notes a chat was started from. */
export interface ChatOrigin {
  project?: string
  /** Only of a goal's own chat, not of its projects'. */
  goal?: string
  task?: string
  /** The folder of the Bot it is with. */
  bot?: string
  /** The project's AI instructions, when they were handed over. */
  instructions?: string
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
}

export interface ChatThreadStorage {
  loadLocalStorage?: (key: string) => unknown
  saveLocalStorage?: (key: string, value: unknown) => void
}

const ORIGIN_KEYS = ['project', 'goal', 'task', 'bot', 'instructions'] as const

export class ChatThreadStore {
  private readonly threads: Map<string, ChatThread>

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

  /** The note whose instructions were handed over in the end; undefined for none. */
  passed(host: string, sessionId: string | undefined, instructions: string | undefined): void {
    const thread = this.find(host, sessionId)
    if (!thread || thread.instructions === instructions) return
    thread.instructions = instructions
    this.save()
  }

  /** The project's memory has what was said up to the user's message number `count`. */
  learned(host: string, sessionId: string, count: number): void {
    const thread = this.find(host, sessionId)
    if (!thread || thread.learned === count) return
    thread.learned = count
    this.save()
  }

  /** A note, or a folder of notes, was renamed or moved. */
  rename(oldPath: string, path: string): void {
    let changed = false
    for (const [key, thread] of this.threads) {
      const next = { ...thread }
      if (!moveOrigin(next, oldPath, path)) continue
      this.threads.set(key, next)
      changed = true
    }
    if (changed) this.save()
  }

  private load(): Map<string, ChatThread> {
    try {
      const stored = this.storage.loadLocalStorage?.(CHAT_THREADS_STORAGE_KEY)
      const items = typeof stored === 'object' && stored !== null && 'threads' in stored ? stored.threads : undefined
      if (!Array.isArray(items)) return new Map()
      return new Map(items.filter(isThread).map((thread) => [threadKey(thread.host, thread.sessionId), thread]))
    } catch {
      return new Map()
    }
  }

  private save(): void {
    try {
      this.storage.saveLocalStorage?.(CHAT_THREADS_STORAGE_KEY, { version: 1, threads: this.list() })
    } catch {
      // Kept in memory until Obsidian closes.
    }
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
  return moved
}

/** As the archive names a session, so that one key finds both. */
export function threadKey(host: string, sessionId: string): string {
  return `${host}:${sessionId}`
}

function isThread(value: unknown): value is ChatThread {
  if (typeof value !== 'object' || value === null) return false
  const thread = value as Record<string, unknown>
  return (
    ['id', 'host', 'sessionId', 'name'].every((key) => typeof thread[key] === 'string') &&
    ['startedAt', 'learned'].every((key) => ['number', 'undefined'].includes(typeof thread[key])) &&
    ORIGIN_KEYS.every((key) => thread[key] === undefined || typeof thread[key] === 'string')
  )
}
