/**
 * The real ChatView over made-up agents and shells. What waits for a file, an
 * agent or a shell is answered by the test, in the order it chooses. The test
 * mocks `obsidian`, the list, the terminal's screen and the question.
 */
import type { App, WorkspaceLeaf } from 'obsidian'
import { joinDrafts, type ChatConversation, type ChatDraft } from '@/features/ai-task/chat/ChatConversation'
import type { PassedNote } from '@/features/ai-task/chat/ChatThreadStore'
import type { SharedChat, SharedChatStore } from '@/features/ai-task/chat/SharedChatStore'
import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import type { AgentSessionListItem } from '@/features/ai-task/sessions/AgentSessionHistory'
import { getAiQuotas } from '@/features/ai-task/quota/AiQuotas'
import type { ActiveChat } from '@/features/ai-task/ui/chat/ChatList'
import type { AiRunRecord, Owner, Recovery } from '@/features/ai-task/types'
import { ChatView, type ChatViewHost } from '@/features/ai-task/ui/chat/ChatView'

/** Answers that the test gives one by one, by name; one that is not held comes at once. */
class Waits {
  private readonly held = new Map<string, Promise<unknown>>()

  /** Returns how to let it go on; with an error, it fails. */
  hold(name: string): (error?: Error) => Promise<void> {
    let answer!: (error?: Error) => void
    const held = new Promise<void>((resolve, reject) => (answer = (error) => (error ? reject(error) : resolve())))
    // Nobody may be waiting for it any more.
    held.catch(() => undefined)
    this.held.set(name, held)
    return async (error) => {
      this.held.delete(name)
      answer(error)
      await settle()
    }
  }

  async of(name: string): Promise<void> {
    await this.held.get(name)
  }
}

export async function settle(ms = 0): Promise<void> {
  await jest.advanceTimersByTimeAsync(ms)
}

export interface FakeTalk {
  sessionId: string
  phase: { kind: string }
  /** Messages that wait for the AI. */
  queue: ChatDraft[]
  readonly deliveries: ChatConversation['deliveries']
  sent: string[]
  /** Its AI runs. */
  isAlive: boolean
}

function talk(sessionId: string, items: readonly unknown[], initialText?: string): FakeTalk {
  const changed = new Set<() => void>()
  const made = {
    host: 'claude', sessionId, items: [...items], phase: { kind: 'idle' }, queue: [] as ChatDraft[], options: [], commands: [], needsUser: false,
    get deliveries(): ChatConversation['deliveries'] {
      const waiting = made.queue.map(({ text, attachments }, i) => ({
        id: 'queued-' + i, text, images: attachments.length, message: Symbol(), attempt: 1,
        handed: false, evidence: 'queued' as const, intent: 'active' as const,
      }))
      if (!initialText || !['working', 'signIn'].includes(made.phase.kind)) return waiting
      const working = made.phase.kind === 'working'
      return [{ id: 'current', text: initialText, images: 0, message: Symbol(), attempt: 1,
        handed: working, evidence: working ? 'unknown' : 'authRefused', intent: 'active' }, ...waiting]
    },
    sent: [] as string[], isAlive: true,
    onChange: (listener: () => void) => (changed.add(listener), () => changed.delete(listener)),
    takeQueue: () => undefined,
    takeUndelivered: () => joinDrafts(made.queue.splice(0)),
    send(draft: ChatDraft) {
      made.sent.push(draft.text)
      made.items.push({ id: made.items.length + 1, kind: 'user', text: draft.text, attachments: [] })
      if (made.phase.kind !== 'opening') made.phase = { kind: 'working' }
      changed.forEach((listener) => listener())
    },
  }
  return made
}

const question = (text: string) => ({ id: 1, kind: 'user', text, attachments: [] })
const reply = (text: string) => ({ id: 2, kind: 'reply', text })

export const past = (id: string) => ({ host: 'claude', id, cwd: '/vault', title: id }) as unknown as AgentSessionListItem

