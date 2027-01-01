/**
 * The chats of the vault's projects and Bots as every device sees them (LEV-423), one
 * file each: what a chat was called, who with, when, and the files it wrote.
 * What was said stays with the agent, and so do its own id and the folders of
 * this device (see ChatThreadStore).
 */

import { TFile, normalizePath, type App, type TAbstractFile } from 'obsidian'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { AI_TASK_HOSTS, type AiTaskHost } from '../types'
import { isChatRole, type ChatOrigin } from './ChatThreadStore'

export type SharedChatStatus = 'succeeded' | 'failed' | 'stopped'

export interface ChatOutput {
  /** In the vault. */
  path: string
  /** When the chat wrote it last. */
  at: number
}

export interface ChatArtifact {
  url: string
  title: string
  at: number
}

export interface SharedChat {
  /** The id of the run that started it, as in ChatThread. */
  id: string
  host: AiTaskHost
  name: string
  startedAt: number
  /** When something was last said in it. */
  updatedAt: number
  role?: ChatOrigin['role']
  /** Vault paths of the notes it was started from; one with a Bot has no project. */
  project?: string
  task?: string
  /** The folder of the Bot it is with. */
  bot?: string
  /** How its last run ended; none while it goes on. */
  status?: SharedChatStatus
  outputs: readonly ChatOutput[]
  /** The pages on claude.ai it made. */
  artifacts?: readonly ChatArtifact[]
}

const RELOAD_MS = 150
const STATUSES: readonly SharedChatStatus[] = ['succeeded', 'failed', 'stopped']

/** A v1 reader would drop the role when renaming a note. */
function versionForRole(role: SharedChat['role']): 1 | 2 {
  return role === undefined ? 1 : 2
}

export class SharedChatStore {
  private chats = new Map<string, SharedChat>()
  /** What was read of each file, until it is written again. */
  private readonly read = new Map<string, { mtime: number; size: number; chat: SharedChat | null }>()
  private readonly listeners = new Set<() => void>()
  private reloadTimer = 0
  /** One read or write at a time. */
  private work: Promise<void> = Promise.resolve()

  constructor(
    private readonly app: App,
    private readonly folder: () => string,
    private readonly ensureFolder: (path: string) => Promise<void>,
  ) {}

