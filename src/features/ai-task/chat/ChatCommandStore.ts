import type { AvailableCommand } from '@agentclientprotocol/sdk'
import type { App } from 'obsidian'
import type { AiTaskHost } from '../types'
import type { ChatChoice } from './chatLaunchSettings'

export type ChatConnectionState =
  | { kind: 'disconnected'; reason: 'aiOff' | 'startsTask' | 'noSession' }
  | { kind: 'disconnected' | 'failed'; connect: () => void; isOfTask?: boolean; taskMode?: ChatChoice }
  | { kind: 'connecting' | 'signIn' | 'connected' }

export type ChatCommandList =
  | { source: 'live'; commands: readonly AvailableCommand[] }
  | { source: 'saved' | 'unknown'; commands: readonly AvailableCommand[]; connection: ChatConnectionState }

interface Scope {
  host: AiTaskHost
  cwd: string
  sessionId?: string
}

const STORAGE_KEY = 'taskchute-plus.ai-chat-commands.v1'
const MAX_CHATS = 12
const MAX_CHARS = 256_000

function keyOf({ host, cwd, sessionId }: Scope): string | undefined {
  return cwd && sessionId ? JSON.stringify([host, cwd, sessionId]) : undefined
}

function isCommand(value: unknown): value is AvailableCommand {
  if (!value || typeof value !== 'object') return false
  const { name, description, input } = value as Partial<AvailableCommand>
  return typeof name === 'string' && /^\S+$/u.test(name) && typeof description === 'string' &&
    (input == null || typeof input.hint === 'string')
}

export class ChatCommandStore {
  constructor(private readonly app: Pick<App, 'loadLocalStorage' | 'saveLocalStorage'>) {}

  read(scope: Scope): readonly AvailableCommand[] | undefined {
    const key = keyOf(scope)
    return key ? this.load()?.[key] : undefined
  }

  /** Latest saved commands for this AI and working folder, across conversations. */
  readLatest({ host, cwd }: Pick<Scope, 'host' | 'cwd'>): readonly AvailableCommand[] | undefined {
    if (!cwd) return undefined
    const saved = this.load()
    if (!saved) return undefined
    const entries = Object.entries(saved)
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const [rawKey, commands] = entries[index]
      try {
        const parsed: unknown = JSON.parse(rawKey)
        if (Array.isArray(parsed) && parsed[0] === host && parsed[1] === cwd) {
          return commands
        }
      } catch {
        continue
      }
    }
    return undefined
  }

  save(scope: Scope, commands: readonly AvailableCommand[]): void {
    const key = keyOf(scope)
    if (!key) return
    const saved = this.load()
    if (!saved) return
    delete saved[key]
    const rows = commands.map(({ name, description, input }) => ({
      name, description, ...(input && { input: { hint: input.hint } }),
    }))
    if (rows.length && rows.every(isCommand) && JSON.stringify(rows).length <= MAX_CHARS) saved[key] = rows
    const keys = Object.keys(saved)
    while (keys.length > MAX_CHATS || JSON.stringify(saved).length > MAX_CHARS) {
      const oldest = keys.shift()
      if (!oldest) break
      delete saved[oldest]
    }
    try {
      this.app.saveLocalStorage(STORAGE_KEY, saved)
    } catch {
      return
    }
  }

  private load(): Record<string, AvailableCommand[]> | undefined {
    try {
      const value: unknown = this.app.loadLocalStorage(STORAGE_KEY)
      if (value == null) return {}
      if (typeof value !== 'object' || Array.isArray(value)) return
      if (Object.values(value).every(rows => Array.isArray(rows) && rows.every(isCommand))) {
        return { ...value }
      }
    } catch {
      return
    }
  }
}