export class ChatPane {
  readonly waits = new Waits()
  readonly runs = new Map<string, AiRunRecord>()
  readonly talks = new Map<string, FakeTalk>()
  /** The AIs that were started to look at a past chat. */
  readonly looked: FakeTalk[] = []
  /** Chats that can be read without their AI. */
  readonly recorded = new Set<string>()
  /** Chats whose file is gone. */
  readonly gone = new Set<string>()
  /** What runs in each shell: undefined at its prompt, null when that cannot be told. */
  readonly programs = new Map<string, { name?: string; isBehind?: boolean } | null | undefined>()
  /** Shells that go on after they were asked to stop. */
  readonly stubborn = new Set<string>()
  /** Why no terminal can be started. */
  startError: Error | null = null
  readonly stopAsked: string[] = []
  /** Runs whose chat was closed: what ends the timer of their task. */
  readonly ended: string[] = []
  readonly copied: string[] = []
  /** The notes of each project that a new chat about it hands over. */
  readonly handed = new Map<string, string[]>()
  shared: SharedChat[] = []
  /** The chats with the Bot, by the agent's id, which is their own here. */
  readonly withBot: string[] = []
  /** What was written with a Bot outlives its pane. */
  private readonly bot = `bot-${(panes += 1)}`
  shells: 'supported' | 'unsupported' = 'supported'
  readonly replies = new Map<string, string>()
  /** What becomes of the task a past chat was of: its run, undefined when it was of none, null when it did not start. */
  taskOutcome: string | undefined | null
  view!: ChatView
  protected readonly app = {
    vault: { adapter: {} },
    metadataCache: { on: (_name: string, listener: () => void) => (notesChanged.add(listener), () => notesChanged.delete(listener)) },
    workspace: { on: () => ({}), offref: () => undefined, getMostRecentLeaf: () => null, iterateAllLeaves: () => undefined, getLeavesOfType: () => (this.isOpen ? [{ view: this.view }] : []) },
    loadLocalStorage: (key: string) => stored.get(key) ?? null,
    saveLocalStorage: (key: string, value: unknown) => void stored.set(key, value),
  } as unknown as App
  isOpen = false
  private readonly changed = new Set<(record: AiRunRecord, change: string) => void>()
  private sharedChanged = (): void => undefined
  private count = 0