  /** Last talked in first. */
  list(): SharedChat[] {
    return [...this.chats.values()].sort((left, right) => right.updatedAt - left.updatedAt)
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Reads the chats, and follows what other devices write. Returns how to stop. */
  watch(): () => void {
    const { vault } = this.app
    const heard = (file: TAbstractFile): void => {
      if (this.isOurs(file.path)) this.scheduleReload()
    }
    const refs = [vault.on('create', heard), vault.on('modify', heard), vault.on('delete', heard)]
    this.scheduleReload()
    return () => {
      window.clearTimeout(this.reloadTimer)
      refs.forEach((ref) => vault.offref(ref))
    }
  }

  reload(): Promise<void> {
    return this.next(() => this.readAll())
  }

  /** Writes what `change` makes of the chat; null leaves it as it is. A file that cannot be read stays. */
  change(id: string, change: (chat: SharedChat | undefined) => SharedChat | null): Promise<void> {
    return this.next(() => this.write(id, change))
  }

  /** A note, a file or a folder of them was renamed or moved. */
  rename(oldPath: string, path: string): Promise<void> {
    const moved = (was: string): string => (was === oldPath || was.startsWith(`${oldPath}/`) ? path + was.slice(oldPath.length) : was)
    const next = (chat: SharedChat): SharedChat => ({
      ...chat,
      ...(chat.project === undefined ? {} : { project: moved(chat.project) }),
      ...(chat.task === undefined ? {} : { task: moved(chat.task) }),
      ...(chat.bot === undefined ? {} : { bot: moved(chat.bot) }),
      outputs: chat.outputs.map((output) => ({ ...output, path: moved(output.path) })),
    })
    return this.next(async () => {
      for (const chat of this.list()) {
        if (JSON.stringify(next(chat)) !== JSON.stringify(chat)) await this.write(chat.id, (known) => (known ? next(known) : null))
      }
    })
  }

  private async write(id: string, change: Parameters<SharedChatStore['change']>[1]): Promise<void> {
    const path = this.pathOf(id)
    const file = this.app.vault.getAbstractFileByPath(path)
    const known = file instanceof TFile ? readChat(await this.app.vault.read(file)) : undefined
    if (known === null) return
    const role = known?.role
    const next = change(known)
    if (!next) return
    if (!isChatRole(next.role) || (known && next.role !== role)) {
      console.warn('[AiTask] Cannot write a shared chat with an unknown or conflicting role')
      return
    }
    if (JSON.stringify(next) === JSON.stringify(known)) return
    const text = `${JSON.stringify({ version: versionForRole(next.role), ...next }, null, 2)}\n`
    if (file instanceof TFile) await this.app.vault.modify(file, text)
    else {
      await this.ensureFolder(this.folder())
      await this.app.vault.create(path, text)
    }
    this.chats.set(id, next)
    this.tell()
  }

  private next(work: () => Promise<void>): Promise<void> {
    const done = this.work.catch(() => undefined).then(work)
    this.work = done.catch(() => undefined)
    return done
  }

  private pathOf(id: string): string {
    return normalizePath(`${this.folder()}/${id.replace(/[^\w-]/gu, '_')}.json`)
  }

  private isOurs(path: string, folder = this.folder()): boolean {
    const marks = `${folder}/marks`
    return path.startsWith(`${folder}/`) && path !== marks && !path.startsWith(`${marks}/`)
  }

  private scheduleReload(): void {
    window.clearTimeout(this.reloadTimer)
    this.reloadTimer = window.setTimeout(() => {
      this.reload().catch((error: unknown) => console.error('[AiTask] Could not read the chats of the vault', error))
    }, RELOAD_MS)
  }

  private async readAll(): Promise<void> {
    const folder = this.folder()
    const files = listFilesInFolder(this.app, folder).filter(({ extension, path }) => extension === 'json' && this.isOurs(path, folder))
    const chats = new Map<string, SharedChat>()
    for (const file of files) {
      const { mtime, size } = file.stat
      let read = this.read.get(file.path)
      if (!read || read.mtime !== mtime || read.size !== size) {
        try {
          read = { mtime, size, chat: readChat(await this.app.vault.read(file)) }
        } catch {
          // Gone since, or still being written: read again when it is heard of.
          continue
        }
        this.read.set(file.path, read)
      }
      if (read.chat) chats.set(read.chat.id, read.chat)
    }
    const paths = new Set(files.map(({ path }) => path))
    for (const path of [...this.read.keys()]) if (!paths.has(path)) this.read.delete(path)
    const before = JSON.stringify([...this.chats.values()])
    this.chats = chats
    if (JSON.stringify([...chats.values()]) !== before) this.tell()
  }

  private tell(): void {
    for (const listener of [...this.listeners]) listener()
  }
}

/** Null when it is not a chat, or one of a later release. */
function readChat(text: string): SharedChat | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null) return null
  const { version, id, host, name, startedAt, updatedAt, role, project, task, bot, status, outputs, artifacts } = value as Record<string, unknown>
  const knownHost = AI_TASK_HOSTS.find((candidate) => candidate === host)
  if (!isChatRole(role) || version !== versionForRole(role)) return null
  if (typeof id !== 'string' || !knownHost || typeof name !== 'string') return null
  if (typeof project !== 'string' && typeof bot !== 'string') return null
  if (typeof startedAt !== 'number' || typeof updatedAt !== 'number') return null
  const knownStatus = STATUSES.find((candidate) => candidate === status)
  return {
    id,
    host: knownHost,
    name,
    startedAt,
    updatedAt,
    ...(role === undefined ? {} : { role }),
    ...(typeof project === 'string' ? { project } : {}),
    ...(typeof task === 'string' ? { task } : {}),
    ...(typeof bot === 'string' ? { bot } : {}),
    ...(knownStatus ? { status: knownStatus } : {}),
    outputs: Array.isArray(outputs) ? outputs.filter(isOutput).map(({ path, at }) => ({ path, at })) : [],
    ...(Array.isArray(artifacts) ? { artifacts: artifacts.filter(isArtifact).map(({ url, title, at }) => ({ url, title, at })) } : {}),
  }
}

function isOutput(value: unknown): value is ChatOutput {
  if (typeof value !== 'object' || value === null) return false
  const { path, at } = value as Record<string, unknown>
  return typeof path === 'string' && typeof at === 'number'
}

/** Only of claude.ai: a synced file is not to open anything else. */
function isArtifact(value: unknown): value is ChatArtifact {
  if (typeof value !== 'object' || value === null) return false
  const { url, title, at } = value as Record<string, unknown>
  return typeof url === 'string' && url.startsWith('https://claude.ai/') && typeof title === 'string' && typeof at === 'number'
}
