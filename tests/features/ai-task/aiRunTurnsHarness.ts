/**
 * A conversation, its log notes and its stored state, for tests that follow
 * one conversation through several turns and reloads.
 *
 * Real: the manager, the dispatchers, the gateway's environment, the log
 * writer and the session state store. Fake: the spawn (each child is driven by
 * hand), the vault (a map of notes) and the clock.
 */

import { TFile, TFolder, type App } from 'obsidian'
import { mapAiAgents } from '@/features/ai-task/agents'
import { AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import { AiTaskLogWriter } from '@/features/ai-task/services/AiTaskLogWriter'
import { AiTaskManager, type AiTaskManagerDeps } from '@/features/ai-task/services/AiTaskManager'
import { isOwnedByTaskNote } from '@/features/ai-task/services/taskRunOwner'
import type { RunLedger } from '@/features/ai-task/ledger/RunLedger'
import { TerminalDispatcher, type AiTerminalDispatcher } from '@/features/ai-task/services/dispatchers/TerminalDispatcher'
import {
  NodeProcessGateway,
  type SpawnProcessRequest,
} from '@/features/ai-task/services/NodeProcessGateway'
import type { AiRunMode, AiRunRecord } from '@/features/ai-task/types'
import { fakeConversation, READY, startingModeOf, type FakeAcpClient } from './chat/fakeAcpClient'

export const LOGS = 'TaskChute/AI/Logs'
export const STATE_KEY = 'taskchute-plus.ai-run-session-state.v1'
export const TASK_ID = 'tc-task-1'

export const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

export interface Answer {
  text?: string
  session?: string
  /** claude_code_version of the init line; null leaves it out. */
  version?: string | null
  /** total_cost_usd as the CLI reports it; null leaves the result line out. */
  cost?: number | null
  turns?: number
  subtype?: string
  isError?: boolean
}

export class Child {
  readonly env: Record<string, string | undefined>
  killed: string[] = []
  onExit: (code: number | null, signal: string | null) => void = () => undefined
  onStdout: (text: string) => void = () => undefined
  onLaunchError: (error: { code?: string; message: string }) => void = () => undefined

  constructor(readonly request: SpawnProcessRequest) {
    this.env = request.env ?? {}
  }

  get runId(): string | undefined {
    return this.env.TCO_RUN_ID
  }

  line(payload: unknown): void {
    this.onStdout(`${JSON.stringify(payload)}\n`)
  }

  say(answer: Answer): void {
    const version = answer.version === undefined ? '2.1.348' : answer.version
    this.line({
      type: 'system',
      subtype: 'init',
      session_id: answer.session ?? 'sess-1',
      model: 'fake-model',
      ...(version === null ? {} : { claude_code_version: version }),
    })
    if (answer.text !== undefined) {
      this.line({ type: 'assistant', message: { content: [{ type: 'text', text: answer.text }] } })
    }
    if (answer.cost === null) return
    this.line({
      type: 'result',
      subtype: answer.subtype ?? 'success',
      is_error: answer.isError ?? false,
      ...(answer.cost === undefined ? {} : { total_cost_usd: answer.cost }),
      ...(answer.turns === undefined ? {} : { num_turns: answer.turns }),
      result: answer.text,
    })
  }

  exit(code: number | null = 0, signal: string | null = null): void {
    this.onExit(code, signal)
  }
}

/** The log notes, with the ways a write can go wrong. */
export class Notes {
  readonly files = new Map<string, string>()
  /** Runs before a note is written; throwing or never settling keeps it unwritten. */
  beforeCreate: (path: string) => Promise<void> = async () => undefined
  /** Runs once the note is there, before the writer hears about it. */
  afterCreate: (path: string) => Promise<void> = async () => undefined

  readonly create = async (path: string, content: string): Promise<void> => {
    await this.beforeCreate(path)
    if (this.files.has(path)) throw new Error(`File already exists: ${path}`)
    this.files.set(path, content)
    await this.afterCreate(path)
  }

  failNext(times = 1): void {
    let left = times
    this.beforeCreate = async () => {
      if (left <= 0) return
      left -= 1
      throw new Error('disk full')
    }
  }

  /** What the vault has at the path: a note, or the folder of some. */
  at(path: string): TFile | TFolder | null {
    if (this.files.has(path)) return Object.assign(new TFile(), { path, extension: 'md' })
    const inside = [...this.files.keys()].filter((name) => name.startsWith(`${path}/`))
    if (inside.length === 0) return null
    return Object.assign(new TFolder(), { path, children: inside.map((name) => this.at(name)) })
  }

  all(): Note[] {
    return [...this.files].map(([path, content]) => readNote(path, content))
  }

  /** In how many notes the text is written, and how often in each. */
  countOf(text: string): number[] {
    return this.all().map((note) => note.body.split(text).length - 1)
  }
}

export interface Note {
  path: string
  content: string
  fields: Record<string, unknown>
  body: string
}

export function readNote(path: string, content: string): Note {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(content)
  if (!match) throw new Error(`No frontmatter in ${path}:\n${content}`)
  const fields: Record<string, unknown> = {}
  for (const line of match[1].split(/\r?\n/)) {
    const pair = /^([a-z_]+): (.*)$/.exec(line)
    if (!pair) continue
    try {
      fields[pair[1]] = JSON.parse(pair[2])
    } catch {
      fields[pair[1]] = pair[2]
    }
  }
  return { path, content, fields, body: match[2] }
}

export class Clock {
  constructor(public time: number) {
    jest.spyOn(Date, 'now').mockImplementation(() => this.time)
  }

  advance(ms: number): void {
    this.time += ms
  }
}

/** What is in memory of the messages to a Bot, see BotDrafts. */
const WRITTEN = Symbol.for('taskchute-plus.bot-words')

/** A pane and the runs are in one app, which has one place for the messages to a Bot: that of `app` here. */
export function shareBotWords(app: Pick<App, 'loadLocalStorage' | 'saveLocalStorage'> & { [WRITTEN]?: unknown }, deps: Pick<AiTaskManagerDeps, 'app'>): void {
  Object.assign(deps.app, {
    loadLocalStorage: (key: string) => app.loadLocalStorage(key) as unknown,
    saveLocalStorage: (key: string, value: unknown) => app.saveLocalStorage(key, value),
  })
  Object.defineProperty(deps.app, WRITTEN, { get: () => app[WRITTEN], set: (memory: unknown) => { app[WRITTEN] = memory } })
}

/** What outlives one Obsidian window: the vault, localStorage and the clock. */
export class Device {
  readonly notes = new Notes()
  readonly stored = new Map<string, unknown>()
  readonly clock: Clock
  /** The task notes, in the order the vault lists them; null until Obsidian has read the note. */
  frontmatter = new Map<string, Record<string, unknown> | null>()
  /** A whole vault for the manager to run in, instead of the notes above (see renamedNoteHarness). */
  app?: App
  /** Keeps terminal AIs over a reload; without it they end with their window. */
  broker?: AiTerminalDispatcher
  /** What else a window is given when it opens. */
  more?: () => Partial<AiTaskManagerDeps>
  /** Keeps a run ledger, as createAiTaskManager does (see ledger/). */
  createRunLedger?: (logWriter: AiTaskLogWriter) => RunLedger | undefined
  /** When notes can be written; without it, at once. */
  whenVaultReady?: (callback: () => void) => void
  /** How the runs started from a view go; chats have their agents in `Window.agents`. */
  mode: AiRunMode = 'headless'

  constructor(startAt = new Date(2026, 11, 16, 9, 0, 0).getTime()) {
    this.clock = new Clock(startAt)
  }

  /** The vault as the lookup of a task note sees it. */
  taskNotes(): App {
    const children = [...this.frontmatter.keys()].map(taskFile)
    return {
      vault: {
        getAbstractFileByPath: (path: string) =>
          path === 'TaskChute/Task'
            ? { path, children }
            : (children.find((file) => file.path === path) ?? null),
      },
      metadataCache: {
        getFileCache: (file: TFile) => {
          const frontmatter = this.frontmatter.get(file.path)
          return frontmatter === null ? null : { frontmatter }
        },
      },
    } as unknown as App
  }

  storage() {
    return {
      loadLocalStorage: (key: string) => this.stored.get(key),
      // localStorage keeps text, so nothing but plain JSON survives.
      saveLocalStorage: (key: string, value: unknown) =>
        this.stored.set(key, JSON.parse(JSON.stringify(value))),
    }
  }

  storedRecord(index = 0): Record<string, unknown> {
    const state = this.stored.get(STATE_KEY) as { runs: { record: Record<string, unknown> }[] }
    return state.runs[index].record
  }

  openWindow(): Window {
    return new Window(this)
  }
}

/** One Obsidian window: a manager and the children it started. */
export class Window {
  readonly children: Child[] = []
  /** The agents of the chats. */
  readonly agents: FakeAcpClient[] = []
  readonly warnings: unknown[][] = []
  readonly manager: AiTaskManager
  readonly deps: AiTaskManagerDeps

  constructor(readonly device: Device) {
    const gateway = new NodeProcessGateway(undefined, 'darwin')
    jest.spyOn(gateway, 'spawnProcess').mockImplementation((request: SpawnProcessRequest) => {
      const child = new Child(request)
      this.children.push(child)
      return {
        pid: 4242,
        onStdout: (listener) => {
          child.onStdout = listener
        },
        onStderr: () => undefined,
        onExit: (listener) => {
          child.onExit = listener
        },
        onLaunchError: (listener) => {
          child.onLaunchError = listener
        },
        kill: (signal) => {
          child.killed.push(String(signal))
        },
        writeStdin: () => undefined,
      }
    })
    const { notes } = device
    const logWriter = new AiTaskLogWriter({
      app: {
        vault: {
          create: notes.create,
          modify: async (file, content) => notes.files.set(file.path, content),
          read: async (file) => notes.files.get(file.path) ?? '',
          getAbstractFileByPath: (path) => notes.at(path),
        },
        fileManager: { trashFile: async () => undefined },
      },
      pathManager: {
        getAiLogsPath: () => LOGS,
        getAiLogsMonthPath: (month) => `${LOGS}/${month}`,
        ensureFolderExists: async () => undefined,
      },
      getRetentionDays: () => 0,
    })
    this.deps = {
      app: device.app ?? {
        vault: {
          cachedRead: async () => '## Prompt\n\nDo the thing\n',
          adapter: { getBasePath: () => '/vault' },
          getAbstractFileByPath: (path: string) => (device.frontmatter.has(path) ? taskFile(path) : null),
        },
        metadataCache: {
          getFileCache: (file) => ({
            frontmatter: device.frontmatter.get(file.path) ?? { ai_task: true, taskId: TASK_ID },
          }),
        },
      },
      isOwnedByTaskNote: (owner, taskPath) =>
        isOwnedByTaskNote(device.app ?? device.taskNotes(), 'TaskChute/Task', owner, taskPath),
      dispatchers: mapAiAgents((agent) => agent.createDispatcher(gateway)),
      binaryLocator: { resolve: async (host) => `/bin/${host}` },
      logWriter,
      log: (_level, ...args) => this.warnings.push(args),
      terminal: {
        dispatcher: device.broker ?? new TerminalDispatcher(gateway),
        isSupported: () => true,
        makeTempFilePath: (prefix) => `/tmp/${prefix}.log`,
        readAndDeleteFile: async () => '',
        getShellPath: () => '/bin/zsh',
      },
      sessionState: new AiRunSessionStateStore(device.storage()),
      createRunLedger: () => device.createRunLedger?.(logWriter),
      whenVaultReady: device.whenVaultReady,
      getRunMode: () => device.mode,
      ...device.more?.(),
      ...(device.mode === 'chat'
        ? {
            chat: {
              quietFolder: () => '/tmp',
              createConversation: (options) =>
                fakeConversation({ ...options, setUp: (client) => {
                  client.startingMode = startingModeOf(options)
                  this.agents.push(client)
                } }).chat,
              checkSetup: async () => READY,
              signIn: async () => undefined,
            },
          }
        : {}),
    }
    this.manager = new AiTaskManager(this.deps)
  }

  get last(): Child {
    return this.children[this.children.length - 1]
  }

  async start(path = 'TaskChute/Task/Report.md'): Promise<AiRunRecord> {
    return this.manager.startRun(taskFile(path), { mode: 'headless' })
  }

  /** A whole first turn: started, answered, ended and logged. */
  async firstTurn(answer: Answer = {}, path?: string): Promise<AiRunRecord> {
    const record = await this.start(path)
    await this.finish(answer)
    return record
  }

  async finish(answer: Answer = {}, code: number | null = 0): Promise<void> {
    this.device.clock.advance(60_000)
    this.last.say(answer)
    this.last.exit(code)
    await flush()
  }

  async followUp(record: AiRunRecord, prompt: string): Promise<Child> {
    this.device.clock.advance(60_000)
    await this.manager.followUp(record.id, prompt)
    return this.last
  }

  async nextTurn(record: AiRunRecord, prompt: string, answer: Answer = {}): Promise<Child> {
    const child = await this.followUp(record, prompt)
    await this.finish(answer)
    return child
  }

  /** The window goes away as Obsidian's reload does; the next one restores. */
  reload(): Window {
    this.manager.prepareForRendererReload()
    return this.device.openWindow()
  }
}

export function taskFile(path: string): TFile {
  const file = new TFile()
  file.path = path
  file.basename = path.replace(/^.*\//, '').replace(/\.md$/, '')
  file.extension = 'md'
  return file
}