  constructor() {
    stored.clear()
    Object.defineProperty(window.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: (text: string) => Promise.resolve(void this.copied.push(text)) },
    })
  }

  /** With `openTabs`, the chats with the Bot in the middle, of which these are open; or those with another Bot. */
  async open(openTabs?: string[], other?: { id: string; room: string }): Promise<this> {
    if (openTabs && !other && !stored.has(BOT_TABS)) stored.set(BOT_TABS, { [this.bot]: { ids: openTabs, active: openTabs[0] } })
    this.view = new ChatView({ app: this.app } as unknown as WorkspaceLeaf, this.host(), openTabs && (other ?? { id: this.bot, room: BOT }))
    this.isOpen = true
    void this.view.onOpen()
    await settle()
    return this
  }

  async close(): Promise<void> {
    this.isOpen = false
    await this.view.onClose()
    this.view.unload()
  }

  // --- what the person sees ---

  /** What is on screen: the list, a tab by its name, or the chat of another device. */
  get screen(): string {
    const { contentEl } = this.view
    if (!contentEl.classList.contains('is-chat')) return 'list'
    const terminal = contentEl.querySelector('.ai-chat__terminal:not(.is-hidden)')
    if (contentEl.classList.contains('is-terminal')) return terminal ? `terminal ${this.activeTab ?? ''}` : 'nothing'
    if (contentEl.querySelector('.ai-chat__input')) return `chat ${this.activeTab ?? ''}`
    return contentEl.querySelector('.ai-chat__body')?.childElementCount ? 'elsewhere' : 'nothing'
  }

  private get activeTab(): string | null | undefined {
    return this.view.contentEl.querySelector('.ai-chat__open-tab.is-active .ai-chat__open-tab-name')?.textContent
  }

  /** What was said in the chat on screen, and below it what its AI does. */
  get talk(): string[] {
    return Array.from(this.view.contentEl.querySelectorAll('.ai-chat__user-text, .ai-chat__reply, .ai-chat__working'), (el) => el.textContent ?? '')
  }

  get tabs(): string[] {
    return Array.from(this.view.contentEl.querySelectorAll('.ai-chat__open-tab-name'), (el) => el.textContent ?? '')
  }

  get input(): HTMLTextAreaElement {
    const input = this.view.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')
    if (!input) throw new Error(`No chat on screen, but ${this.screen}`)
    return input
  }

  /** What is said to be given to the AI, over the messages. */
  get given(): string[] {
    return Array.from(this.view.contentEl.querySelectorAll('.ai-chat__passed'), (el) => el.textContent ?? '')
  }

  get putButtons(): HTMLElement[] {
    return Array.from(this.view.contentEl.querySelectorAll<HTMLElement>('.ai-chat__to-terminal'))
  }

  /** What is said to be left of the AI's plan, over the box of the chat. */
  get left(): string | null | undefined {
    return this.view.contentEl.querySelector('.ai-chat__body .ai-chat__quota')?.textContent
  }

  // --- what the person does ---

  async press(tab: string, what: 'button' | 'close' = 'button'): Promise<void> {
    const el = Array.from(this.view.contentEl.querySelectorAll<HTMLElement>('.ai-chat__open-tab')).find(
      (each) => each.querySelector('.ai-chat__open-tab-name')?.textContent === tab,
    )
    const button = el?.querySelector<HTMLElement>(`.ai-chat__open-tab-${what}`)
    if (!button) throw new Error(`No tab "${tab}" in ${this.tabs.join()}`)
    button.click()
    await settle()
  }

  async showList(): Promise<void> {
    const { contentEl } = this.view
    // In a wide pane, and over the list itself, only the command "Open AI chats" leads to it.
    if (contentEl.matches('.is-chat:not(.is-wide)')) contentEl.querySelector<HTMLElement>('.ai-chat__toggle-list')?.click()
    else this.view.showList()
    await settle()
  }

  /** Presses the row of a past chat. */
  async openPast(id: string): Promise<void> {
    list().openPast(past(id))
    await settle()
  }

  async openRun(id: string): Promise<void> {
    list().openActive(id)
    await settle()
  }

  /** Presses the × of its row. */
  async closeInList(runId: string): Promise<void> {
    list().close({ runId, title: this.runs.get(runId)?.taskName ?? '' })
    await settle()
  }

  async openElsewhere(id: string): Promise<void> {
    list().openElsewhere(id)
    await settle()
  }

  /** The titles of the menu of +. */
  addMenu(): Map<string, () => void> {
    menu.clear()
    this.view.contentEl.querySelector<HTMLElement>('.ai-chat__new')?.click()
    return menu
  }

  async pick(title: string): Promise<void> {
    const press = this.addMenu().get(title)
    if (!press) throw new Error(`No "${title}" in the menu`)
    press()
    await settle()
  }

  write(text: string): void {
    this.input.value = text
    this.input.dispatchEvent(new Event('input'))
  }

  async send(text: string): Promise<void> {
    this.write(text)
    this.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await settle()
  }

  // --- what happens by itself ---

  /** The project hands over these from now on, and Obsidian tells that a note was written. */
  async writeNotes(project: string, paths: string[]): Promise<void> {
    this.handed.set(project, paths)
    for (const listener of notesChanged) listener()
    await settle(400)
  }

  /** Tells the pane, which follows a moment later. */
  async change(id: string, changes: Partial<AiRunRecord>): Promise<void> {
    const record = this.runs.get(id)
    if (!record) throw new Error(`No run ${id}`)
    Object.assign(record, changes)
    this.tell(record)
    await settle(400)
  }

  /** An agent tells how much of the plan is used up, in percent. */
  async use(usedPercent: number): Promise<void> {
    getAiQuotas(this.app).set('claude', { pools: [{ poolId: 'plan', state: 'available', meters: [{ meterId: 'week', window: 'P7D', usedPercent }] }] })
    await settle(400)
  }

  async changeShared(shared: SharedChat[]): Promise<void> {
    this.shared = shared
    this.sharedChanged()
    await settle()
  }

  /** AI is turned off in the settings: what runs is cut off. */
  async turnOff(): Promise<void> {
    this.manager = undefined
    for (const [id, record] of this.runs) {
      record.status = 'interrupted'
      const made = this.talks.get(id)
      if (made) Object.assign(made, { isAlive: false, phase: { kind: 'ended' } })
    }
    if (this.isOpen) this.view.onAiTaskSettingsChanged()
    await settle()
  }

  async turnOn(): Promise<void> {
    this.manager = this.newManager()
    if (this.isOpen) this.view.onAiTaskSettingsChanged()
    await settle()
  }

  get aliveShells(): string[] {
    return Array.from(this.runs.values()).filter(({ host, status }) => host === 'shell' && ['running', 'stopping'].includes(status)).map(({ id }) => id)
  }

  addRun(id: string, text = id, sessionId = `session of ${id}`): FakeTalk {
    this.runs.set(id, { id, host: 'claude', mode: 'chat', status: 'running', taskPath: '', taskName: text, events: [], startedAt: 1 })
    const made = talk(sessionId, text ? [question(text)] : [], text)
    this.talks.set(id, made)
    return made
  }

  private tell(record: AiRunRecord): void {
    for (const listener of this.changed) listener(record, 'updated')
  }

  private passedOf(project = ''): PassedNote[] | undefined {
    return this.handed.get(project)?.map((path) => ({ kind: 'instructions', path }))
  }

  private host(): ChatViewHost {
    return {
      app: this.app,
      recordsFolder: () => 'TaskChute/Log',
      manager: () => this.manager,
      settings: () => ({ aiTaskEnabledHosts: ['claude'] }) as ReturnType<ChatViewHost['settings']>,
      resumeTask: async () => {
        await this.waits.of('task')
        return this.taskOutcome
      },
      stop: async ({ id, status }) => {
        this.ended.push(id)
        if (status === 'interrupted') this.manager?.releaseRun(id)
        else this.manager?.stopRun(id)
      },
      openSettings: () => undefined,
      projects: () => [],
      projectName: () => undefined,
      goalName: () => undefined,
      startGoalChat: () => undefined,
      createProject: () => undefined,
      openNote: () => undefined,
      editProject: () => undefined,
      sharedChats: () =>
        ({ list: () => this.shared, onChange: (listener: () => void) => ((this.sharedChanged = listener), () => undefined) }) as unknown as SharedChatStore,
    }
  }

  manager: AiTaskManager | undefined = this.newManager()

  private newManager(): AiTaskManager {
    let viewed: FakeTalk | null = null
    const endViewed = (): void => {
      if (viewed) viewed.isAlive = false
      viewed = null
    }
    const history = {
      canResume: async ({ id }: AgentSessionListItem) => {
        await this.waits.of(id)
        return !this.gone.has(id)
      },
      refresh: () => Promise.resolve(),
      page: ({ only }: { only: ReadonlySet<string> }) =>
        Promise.resolve({ items: Array.from(only, (key) => past(key.slice(key.indexOf(':') + 1))).filter(({ id }) => !this.gone.has(id)) }),
    }
    const copies = new Map<string, Recovery>()
    // As the store of the chats: the same object for the same chat.
    const threads = new Map<string, { id: string; host: string; sessionId: string; name: string; bot?: string }>()
    const threadOf = (id: string, sessionId: string, bot?: string) => {
      if (!threads.has(id)) threads.set(id, { id, host: 'claude', sessionId, name: id, bot })
      return threads.get(id)!
    }
    const threadList = () => [
      ...this.withBot.map((id) => threadOf(id, id, BOT)),
      ...[...this.runs.values()].flatMap(({ id, origin, sessionId }) => (origin && sessionId ? [threadOf(id, sessionId)] : [])),
    ]
    const manager = {
      prepareChatClose: (owner: Owner, draft?: string, draftHadAttachments?: boolean) => {
        const chat = this.talks.get(owner.runId)
        const run = this.runs.get(owner.runId)
        if (!chat || !run?.origin || run.status !== 'running' || chat.sessionId !== owner.sessionId || run.sessionId !== owner.sessionId) return 'unavailable'
        const rows = chat.deliveries.flatMap(({ id, attempt, text, evidence, images }) =>
          evidence === 'received' ? [] : [{ id, attempt, text, evidence, hasImage: !!images, intent: 'closed' as const }])
        if (!rows.length && !draft) return 'unavailable'
        copies.set(owner.runId, { owner, revision: 1, rows, draft, draftHadAttachments })
        return 'saved'
      },
      checkRecoveryTarget: ({ owner }: Recovery) =>
        Promise.resolve({ host: owner.host, id: owner.sessionId, path: `/history/${owner.runId}`, cwd: '/vault' }),
      chatRecovery: (id: string) => copies.get(id),
      chatRecoveries: () => [...copies.values()],
      getRuns: () => Array.from(this.runs.values()),
      getRun: (id: string) => this.runs.get(id),
      getConversation: (id: string) => this.talks.get(id),
      readPastChat: async ({ id }: AgentSessionListItem) => {
        await this.waits.of(`read ${id}`)
        return this.recorded.has(id) ? { items: [] } : null
      },
      viewConversation: ({ sessionId }: { sessionId: string }, found: unknown) => {
        if (viewed?.sessionId === sessionId) return viewed
        endViewed()
        viewed = talk(sessionId, [question(sessionId), reply(this.replies.get(sessionId) ?? 'Done')])
        if (found) Object.assign(viewed, { isAlive: false, phase: { kind: 'ended' } })
        this.looked.push(viewed)
        return viewed
      },
      closeViewedConversation: endViewed,
      resumeAgentSession: async ({ sessionId, name }: { sessionId: string; name: string }) => {
        await this.waits.of(`resume ${sessionId}`)
        if (this.manager !== (manager as unknown)) throw new Error('AiTaskManager has been disposed')
        this.addRun(`run of ${sessionId}`, name, sessionId).phase = { kind: 'opening' }
        if (viewed?.sessionId === sessionId) endViewed()
        return this.runs.get(`run of ${sessionId}`)
      },
      startAgentSession: async ({ prompt, project }: { prompt: string; project?: string }) => {
        this.count += 1
        const id = `new ${this.count}`
        this.addRun(id, '')
        Object.assign(this.runs.get(id) ?? {}, { origin: { project, passed: this.passedOf(project) } })
        await this.waits.of('start')
        if (prompt) (this.talks.get(id) as unknown as ChatConversation).send({ text: prompt, attachments: [] })
        return this.runs.get(id)
      },
      readInstructions: async ({ origin }: AiRunRecord) => {
        await this.waits.of('instructions')
        if (origin) origin.passed = this.passedOf(origin.project)
      },
      getChatThreads: () => ({
        list: threadList,
        find: (_host: string, id: string) => threadList().find(({ sessionId }) => sessionId === id),
      }),
      liveRunOf: (id: string) =>
        [...this.runs.values()].find((run) => ['starting', 'running', 'stopping'].includes(run.status) && this.talks.get(run.id)?.sessionId === id),
      supportsShellSessions: () => this.shells === 'supported',
      settleShellSessionSupport: () => this.waits.of('shell support'),
      getTerminalWindowsPty: () => undefined,
      getSessionHistory: () => ({ folder: '/vault', history }),
      startShellSession: ({ name }: { name: string }) => {
        if (this.startError) throw this.startError
        this.count += 1
        const record: AiRunRecord = { id: `shell ${this.count}`, host: 'shell', mode: 'terminal', labelSource: 'program', status: 'running', taskName: name, taskPath: '', events: [], startedAt: 1 }
        this.runs.set(record.id, record)
        return record
      },
      probeShell: async (id: string) => {
        await this.waits.of(`probe ${id}`)
        const found = this.programs.get(id)
        if (found === null) return null
        const program = found && { pid: 1, name: found.name }
        return found?.isBehind ? { program: null, background: program } : { program: program ?? null }
      },
      stopRun: (id: string) => {
        const record = this.runs.get(id)
        if (!record) return
        this.stopAsked.push(id)
        record.status = 'stopping'
        this.tell(record)
        if (!this.stubborn.has(id)) window.setTimeout(() => void this.change(id, { status: 'stopped', exitCode: null }), 100)
      },
      releaseRun: (id: string) => this.runs.delete(id),
      onTerminalData: () => () => undefined,
      sendTerminalInput: () => undefined,
      resizeTerminal: () => undefined,
      onChange: (listener: (record: AiRunRecord, change: string) => void) => (this.changed.add(listener), () => this.changed.delete(listener)),
    }
    return manager as unknown as AiTaskManager
  }
}

