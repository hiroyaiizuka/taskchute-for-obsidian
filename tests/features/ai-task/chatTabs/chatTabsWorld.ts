/**
 * A window of Obsidian with the real ChatView and AiTaskManager, and what is
 * outside of them made up: the shells, the agents, the agents' files and the
 * disk. The person's actions press what is on screen.
 */
import type { SessionUpdate, ContentBlock, StopReason } from '@agentclientprotocol/sdk'
import type { App, View, WorkspaceLeaf } from 'obsidian'
import { AcpExitError, type AcpClient } from '@/features/ai-task/acp/AcpClient'
import { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import { CHAT_THREADS_STORAGE_KEY, ChatThreadStore } from '@/features/ai-task/chat/ChatThreadStore'
import type { SharedChat, SharedChatStore } from '@/features/ai-task/chat/SharedChatStore'
import { AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import { AiTaskManager, type AiTaskManagerDeps } from '@/features/ai-task/services/AiTaskManager'
import { AgentSessionHistory } from '@/features/ai-task/sessions/AgentSessionHistory'
import { cursorSessions } from '@/features/ai-task/sessions/cursorSessions'
import type { AgentSessionSource, SessionFileSystem } from '@/features/ai-task/sessions/AgentSessionTypes'
import { SessionArchiveStore } from '@/features/ai-task/sessions/SessionArchiveStore'
import type { AiTaskHost } from '@/features/ai-task/types'
import { ChatView, type ChatViewHost } from '@/features/ai-task/ui/chat/ChatView'
import { BOT_WORDS_STORAGE_KEY } from '@/features/bot/BotWords'
import { drawBotChats, redrawBotList } from '@/features/bot/ui/botChatRows'
import type { TaskChuteSettings } from '@/types'
import { FakeAcpClient, READY, startingModeOf } from '../chat/fakeAcpClient'
import { chooseFirst, forgetElements } from './fakeObsidian'
import { FakeBroker, xtermIn, type FakeShell, type FakeXterm } from './fakeShells'

const VAULT = '/vault'
export const COURSE = 'Projects/Course.md'
export const BOT = 'Bots/Coach'
const NOW = new Date('2026-01-05T09:00:00Z').getTime()
const STEP_MS = 50
const HOSTS: readonly AiTaskHost[] = ['claude', 'codex']
let worlds = 0

interface Session {
  /** Where it works, unless that is the vault. */
  cwd?: string
  id: string
  host: AiTaskHost
  said: { by: 'user' | 'agent'; text: string }[]
  at: number
  /** The permission its file ends in, the one a new chat asks for unless told; null when the file does not say, an error when it cannot be read. */
  mode?: string | null | Error
  /** When the person last said something in it, unless that was long ago. */
  saidAt?: number
}

const updatesOf = (session: Session | undefined): SessionUpdate[] =>
  (session?.said ?? []).map(({ by, text }) => ({ sessionUpdate: by === 'user' ? 'user_message_chunk' : 'agent_message_chunk', content: { type: 'text', text } }))

/** The process of one agent. */
export class AgentProcess extends FakeAcpClient {
  /** The conversation it opened; a new one has no messages yet. */
  session: Session | undefined
  isNew = false
  isWorking = false
  /** What was said in the past chats could be read without it when it was started. */
  readonly couldRead: boolean
  /** What the person sent to this process. */
  readonly sent: string[] = []
  /** The same, without what is told beside it. */
  readonly messages: string[] = []

  constructor(
    private readonly world: World,
    readonly host: AiTaskHost,
    options: ConstructorParameters<typeof FakeAcpClient>[0],
    readonly cwd: string,
  ) {
    super(options)
    this.couldRead = world.canRead
  }

  get isAlive(): boolean {
    return this.isRunning && !this.stopped
  }

  async newSession(): Promise<string> {
    await super.newSession()
    this.isNew = true
    const number = this.world.processes.indexOf(this) + 1 || this.world.processes.length
    const id = this.host === 'cursor' ? `12345678-1234-4321-8765-${String(number).padStart(12, '0')}` : `new-${number}`
    this.session = { id, host: this.host, said: [], at: Date.now(), cwd: this.cwd }
    this.world.sessions.set(this.session.id, this.session)
    return this.session.id
  }

  async resumeSession(id: string): Promise<{ replayed: boolean }> {
    this.session = this.world.sessions.get(id)
    for (const update of updatesOf(this.session)) this.events.onUpdate(update)
    return super.resumeSession(id)
  }

  /** Of a message in the middle of a reply. */
  readonly steering = async (): Promise<boolean> => {
    const isTaken = await this.world.wait('steer')
    if (!this.isAlive) throw new AcpExitError('It has ended', null)
    return isTaken && this.isWorking
  }

  async steer(...given: Parameters<FakeAcpClient['steer']>): Promise<boolean> {
    const isTaken = await super.steer(...given)
    if (isTaken) this.hear(given[0])
    return isTaken
  }

  private hear(blocks: ContentBlock[]): void {
    const text = blocks.map((block) => (block.type === 'text' ? block.text : '')).join('\n')
    this.sent.push(text)
    const [first] = blocks
    this.messages.push(first?.type === 'text' ? first.text : '')
    if (!this.session) return
    this.session.said.push({ by: 'user', text })
    const mode = this.configOptions.find(({ category }) => category === 'mode')?.currentValue
    if (typeof mode === 'string') Object.assign(this.session, { mode, saidAt: Date.now() })
  }

  /** The conversation it has open, as AcpClient tells. */
  get currentSessionId(): string | null {
    return this.session?.id ?? null
  }

  prompt(blocks: ContentBlock[], onEndTurn?: () => void): Promise<StopReason> {
    this.hear(blocks)
    this.isWorking = true
    return super.prompt(blocks, onEndTurn)
  }

  reply(): void {
    if (!this.isWorking || !this.isAlive) return
    const text = `Reply ${this.sent.length}`
    this.session?.said.push({ by: 'agent', text })
    this.say(text)
    this.isWorking = false
    this.finish()
  }
}

/** One pane with the chats: on the right, or the chats with the Bot in the middle. */
export class Pane {
  readonly view: ChatView & { unload(): void }

  readonly list = document.createElement('div')
  private folded = false

  private drawList(): void {
    redrawBotList(this.list, () => this.drawRows())
  }

  private drawRows(): void {
    this.list.empty()
    drawBotChats(this.list.createDiv(), this.view, this.folded, () => {
      this.folded = !this.folded
      this.drawList()
    })
  }

  constructor(private readonly world: World, host: ChatViewHost, readonly isMiddle = false) {
    this.view = new ChatView({ app: host.app } as unknown as WorkspaceLeaf, host, isMiddle ? { ...world.bot, currentBot: () => world.bot, chatsChanged: () => this.drawList() } : undefined)
    Object.defineProperty(this.el, 'clientWidth', { get: () => (world.isNarrow ? 400 : 800) })
    void this.view.onOpen()
    if (isMiddle) this.drawList()
  }

  get el(): HTMLElement {
    return this.view.contentEl
  }

  close(): void {
    void this.view.onClose()
    this.view.unload()
  }

  settingsChanged(): void {
    this.view.onAiTaskSettingsChanged()
  }

  /** Start an ordinary Bot chat when a test needs a live agent before its first prompt. */
  startBotChat(): void {
    this.view.openNew({ bot: this.world.bot.room })
  }

  async fromHistory(title?: string): Promise<void> {
    const toggle = this.list.querySelector<HTMLElement>('.bot-view__all-chats')!
    if (toggle.getAttribute('aria-expanded') !== 'true') toggle.click()
    await this.world.pass(500)
    const match = Array.from(this.list.querySelectorAll<HTMLButtonElement>('.bot-view__history-chat')).find(row => !title || row.title === title)
    if (match) match.click()
    else {
      this.list.querySelector<HTMLElement>('.bot-view__history-more')!.click()
      await this.world.pass(500)
      expect(chooseFirst(title)).toBe(true)
    }
    await this.world.pass(500)
  }

  openBot(): void {
    this.view.openBot(BOT)
  }

  find<T extends HTMLElement = HTMLElement>(selector: string): T | undefined {
    return this.el.querySelector<T>(selector) ?? undefined
  }

  get tabs(): { id: string; name: string; isTerminal: boolean; button?: HTMLElement; close?: HTMLElement }[] {
    const [tab, button] = this.isMiddle ? ['.ai-chat__tab', '.ai-chat__tab-open'] : ['.ai-chat__open-tab', '.ai-chat__open-tab-button']
    return Array.from(this.el.querySelectorAll<HTMLElement>(tab), (el) => ({
      id: el.dataset['tab'] ?? el.dataset['chat'] ?? '',
      name: el.querySelector(`${tab}-name`)?.textContent ?? '',
      isTerminal: this.isMiddle ? !!this.world.shellOf(el.dataset['chat'] ?? '') : el.querySelector('.ai-chat__open-tab-icon') !== null,
      button: el.querySelector<HTMLElement>(button) ?? undefined,
      close: el.querySelector<HTMLElement>(`${tab}-close`) ?? undefined,
    }))
  }

  /** The id of the tab on screen, or what is there without one. In the middle a new chat has none before it is asked for. */
  get shown(): string {
    if (this.isMiddle) return this.find('.ai-chat__tab.is-active')?.dataset['chat'] ?? ''
    if (!this.el.classList.contains('is-chat')) return 'list'
    return this.find('.ai-chat__open-tab.is-active')?.dataset['tab'] ?? 'far'
  }

  get showsTerminal(): boolean {
    return this.shown !== 'list' && this.el.classList.contains('is-terminal')
  }

  get xterm(): FakeXterm | undefined {
    return this.showsTerminal ? xtermIn(this.find('.ai-chat__terminal:not(.is-hidden) .ai-run-pane__terminal-host')) : undefined
  }

  /** What a message is written in, when it is there to be written in. */
  get input(): HTMLTextAreaElement | undefined {
    return this.shown === 'list' || this.showsTerminal ? undefined : this.find<HTMLTextAreaElement>('.ai-chat__input')
  }
}

/** An answer the disk, or a timer that is saved, still owes. */
export interface Wait {
  what: 'file' | 'list' | 'instructions' | 'task start' | 'task stop' | 'start' | 'steer'
  during: string
  answer(works: boolean): void
}

const clone = (value: unknown): unknown => (value === undefined || value === null ? null : JSON.parse(JSON.stringify(value)))

/**
 * How the window goes away: Obsidian loads it again and tells the panes and the manager, it is closed
 * (only the runs are saved then, as `quit` and `beforeunload` do), or it is killed and nothing runs any more.
 */
export type Leave = 'handled' | 'quit' | 'killed'

/** What is in memory of the messages to a Bot, see BotDrafts. */
const WRITTEN = Symbol.for('taskchute-plus.bot-words')

export class World {
  static leave = (process.env['TC_LEAVE'] ?? 'handled') as Leave
  /** Of a window that is gone nothing is saved. */
  private window = {}
  readonly broker = new FakeBroker()
  readonly processes: AgentProcess[] = []
  readonly sessions = new Map<string, Session>()
  readonly waits: Wait[] = []
  readonly botUpdates = new Set<() => void>()
  /** Chats of Cursor are listed like those of the others, not by its own folder. */
  listsCursor = false
  /** Gives an agent its choices before it starts. */
  prepare?: (process: AgentProcess) => void
  hasTerminalTabs: (id: string) => boolean = () => true
  isOfSchedule: (botId: string, chatRunId: string) => boolean = () => false
  readonly botTerminals = new Set<string>()
  readonly copied: string[] = []
  /** The last of these is the one the person is at. */
  readonly panes: Pane[] = []
  /** What was written with a Bot outlives its pane, and so this world. */
  readonly botId = `bot-${(worlds += 1)}`
  manager: AiTaskManager | undefined
  isNarrow = false
  /** What was said in the past chats can be read from the agents' files. */
  canRead = false
  oldRoomOccupied = true
  rename!: (file: { path: string }, old: string) => void
  reopenBotThread(): void {
    this.storage.set('taskchute-plus.bot-chat-tabs.v1', { [this.bot.id]: { ids: ['bot-run'], active: 'bot-run' } })
  }
  /** Messages to the Bot that wait in the chat of `reopenBotThread`, as this device has them. */
  leaveInBotThread(...words: { id: string; text: string; isUnknown?: boolean }[]): void {
    const { id, createdAt = '' } = this.bot
    this.storage.set(BOT_WORDS_STORAGE_KEY, { version: 1, words: words.map((word, at) => ({
      id: word.id, rev: 1, writer: 'an earlier start', order: at + 1, chat: { id: 'bot-run', host: 'claude', sessionId: 'past-bot' }, bot: { id, createdAt },
      text: word.text, attempt: 1, state: { kind: word.isUnknown ? 'unconfirmed' : 'waiting' },
    })) })
  }
  /** The action whose waits are kept until they are answered. */
  holding: string | null = null
  private readonly storage = new Map<string, unknown>()
  private readonly leaving: AiTaskManager[] = []
  /** One for all panes of a window, as with Obsidian. */
  private app = this.newApp()
  private readonly far: SharedChat = {
    id: 'far-run',
    host: 'claude',
    name: 'Of another computer',
    startedAt: NOW - 9e6,
    updatedAt: NOW - 8e6,
    project: COURSE,
    outputs: [],
  }

  bot = { id: this.botId, room: BOT, createdAt: '2025-12-01' }

  constructor(private readonly hosts = HOSTS, private readonly instructions = 'You are a coach.') {
    jest.clearAllTimers()
    jest.setSystemTime(NOW)
    // The shared mock of `setIcon` remembers every element it was given.
    jest.clearAllMocks()
    forgetElements()
    document.body.empty()
    for (const [index, id] of ['past-a', 'past-b'].entries()) {
      const command = index === 0 ? '```bash\nnpm test\n```' : '```bash\ncd site\nnpm run build\n```'
      const said: Session['said'] = [
        { by: 'user', text: `Question of ${id}` },
        { by: 'agent', text: `Do this:\n${command}\n` },
      ]
      this.sessions.set(id, { id, host: 'claude', said, at: NOW - (index + 1) * 1e6 })
    }
    this.sessions.set('past-bot', { id: 'past-bot', host: 'claude', said: [{ by: 'user', text: 'Question of past-bot' }, { by: 'agent', text: 'Do this:\n```bash\nnpm run bot\n```\n' }], at: NOW - 3e6 })
    this.storage.set(CHAT_THREADS_STORAGE_KEY, {
      version: 1,
      threads: [
        { id: 'old-run', host: 'claude', sessionId: 'past-b', name: 'past-b', project: COURSE, startedAt: NOW - 2e6 },
        { id: 'bot-run', host: 'claude', sessionId: 'past-bot', name: 'past-bot', bot: BOT, startedAt: NOW - 3e6 },
      ],
    })
    Object.defineProperty(window.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: (text: string) => Promise.resolve(void this.copied.push(text.trim())) },
    })
    this.manager = this.newManager()
  }

  get pane(): Pane | undefined {
    return this.panes[this.panes.length - 1]
  }

  get rightPanes(): Pane[] {
    return this.panes.filter(({ isMiddle }) => !isMiddle)
  }

  get confirm(): HTMLElement | undefined {
    const open = document.querySelectorAll<HTMLElement>('.taskchute-confirm-modal')
    return open[open.length - 1]
  }

  /** Lets time pass, for the broker too, and everything that waits for it. */
  async pass(ms: number): Promise<void> {
    await this.settle()
    for (let passed = 0; passed < ms; passed += STEP_MS) {
      jest.advanceTimersByTime(STEP_MS)
      this.broker.tick()
      await this.settle()
    }
  }

  /** Runs what is ready to run, without time passing. */
  async settle(): Promise<void> {
    for (let turn = 0; turn < 40; turn += 1) await Promise.resolve()
  }

  openPane(isMiddle = false): void {
    this.panes.push(new Pane(this, this.host(), isMiddle))
  }

  closePane(): void {
    this.panes.pop()?.close()
  }

  /** Obsidian loads its window again: nothing of the old one goes on, the broker does. `isOpen`: it stays open, and only the plugin is loaded again. */
  reload(isOpen = false): void {
    const were = this.panes.map(({ isMiddle }) => isMiddle)
    if (isOpen || World.leave === 'handled') this.manager?.prepareForRendererReload()
    else {
      if (World.leave === 'quit') for (let i = 0; i < 2; i += 1) this.manager?.persistSessionStateForRendererReload()
      // The panes are closed below only to be forgotten.
      this.window = {}
    }
    while (this.panes.length > 0) this.closePane()
    // That puts the clock back to when the tests began.
    const at = Date.now()
    jest.clearAllTimers()
    jest.setSystemTime(at)
    for (const process of this.processes) process.stop()
    this.waits.length = 0
    this.leaving.length = 0
    document.body.empty()
    // What the plugin holds in memory for as long as Obsidian is open.
    if (!isOpen) Object.assign(AiTaskManager, { cardOwners: new WeakMap(), copiedNow: new Set(), busyThreads: new Map() })
    this.app = this.newApp()
    // AI that is off stays off.
    if (this.manager) this.manager = this.newManager()
    for (const isMiddle of were) this.openPane(isMiddle)
  }

  turnOff(): void {
    if (!this.manager) return
    this.leaving.push(this.manager)
    // A past chat that is found now is refused by the manager, which nothing on screen shows.
    this.waits.splice(0, this.waits.length, ...this.waits.filter(({ what }) => what !== 'file'))
    this.manager.dispose()
    this.manager = undefined
    for (const pane of this.panes) pane.settingsChanged()
  }

  async turnOn(): Promise<void> {
    if (this.manager) return
    const left = Promise.all(this.leaving.splice(0).map((manager) => manager.disposeAndWait()))
    let isDone = false
    void left.then(() => (isDone = true))
    while (!isDone) await this.pass(STEP_MS)
    this.manager = this.newManager()
    for (const pane of this.panes) pane.settingsChanged()
  }

  shellOf(tabId: string): FakeShell | undefined {
    return this.broker.shells.find(({ id }) => id === tabId)
  }

  wait(what: Wait['what']): Promise<boolean> {
    const during = this.holding
    if (during === null) return Promise.resolve(true)
    return new Promise((answer) => this.waits.push({ what, during, answer }))
  }

  private newApp(): App {
    const { window } = this
    return {
      vault: { adapter: {} },
      metadataCache: { on: () => ({}) },
      workspace: {
        on: () => ({}),
        offref: () => undefined,
        getMostRecentLeaf: () => null,
        iterateAllLeaves: () => undefined,
        getLeavesOfType: () => this.rightPanes,
        getRightLeaf: () => this.rightLeaf(),
        revealLeaf: () => Promise.resolve(),
      },
      loadLocalStorage: (key: string) => clone(this.storage.get(key)),
      saveLocalStorage: (key: string, value: unknown) => void (window === this.window && this.storage.set(key, clone(value))),
    } as unknown as App
  }

  private host(): ChatViewHost {
    const { app } = this
    const settings = { aiTaskEnabled: true, aiTaskEnabledHosts: this.hosts, aiTaskDefaultHost: 'claude' } as unknown as TaskChuteSettings
    return {
      app,
      recordsFolder: () => 'TaskChute/Log',
      manager: () => this.manager,
      settings: () => settings,
      resumeTask: async () => ((await this.wait('task start')) ? undefined : null),
      stop: async (record) => {
        await this.wait('task stop')
        if (record.status === 'interrupted') this.manager?.releaseRun(record.id)
        else this.manager?.stopRun(record.id)
      },
      openSettings: () => undefined,
      projects: () => [{ path: COURSE, name: 'Course' }],
      projectName: (path) => (path === COURSE ? 'Course' : undefined),
      goalName: () => undefined,
      startGoalChat: () => undefined,
      createProject: () => undefined,
      openNote: () => undefined,
      editProject: () => undefined,
      bots: () => ({
        hasTerminalTabs: id => this.hasTerminalTabs(id),
        isOfSchedule: (botId, chatRunId) => this.isOfSchedule(botId, chatRunId),
        onBotsChanged: listener => {
          this.botUpdates.add(listener)
          return () => this.botUpdates.delete(listener)
        },
        host: () => undefined, name: (room) => (room === BOT && this.oldRoomOccupied ? 'Coach' : undefined), lastRun: () => '', drawBlock: () => undefined }),
      sharedChats: () => ({ list: () => [this.far], onChange: () => () => undefined }) as unknown as SharedChatStore,
    }
  }

  /** A place on the right with nothing in it yet; the person stays where they are. */
  private rightLeaf(): { view: View | undefined; setViewState(): Promise<void> } {
    const leaf = {
      view: undefined as View | undefined,
      setViewState: () => {
        const pane = new Pane(this, this.host())
        this.panes.unshift(pane)
        leaf.view = pane.view
        return Promise.resolve()
      },
    }
    return leaf
  }

  private newManager(): AiTaskManager {
    const { window } = this
    const app = this.app as App & Record<typeof WRITTEN, unknown>
    const storage = {
      loadLocalStorage: (key: string) => clone(this.storage.get(key)),
      saveLocalStorage: (key: string, value: unknown) => void (window === this.window && this.storage.set(key, clone(value))),
    }
    const unused = { start: () => { throw new Error('Not of this test') } }
    const deps: AiTaskManagerDeps = {
      app: {
        vault: {
          cachedRead: () => Promise.resolve(''), adapter: { getBasePath: () => VAULT },
          on: (_event, callback) => {
            this.rename = callback as typeof this.rename
            return {}
          },
          offref: () => undefined,
        },
        metadataCache: { getFileCache: () => null },
        // As in Obsidian, where it is one app: what was being written is read as the manager starts.
        ...storage,
      },
      dispatchers: { claude: unused, codex: unused, cursor: unused, antigravity: unused },
      binaryLocator: { resolve: (host) => Promise.resolve(`/bin/${host}`) },
      logWriter: { writeRunLog: () => Promise.resolve(''), pruneOldLogs: () => Promise.resolve() },
      chat: {
        createConversation: (options) => new ChatConversation({
          clientVersion: '1.0.0',
          gateway: unused as never,
          resolveLaunch: () => Promise.resolve({ command: 'agent', args: [], env: {} }),
          checkSetup: () => Promise.resolve(READY),
          noteUri: (path) => `file://${VAULT}/${path}`,
          readNote: () => Promise.resolve(''),
          noticeText: (notice) => (typeof notice === 'string' ? notice : ''),
          ...options,
          createClient: (client) => {
            const process = new AgentProcess(this, options.host, client, options.cwd)
            process.startingMode = startingModeOf(options)
            this.prepare?.(process)
            this.processes.push(process)
            return process as unknown as AcpClient
          },
        }),
        quietFolder: () => '/quiet',
        checkSetup: () => Promise.resolve(READY),
        signIn: () => Promise.resolve(),
      },
      terminal: {
        dispatcher: this.broker.connect(),
        isSupported: () => true,
        makeTempFilePath: (prefix) => `/temp/${prefix}.log`,
        readAndDeleteFile: () => Promise.resolve(''),
        getShellPath: () => '/bin/zsh',
        probeShellForeground: this.broker.probe,
      },
      sessionHistory: new AgentSessionHistory(this.disk(), new Map(this.hosts.map((host) => [host, this.sourceOf(host)])), new SessionArchiveStore(storage)),
      sessionState: new AiRunSessionStateStore(storage),
      chatThreads: new ChatThreadStore(storage),
      chatOriginProvider: {
        getOrigin: () => ({}),
        getInstructions: async () => {
          await this.wait('instructions')
          return { projectName: 'Course', text: 'Be brief.', notePath: COURSE }
        },
        getBotInstructions: async () => {
          await this.wait('instructions')
          return this.instructions
        },
      },
    }
    Object.defineProperty(deps.app, WRITTEN, { get: () => app[WRITTEN], set: (memory: unknown) => { app[WRITTEN] = memory } })
    const manager = new AiTaskManager(deps)
    const start = manager.startAgentSession.bind(manager)
    // A delayed switch used to wait for the other pane's instructions.
    // With an independent chat, hold its launch instead.
    manager.startAgentSession = async (options) => {
      if (options.bot && this.holding === 'new:codex' && !await this.wait('start')) throw new Error('No agent')
      return start(options)
    }
    const resume = manager.resumeAgentSession.bind(manager)
    manager.resumeAgentSession = async (options) => {
      if (!(await this.wait('start'))) throw new Error('No agent')
      return resume(options)
    }
    return manager
  }

  private disk(): SessionFileSystem {
    const meta = (path: string) => {
      const id = /^\/home\/person\/\.cursor\/acp-sessions\/([^/]+)\/meta\.json$/u.exec(path)?.[1]
      const session = id && this.sessions.get(id)
      return session && session.host === 'cursor' ? JSON.stringify({ schemaVersion: 1, cwd: session.cwd }) : ''
    }
    return {
      homeDirectory: () => '/home/person',
      listEntries: () => Promise.resolve([]),
      stat: async (path) => {
        if (path.endsWith('/meta.json')) {
          const size = meta(path).length
          return size ? { size, mtimeMs: 1, isDirectory: false } : null
        }
        const isFile = path.endsWith('.jsonl')
        // Asked of a file only right before its chat is opened.
        if (isFile && !(await this.wait('file'))) return null
        const { said = [] } = this.sessions.get(path.slice('/sessions/'.length, -'.jsonl'.length)) ?? {}
        return { size: said.length + 1, mtimeMs: 1, isDirectory: !isFile }
      },
      readRange: (path, offset, length) => Promise.resolve(meta(path).slice(offset, offset + length)),
    }
  }

  private sourceOf(host: AiTaskHost): AgentSessionSource {
    if (host === 'cursor' && !this.listsCursor) return cursorSessions
    const pathOf = (id: string): string => `/sessions/${id}.jsonl`
    return {
      listFiles: async () => {
        // Late only when it is read again as a chat is found gone.
        if (this.holding === 'disk:no') await this.wait('list')
        return Array.from(this.sessions.values())
          .filter((session) => session.host === host && session.said.length > 0)
          .map(({ id, said, at }) => ({ host, id, path: pathOf(id), size: said.length, mtimeMs: at }))
      },
      lastMessageAt: (_fs, file) => Promise.resolve(file.mtimeMs),
      summarize: (_fs, { id, path }) => Promise.resolve({ host, id, path, cwd: this.sessions.get(id)?.cwd ?? VAULT, title: this.sessions.get(id)?.said[0]?.text ?? id }),
      lastMode: (_fs, { id }) => {
        const { mode, saidAt = NOW - 1e6 } = this.sessions.get(id) ?? {}
        if (mode instanceof Error) return Promise.reject(mode)
        return Promise.resolve({ mode: mode === undefined ? startingModeOf({ host, sessionId: id }) : mode ?? undefined, at: saidAt })
      },
      conversationUpdates: (_fs, { id }) => Promise.resolve(this.canRead ? updatesOf(this.sessions.get(id)) : null),
      resumeArgs: () => [],
    }
  }
}