const BOT = 'Bots/Coach'
let panes = 0
const BOT_TABS = 'taskchute-plus.bot-chat-tabs.v1'
/** What is kept on this device. */
const stored = new Map<string, unknown>()

/** Told when a note was written. */
const notesChanged = new Set<() => void>()

/** The entries of the menu that was opened last. */
const menu = new Map<string, () => void>()

export type ListHost = { active(): ActiveChat[]; openPast(item: AgentSessionListItem): void; openActive(runId: string): void; openElsewhere(id: string): void; close(chat: { runId: string; title: string }): void; createIn(project: string): void }
export const list = (): ListHost => jest.requireMock<{ ChatList: { host: ListHost } }>('@/features/ai-task/ui/chat/ChatList').ChatList.host

/** The list draws beside the tabs, and decides nothing of what is tested here. */
export function fakeChatList(): unknown {
  return {
    ChatList: class {
      static host: unknown
      constructor(_parent: HTMLElement, host: unknown) {
        ;(this.constructor as unknown as { host: unknown }).host = host
      }
      readonly el = { isShown: (): boolean => false }
      render = (): void => undefined
      refresh = (): Promise<void> => Promise.resolve()
      destroy = (): void => undefined
    },
  }
}

/** What each terminal got on its command line; `type` presses a key in it. */
export interface FakeScreen {
  puts: string[]
  /** Its shell takes no paste as a whole: several lines would run. */
  runsLines?: boolean
  type(keys: string): void
}
export const screens: FakeScreen[] = []

export function fakeTerminalScreen(): unknown {
  return {
    createTerminalViewAdapter: () => {
      const typed = new Set<(data: string) => void>()
      const screen: FakeScreen = { puts: [], type: (keys) => typed.forEach((listener) => listener(keys)) }
      screens.push(screen)
      const el = document.createElement('textarea')
      return {
        open: (parent: HTMLElement) => parent.append(el),
        onData: (listener: (data: string) => void) => (typed.add(listener), () => typed.delete(listener)),
        write: () => undefined,
        focus: () => el.focus(),
        dispose: () => undefined,
        putText: (text: string) => {
          if (screen.runsLines && text.trim().includes('\n')) return false
          screen.puts.push(text)
          // As xterm does with a text that is pasted.
          screen.type(`\x1b[200~${text.trim().replace(/\n/gu, '\r')}\x1b[201~`)
          return true
        },
      }
    },
  }
}

export function fakeObsidian(shared: Record<string, unknown>): Record<string, unknown> {
  Object.assign(Element.prototype, {
    hasClass(this: Element, name: string) {
      return this.classList.contains(name)
    },
    addClasses(this: Element, names: string[]) {
      this.classList.add(...names)
    },
    scrollIntoView: () => undefined,
  })
  // The row of tabs in the middle draws nothing where it has no room.
  Object.defineProperty(Element.prototype, 'clientWidth', {
    configurable: true,
    get(this: Element) {
      return this.classList.contains('ai-chat__tab-row') ? 2000 : 0
    },
  })
  window.ResizeObserver = class {
    observe = (): void => undefined
    unobserve = (): void => undefined
    disconnect = (): void => undefined
  }
  class ItemView {
    readonly containerEl = document.body.createDiv()
    readonly contentEl = this.containerEl.createDiv()
    private readonly cleanups: (() => void)[] = []
    readonly addChild = <T>(child: T): T => child
    readonly removeChild = <T>(child: T): T => child
    register(cleanup: () => void): void {
      this.cleanups.push(cleanup)
    }
    registerDomEvent(el: HTMLElement, type: string, listener: () => void): void {
      el.addEventListener(type, listener)
      this.register(() => el.removeEventListener(type, listener))
    }
    registerEvent(off: () => void): void {
      this.register(off)
    }
    unload(): void {
      for (const cleanup of this.cleanups) cleanup()
      this.containerEl.remove()
    }
  }
  class Menu {
    addItem(fill: (item: unknown) => void): this {
      let title = ''
      const item = {
        setTitle: (text: string) => ((title = text), item),
        setIcon: () => item,
        setChecked: () => item,
        setIsLabel: () => item,
        onClick: (press: () => void) => (menu.set(title, press), item),
      }
      fill(item)
      return this
    }
    addSeparator = (): this => this
    showAtPosition = (): this => this
  }
  /** Fenced code, which is all the chats here hold. */
  const render = (_app: unknown, text: string, el: HTMLElement): Promise<void> => {
    for (const [, language, code] of text.matchAll(/```(\w*)\n([\s\S]*?)```/gu)) {
      el.createEl('pre').createEl('code', { cls: `language-${language}`, text: code })
    }
    return Promise.resolve()
  }
  const debounce = (run: () => void, ms: number): (() => void) => {
    let timer: number | undefined
    return () => {
      timer ??= window.setTimeout(() => {
        timer = undefined
        run()
      }, ms)
    }
  }
  return { ...shared, debounce, ItemView, Menu, MarkdownRenderer: { render }, Keymap: { isModEvent: () => false } }
}
