import { ItemView, Menu, Notice, type App, type WorkspaceLeaf } from 'obsidian'
import { getCurrentLocale, t } from '@/i18n'
import { VIEW_TYPE_AI_CHAT, type TaskChuteSettings } from '@/types'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import { joinDrafts, type ChatConversation, type ChatDraft } from '@/features/ai-task/chat/ChatConversation'
import { chatName } from '@/features/ai-task/chat/chatName'
import { CurrentChatScreen } from '@/features/ai-task/chat/chatScreen'
import { threadKey, type ChatOrigin } from '@/features/ai-task/chat/ChatThreadStore'
import type { SharedChat, SharedChatStore } from '@/features/ai-task/chat/SharedChatStore'
import { wasCutOff } from '@/features/ai-task/chat/wasCutOff'
import { splitReply } from '@/features/ai-task/chat/replyBlocks'
import { chatAgentName } from '@/features/ai-task/chat/chatWording'
import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import type { AgentSessionListItem } from '@/features/ai-task/sessions/AgentSessionHistory'
import type { AiRunRecord, AiTaskHost } from '@/features/ai-task/types'
import { getEnabledAiHosts, resolveDefaultAiHost } from '@/features/ai-task/config/enabledAgents'
import { createIconSpan } from '@/ui/icons'
import { runTabLabel, runTabTooltip } from '../runTabLabel'
import { hasUnseen, visibleText } from '../visibleText'
import { AcpSetupModal } from '../setup/AcpSetupModal'
import { FoldedProjects } from './foldedProjects'
import { interruptedCard, setupCard, signInCard, type ChatCardHost } from './ChatCards'
import { ChatComposer } from './ChatComposer'
import { ChatList, type ActiveChat, type ChatListTab, type ChatPlace, type ElsewhereChat, type KnownChats } from './ChatList'
import { ChatMessages, workingRow } from './ChatMessages'
import { ChatTabs, type PaneTab } from './ChatTabs'
import { TerminalPane } from './TerminalPane'
import type { ChatBots } from './chatBots'
import { iconButton, textButton } from './chatDom'
import { openMenuAt } from './chatPicker'
import { drawSharedChat } from './sharedChatPane'

/** A past conversation, as much of it as is needed to go on with it. */
export interface PastChat {
  host: AiTaskHost
  sessionId: string
  cwd: string
  title: string
  /** The task it was a run of, when that is known. */
  taskPath?: string
  /** What it began with: a goal or project session's says where its proposals go. */
  firstMessage?: string
  /** Its row in the history; absent when only the run is known. */
  item?: AgentSessionListItem
}

export interface ChatViewHost {
  app: App
  /** Undefined while AI is off. Replaced when it is turned off and on. */
  manager(): AiTaskManager | undefined
  settings(): TaskChuteSettings
  /** Opens the conversation as the next run of the task it was of; undefined when it was of none, null when that did not start. */
  resumeTask(chat: PastChat): Promise<string | null | undefined>
  /** Ends the run, and the timer of its task as ■ does. */
  stop(record: AiRunRecord): Promise<void>
  openSettings(): void
  /** The projects a chat can be started in. */
  projects(): readonly { path: string; name: string }[]
  /** Undefined when the note is gone. */
  projectName(path: string): string | undefined
  /** Asks for a new project; `onCreated` gets its note. */
  createProject(onCreated: (path: string) => void): void
  openNote(path: string): void
  bots?(): ChatBots | undefined
  /** The chats of the vault's projects, of every device. */
  sharedChats?(): SharedChatStore | undefined
}

interface NewChat {
  host?: AiTaskHost
  draft?: ChatDraft
  project?: string
  /** The folder of the Bot it is with. */
  bot?: string
  /** Sent at once. */
  send?: string
  /** The tab whose draft goes along, as its chat cannot be opened any more. */
  from?: ChatTab
}

type Shown = { kind: 'run'; runId: string; record?: AiRunRecord } | { kind: 'past'; chat: PastChat }

/** A chat that was opened in the pane. It goes on without its tab. */
interface ChatTab {
  kind: 'chat'
  id: string
  host: AiTaskHost
  title: string
  runId?: string
  /** Undefined while its AI keeps nothing of it. */
  sessionId?: string
  origin?: ChatOrigin
  /** Of a past chat. */
  item?: AgentSessionListItem
  /** What was being written when another tab was opened. */
  draft?: ChatDraft
  /** The message a past chat is being started again with, and by whom. */
  resuming?: { draft: ChatDraft; manager: AiTaskManager }
}

/** A terminal that runs; its id is that of its run. */
interface TerminalTab {
  kind: 'terminal'
  id: string
  /** As it was while its shell ran: the program that gave the name is the first to end. */
  name?: Pick<PaneTab, 'title' | 'tooltip'>
}

/** From this width on, the list and the chat are side by side. */
const WIDE = 640
/** Agents send many small pieces: the screen follows them at this pace. */
const DRAW_EVERY_MS = 60
const LIVE = new Set<AiRunRecord['status']>(['starting', 'running', 'stopping'])
/** See ChatView.closed. */
const closedTabs = new WeakMap<App, Set<ChatTab>>()

/** The chats with the AIs, in the right sidebar: the list, and one chat. */
export class ChatView extends ItemView {
  private list: ChatList | null = null
  private strip: ChatTabs | null = null
  private chatEl!: HTMLElement
  private terminalsEl!: HTMLElement
  private tabs: (ChatTab | TerminalTab)[] = []
  /** The tab of `conversation`. */
  private chatTab: ChatTab | null = null
  /**
   * Closed tabs with a message that is not sent, or may come back; it is there
   * when the chat is opened again, also after the pane was closed or AI off.
   */
  private readonly closed: Set<ChatTab>
  private readonly terminals = new Map<string, TerminalPane>()
  /** The terminal on screen, over the chat. */
  private terminal: string | null = null
  private lastTerminal: string | null = null
  /** Terminals whose × was pressed, until it is known whether they are to be stopped. */
  private readonly closing = new Set<string>()
  /** What was pressed last, until it is on screen; `tab` when it was one. */
  private opening: { tab?: ChatTab; runId?: string } | null = null
  private shown: Shown | null = null
  private conversation: ChatConversation | null = null
  /** The chat of another device on screen, instead of `shown`. */
  private elsewhere: SharedChat | null = null
  /** What is on screen of `conversation`. */
  private screen: { messages: ChatMessages; composer: ChatComposer; queueEl: HTMLElement; drawnStart: string | null; drawnEnd: string } | null = null
  private manager: AiTaskManager | undefined
  private unwatchManager: (() => void) | null = null
  private unwatchConversation: (() => void) | null = null
  private drawTimer: number | undefined
  private listTimer: number | undefined
  /** The next draw of the list reads the agents' files again. */
  private rereads = false
  private readonly currentScreen: CurrentChatScreen

  constructor(
    leaf: WorkspaceLeaf,
    private readonly host: ChatViewHost,
  ) {
    super(leaf)
    this.currentScreen = new CurrentChatScreen(host.app)
    this.closed = closedTabs.get(host.app) ?? new Set()
    closedTabs.set(host.app, this.closed)
  }

  getViewType(): string {
    return VIEW_TYPE_AI_CHAT
  }

  getDisplayText(): string {
    return t('aiChat.title', 'AI chats')
  }

  getIcon(): string {
    return 'message-circle'
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty()
    this.contentEl.addClass('ai-chat')
    this.strip = new ChatTabs(this.contentEl, {
      showList: () => this.showList(),
      open: (id) => void this.openTab(id),
      close: (id) => void this.closeTab(id),
      add: (button) => this.openAddMenu(button),
    })
    this.list = new ChatList(this.contentEl, {
      active: () => this.activeChats(),
      history: () => this.manager?.getSessionHistory(),
      known: () => this.knownChats(),
      elsewhere: () => this.elsewhereChats(),
      projectName: (path) => this.host.projectName(path) ?? '',
      selected: () => this.selected(),
      openActive: (runId) => this.openRun(runId),
      openPast: (item) => void this.openPast(item).then((opened) => opened || this.fillScreen()),
      openElsewhere: (id) => this.openElsewhere(id),
      close: (chat) => void this.closeChat(chat),
      create: () => this.createHere(),
      createIn: (project) => this.openNew({ project }),
      chooseProject: (button) => this.chooseProject(button),
      folded: new FoldedProjects(this.host.app),
    })
    const chat = this.contentEl.createDiv({ cls: 'ai-chat__chat' })
    this.chatEl = chat.createDiv({ cls: 'ai-chat__body' })
    this.terminalsEl = chat.createDiv({ cls: 'ai-chat__terminals' })
    const resizing = new ResizeObserver(() => this.contentEl.toggleClass('is-wide', this.contentEl.clientWidth >= WIDE))
    resizing.observe(this.contentEl)
    this.register(() => resizing.disconnect())
    this.register(this.currentScreen.watch(() => this.scheduleList(false)))
    const unwatchShared = this.host.sharedChats?.()?.onChange(() => {
      this.scheduleList(false)
      this.followElsewhere()
    })
    if (unwatchShared) this.register(unwatchShared)
    this.watchManager()
    this.showList()
    await this.list.refresh()
  }

  async onClose(): Promise<void> {
    window.clearTimeout(this.drawTimer)
    window.clearTimeout(this.listTimer)
    this.unwatchManager?.()
    this.leaveChat()
    this.forgetTabs()
    this.manager?.closeViewedConversation()
    this.list?.destroy()
    this.list = null
    this.contentEl.empty()
    await Promise.resolve()
  }

  /** AI was turned on or off. */
  onAiTaskSettingsChanged(): void {
    if (this.host.manager() === this.manager) return
    this.watchManager()
    this.showList()
    void this.list?.refresh()
  }

  openRun(runId: string): void {
    const conversation = this.manager?.getConversation(runId)
    if (!conversation) return
    this.show({ kind: 'run', runId, record: this.manager?.getRun(runId) }, conversation)
  }

  /** A chat of the vault's projects: on this device to go on with it, one of another device to see what it wrote. */
  async openShared(id: string): Promise<void> {
    // The agent's own id changes when it starts over after a sign-in: then there are two of the same chat.
    const threads = this.manager?.getChatThreads()?.list().filter((known) => known.id === id) ?? []
    if (threads.length === 0) {
      this.openElsewhere(id)
      return
    }
    const live = this.manager?.liveRunOf(id)
    if (live) {
      this.openRun(live.id)
      return
    }
    if (!(await this.openFromHistory(new Set(threads.map(({ host, sessionId }) => threadKey(host, sessionId)))))) this.fillScreen()
  }

  /** False when none of them is there any more. */
  private async openFromHistory(only: ReadonlySet<string>, isLast = this.press()): Promise<boolean> {
    const found = this.manager?.getSessionHistory()
    await found?.history.refresh()
    for (const archived of [false, true]) {
      const page = await found?.history.page({ folder: found.folder, only, archived, limit: 1 })
      if (page?.items[0]) return this.openPast(page.items[0], isLast)
    }
    isLast()
    notifyGone()
    return false
  }

  private openElsewhere(id: string): void {
    const chat = this.sharedChat(id)
    if (!chat) {
      this.leaveChat()
      this.showList()
      return
    }
    this.opening = null
    this.fillElsewhere(chat)
    this.hideTerminal()
    this.contentEl.addClass('is-chat')
    this.drawTabs()
    this.list?.render()
  }

  private fillElsewhere(chat: SharedChat): void {
    this.leaveChat()
    this.elsewhere = chat
    drawSharedChat(this.chatEl, chat, {
      app: this.host.app,
      openFile: (path) => this.host.openNote(path),
      startedText: dayAndTime(chat.startedAt),
    })
  }

  /** It may have changed on its own device; what is on screen stays. */
  private followElsewhere(): void {
    const { elsewhere } = this
    const chat = elsewhere && this.sharedChat(elsewhere.id)
    if (!elsewhere || chat === elsewhere) return
    if (chat) this.fillElsewhere(chat)
    else {
      this.leaveChat()
      if (this.terminal === null) this.toList()
    }
  }

  private sharedChat(id: string): SharedChat | undefined {
    return this.host.sharedChats?.()?.list().find((chat) => chat.id === id)
  }

  /** The list; beside a wide chat it is there anyway. */
  showList(tab?: ChatListTab): void {
    this.opening = null
    if (tab) this.list?.showTab(tab)
    this.toList()
  }

  private toList(): void {
    if (this.elsewhere) this.leaveChat()
    this.contentEl.removeClass('is-chat')
    this.drawTabs()
    this.list?.render()
  }

  // --- the tabs ---

  /** Before what was pressed is loaded. Returns what tells, once, whether it is to be shown then: nothing else was pressed since. */
  private press(pressed: { tab?: ChatTab; runId?: string } = {}): () => boolean {
    this.opening = pressed
    return () => {
      if (this.opening !== pressed) return false
      this.opening = null
      return true
    }
  }

  /** What can be opened: a chat with one of the AIs, or a terminal. */
  private openAddMenu(button: HTMLElement): void {
    const menu = new Menu()
    const bot = this.contentEl.hasClass('is-chat') ? this.shownBot()?.room : undefined
    menu.addItem((item) => item.setTitle(t('aiChat.newChat', 'New chat')).setIsLabel(true))
    for (const host of getEnabledAiHosts(this.host.settings())) {
      menu.addItem((item) =>
        item
          .setTitle(chatAgentName(host))
          .setIcon('message-circle')
          .onClick(() => (bot === undefined ? this.createHere(host) : this.openNew({ host, bot }))),
      )
    }
    if (this.manager?.supportsShellSessions()) {
      menu.addSeparator()
      menu.addItem((item) =>
        item
          .setTitle(t('aiChat.newTerminal', 'New terminal'))
          .setIcon('square-terminal')
          .onClick(() => this.openTerminal()),
      )
    }
    openMenuAt(menu, button)
  }

  private async openTab(id: string): Promise<void> {
    const tab = this.tabs.find((each) => each.id === id)
    if (!tab) return
    if (tab.kind === 'terminal') {
      this.showTerminal(id)
      return
    }
    if (tab === this.chatTab && this.conversation && this.shown) {
      this.show(this.shown, this.conversation)
      // It may have gone on elsewhere. What is there stays while it is read.
      if (this.shown.kind === 'past' && tab.item) await this.openPast(tab.item, this.press({ tab }))
      return
    }
    if (tab.runId !== undefined && this.manager?.getConversation(tab.runId)) {
      this.openRun(tab.runId)
      return
    }
    const press = this.press({ tab })
    let isPressed = tab.sessionId === undefined
    const isLast = (): boolean => (isPressed = press())
    const opened = tab.item
      ? await this.openPast(tab.item, isLast)
      : tab.sessionId !== undefined && (await this.openFromHistory(new Set([threadKey(tab.host, tab.sessionId)]), isLast))
    if (opened) return
    if (!tab.draft) this.dropTab(tab)
    else if (isPressed) this.openNew({ host: tab.host, project: tab.origin?.project, bot: tab.origin?.bot, from: tab })
  }

  private async closeTab(id: string): Promise<void> {
    const tab = this.tabs.find((each) => each.id === id)
    if (!tab) return
    if (tab.kind === 'chat') {
      this.dropTab(tab)
      return
    }
    if (this.closing.has(id)) return
    this.closing.add(id)
    const isWanted = await this.askToStop(tab).finally(() => this.closing.delete(id))
    // The tab stays until it has ended, for × to be pressed again when it does not.
    if (isWanted) this.manager?.stopRun(id)
  }

  /** Asks when something runs in the terminal; false when it is to go on. */
  private async askToStop(tab: TerminalTab): Promise<boolean> {
    const { id } = tab
    // It was asked about before.
    const isStopping = this.manager?.getRun(id)?.status === 'stopping'
    const sample = isStopping ? { program: null } : await this.manager?.probeShell(id)
    const program = sample ? (sample.program ?? sample.background) : { name: undefined }
    if (!program) return true
    // It may have ended by now, or have been stopped elsewhere.
    const { status, terminalLabel } = this.manager?.getRun(id) ?? {}
    if (status !== 'running' && status !== 'starting') return false
    // The label is of what is, or was a moment ago, in the foreground.
    const label = sample?.background ? undefined : terminalLabel?.trim()
    return showConfirmModal(this.host.app, {
      title: t('aiChat.closeTerminalConfirm', 'Stop “{name}” and close?', { name: label || program.name || this.drawnTerminal(tab).title }),
      message: t('aiChat.closeTerminalStops', 'It is still running in this terminal. Closing stops it.'),
      confirmText: t('aiChat.close', 'Stop and close'),
      cancelText: t('aiChat.cancel', 'Cancel'),
    })
  }

  private chatTabOf(runId: string): ChatTab | undefined {
    return [...this.tabs, ...this.closed].find((tab): tab is ChatTab => tab.kind === 'chat' && tab.runId === runId)
  }

  /** Off the row; what was on screen makes room for the chat under it, or the tab beside it. */
  private dropTab(tab: ChatTab | TerminalTab): void {
    const at = this.tabs.indexOf(tab)
    if (at < 0) return
    this.tabs.splice(at, 1)
    if (tab.kind === 'terminal') {
      this.terminals.get(tab.id)?.destroy()
      this.terminals.delete(tab.id)
      if (this.terminal === tab.id) this.hideTerminal()
    } else {
      if (this.opening?.tab === tab) this.opening = null
      if (tab === this.chatTab) this.leaveChat()
      this.keepUnsent(tab)
      // The AI that was started to look at a past chat is needed only with its tab.
      if (!this.conversation) this.manager?.closeViewedConversation()
    }
    this.fillScreen(at)
  }

  private keepUnsent(tab: ChatTab): void {
    if (tab.resuming || tab.draft) this.closed.add(tab)
  }

  /** Where nothing is left on screen, and nothing is about to be: the tab at this place, or the list. A tab that failed would only try again. */
  private fillScreen(at = this.tabs.length, failed?: ChatTab): void {
    const next = failed ? undefined : (this.tabs[at] ?? this.tabs[at - 1])
    const isEmpty = this.contentEl.hasClass('is-chat') && !this.terminal && !this.conversation && !this.elsewhere
    if (!isEmpty || this.opening) this.drawTabs()
    else if (next) void this.openTab(next.id)
    else this.toList()
  }

  private forgetTabs(): void {
    for (const pane of this.terminals.values()) pane.destroy()
    this.terminals.clear()
    for (const tab of this.tabs) if (tab.kind === 'chat') this.keepUnsent(tab)
    this.tabs = []
    this.opening = null
    this.hideTerminal()
  }

  private selectedTab(): string | undefined {
    if (!this.contentEl.hasClass('is-chat')) return undefined
    return this.terminal ?? this.chatTab?.id ?? ''
  }

  /** The tab the chat has, or a new one. */
  private tabOf(shown: Shown, conversation: ChatConversation): ChatTab {
    const runId = shown.kind === 'run' ? shown.runId : undefined
    const sessionId = conversation.sessionId ?? (shown.kind === 'past' ? shown.chat.sessionId : undefined)
    const isIt = (tab: ChatTab): boolean => (runId !== undefined && tab.runId === runId) || (sessionId !== undefined && tab.host === conversation.host && tab.sessionId === sessionId)
    let tab = [...this.tabs, ...this.closed].find((each): each is ChatTab => each.kind === 'chat' && isIt(each))
    tab ??= { kind: 'chat', id: runId ?? `${conversation.host}:${sessionId ?? ''}`, host: conversation.host, title: '' }
    if (!this.tabs.includes(tab)) this.tabs.push(tab)
    this.closed.delete(tab)
    const origin = this.originOf(shown.kind === 'run' ? shown.record : undefined, conversation)
    return Object.assign(tab, { runId, sessionId, origin, item: shown.kind === 'past' ? shown.chat.item : undefined })
  }

  /** A terminal is there while its shell runs, also one that ran on while Obsidian was closed. */
  private followTerminals(): void {
    const shells = (this.manager?.getRuns() ?? []).filter(({ host, mode }) => host === 'shell' && mode === 'terminal')
    const running = new Set(shells.filter(({ status }) => LIVE.has(status)).map(({ id }) => id))
    for (const tab of this.tabs.filter(({ kind, id }) => kind === 'terminal' && !running.has(id))) this.dropTab(tab)
    for (const id of running) if (!this.tabs.some((tab) => tab.id === id)) this.tabs.push({ kind: 'terminal', id })
    // What one that ended wrote is shown nowhere.
    for (const record of shells) {
      if (LIVE.has(record.status)) continue
      if (!record.viewClosed) notifyCutOff(record)
      this.manager?.releaseRun(record.id)
    }
  }

  private drawTabs(): void {
    this.strip?.render(
      this.tabs.map((tab): PaneTab => (tab.kind === 'chat' ? this.drawnChat(tab) : this.drawnTerminal(tab))),
      this.selectedTab(),
    )
  }

  private drawnChat(tab: ChatTab): PaneTab {
    const conversation = tab === this.chatTab ? this.conversation : tab.runId !== undefined ? this.manager?.getConversation(tab.runId) : undefined
    const busy = conversation?.phase.kind === 'working' || conversation?.phase.kind === 'opening' || tab.resuming
    const live = tab.runId !== undefined && conversation && conversation.phase.kind !== 'ended'
    const state = conversation?.needsUser ? 'waiting' : busy ? 'working' : live ? 'idle' : 'none'
    return { id: tab.id, title: tab.title, tooltip: `${tab.title}\n${chatAgentName(tab.host)}`, state }
  }

  private drawnTerminal(tab: TerminalTab): PaneTab {
    const names = { terminal: t('aiChat.terminal', 'Terminal'), untitled: '' }
    const record = this.manager?.getRun(tab.id)
    const isRunning = record?.status === 'running' || record?.status === 'starting'
    if (isRunning || !tab.name) {
      tab.name = { title: record ? runTabLabel(record, names) : names.terminal, tooltip: record ? runTabTooltip(record, names) : names.terminal }
    }
    const { title, tooltip } = tab.name
    if (isRunning) return { id: tab.id, title, tooltip }
    return { id: tab.id, title, tooltip: `${tooltip}\n${t('taskChuteView.aiTask.status.stopping', 'Stopping')}`, isStopping: true }
  }

  // --- the terminals ---

  private openTerminal(): void {
    const id = this.startTerminal()
    if (id !== undefined) this.showTerminal(id)
  }

  /** Starts a terminal in the folder of the vault. */
  private startTerminal(): string | undefined {
    const { manager } = this
    if (!manager) return undefined
    const name = t('aiChat.terminal', 'Terminal')
    const taken = new Set(this.tabs.map(({ id }) => manager.getRun(id)?.taskName))
    let count = 1
    while (taken.has(count === 1 ? name : `${name} ${count}`)) count += 1
    try {
      const { id } = manager.startShellSession({ name: count === 1 ? name : `${name} ${count}` })
      this.followTerminals()
      return id
    } catch (error) {
      console.error('[ChatView] Could not start a terminal', error)
      new Notice(error instanceof Error ? error.message : String(error))
      return undefined
    }
  }

  /** Hidden until it is shown; undefined when it has ended. */
  private terminalPane(id: string): TerminalPane | undefined {
    const { manager } = this
    const record = manager?.getRun(id)
    const known = this.terminals.get(id)
    if (known || !manager || !record) return known
    const pane = new TerminalPane(this.terminalsEl, manager, record)
    pane.show(false)
    this.terminals.set(id, pane)
    return pane
  }

  private showTerminal(id: string): void {
    if (!this.terminalPane(id)) return
    this.opening = null
    this.terminal = id
    this.lastTerminal = id
    this.contentEl.addClasses(['is-chat', 'is-terminal'])
    this.chatEl.toggleAttribute('inert', true)
    for (const [each, pane] of this.terminals) pane.show(each === id)
    this.drawTabs()
    this.list?.render()
  }

  private hideTerminal(): void {
    this.terminal = null
    this.contentEl.removeClass('is-terminal')
    this.chatEl.toggleAttribute('inert', false)
    for (const pane of this.terminals.values()) pane.show(false)
  }

  /** The terminal used last, or another one, whose shell is known to be at its prompt, with nothing put there before. */
  private async freeTerminal(): Promise<string | undefined> {
    const ids = this.tabs.filter(({ kind }) => kind === 'terminal').map(({ id }) => id)
    for (const id of ids.sort((left, right) => Number(right === this.lastTerminal) - Number(left === this.lastTerminal))) {
      const sample = await this.manager?.probeShell(id)
      if (sample?.program !== null || this.manager?.getRun(id)?.status !== 'running') continue
      const pane = this.terminalPane(id)
      if (!pane || pane.holdsCommand) continue
      pane.holdsCommand = true
      return id
    }
    return undefined
  }

  /** Puts the command in a terminal that is free, or a new one. */
  private async toTerminal(command: string): Promise<void> {
    const isLast = this.press()
    const id = (await this.freeTerminal()) ?? this.startTerminal()
    const isShown = isLast()
    if (id === undefined) {
      this.fillScreen()
      return
    }
    if (isShown) this.showTerminal(id)
    const isPut = await this.terminalPane(id)?.put(command)
    if (isPut === false) {
      await this.contentEl.win.navigator.clipboard.writeText(visibleText(command))
      new Notice(t('aiChat.severalLines', 'This shell would run the lines at once, so they were copied instead. Paste them when you are ready.'))
    } else if (this.manager?.getRun(id)?.status !== 'running') return
    if (hasUnseen(command)) new Notice(t('aiChat.unseenRemoved', 'Characters that cannot be seen were removed from the command. Check that the names in it are still right.'))
  }

  /** The chat with a Bot that is open, or a new one. */
  openBot(room: string): void {
    const live = (this.manager?.getRuns() ?? [])
      .filter((record) => record.mode === 'chat' && LIVE.has(record.status) && record.origin?.bot === room)
      .sort((left, right) => right.startedAt - left.startedAt)[0]
    if (live) {
      this.openRun(live.id)
      this.screen?.composer.focus()
    } else this.openNew({ bot: room })
  }

  /** The Bot a chat is with; undefined when it is gone. */
  private botOf(origin: ChatOrigin): { room: string; name: string } | undefined {
    const name = origin.bot === undefined ? undefined : this.host.bots?.()?.name(origin.bot)
    return origin.bot === undefined || name === undefined ? undefined : { room: origin.bot, name }
  }

  /** Of the list: whom it is with, and what about. */
  private titleInList(origin: ChatOrigin, title: string): string {
    const bot = this.botOf(origin)
    return bot ? `🤖 ${bot.name} › ${title}` : title
  }

  /** A new chat about the project on screen, or about none. */
  private createHere(host?: AiTaskHost): void {
    const project = this.currentScreen.scope()?.project
    // It is on no screen: the way back leads to where it is listed.
    if (project === undefined) this.list?.showTab('all')
    this.openNew({ host, project })
  }

  private chooseProject(button: HTMLElement): void {
    const menu = new Menu()
    for (const { path, name } of this.host.projects()) {
      menu.addItem((item) => item.setTitle(name).setIcon('folder').onClick(() => this.openNew({ project: path })))
    }
    menu.addSeparator()
    menu.addItem((item) => item.setTitle(t('aiChat.noProject', 'No project')).setIcon('circle').onClick(() => this.openNew({})))
    menu.addSeparator()
    menu.addItem((item) =>
      item
        .setTitle(t('aiChat.createProject', 'Create a new project'))
        .setIcon('plus')
        .onClick(() => this.host.createProject((path) => this.openNew({ project: path }))),
    )
    openMenuAt(menu, button)
  }

  /** A new chat of no task. One that nothing was sent to yet is opened again. */
  openNew({ host, draft, project, bot, send, from }: NewChat): void {
    const { manager } = this
    if (!manager) return
    const settings = this.host.settings()
    const wanted = host ?? resolveDefaultAiHost(settings)
    const unsent = this.unsentRuns()
    const same = unsent.find((record) => (host === undefined || record.host === host) && record.origin?.project === project && record.origin?.bot === bot)
    // The chat on screen is left for another: what was being written goes along.
    const shownId = this.shown?.kind === 'run' ? this.shownRecord()?.id : undefined
    const leaves = from !== undefined || (same?.id !== shownId && unsent.some(({ id }) => id === shownId))
    const left = from ?? this.chatTab
    const isLast = this.press({ tab: from, runId: same?.id })
    const open = (runId: string): void => {
      this.openRun(runId)
      const written = leaves ? left?.draft : draft
      if (leaves && left) left.draft = undefined
      if (from) this.dropTab(from)
      if (written) this.screen?.composer.restore(written)
      this.screen?.composer.focus()
    }
    if (same) {
      // They may have been written or changed since it was opened.
      void manager.readInstructions(same).then(() => {
        if (isLast()) open(same.id)
        if (send !== undefined) manager.getConversation(same.id)?.send({ text: send, attachments: [] })
      })
      return
    }
    const folder = manager.getSessionHistory()?.folder
    if (folder === undefined) {
      isLast()
      return
    }
    manager.startAgentSession({ host: wanted, cwd: folder, name: '', prompt: send ?? '', project, bot }).then(
      (record) => {
        if (!isLast()) {
          // An empty chat that nobody sees is of no use. It may have been asked for twice.
          const isWanted = this.opening?.runId === record.id || this.chatTabOf(record.id)
          if (send === undefined && !isWanted) manager.stopRun(record.id)
          return
        }
        open(record.id)
        // The other empty chat is of no use any more, unless something was sent in it since.
        const empty = new Set(this.unsentRuns().map(({ id }) => id))
        for (const { id } of unsent) {
          const tab = this.chatTabOf(id)
          if (tab?.draft || !empty.has(id)) continue
          manager.stopRun(id)
          if (tab) this.dropTab(tab)
        }
      },
      (error: unknown) => {
        isLast()
        notifyFailure(error)
        this.fillScreen(undefined, from)
      },
    )
  }

  // --- the list ---

  private activeChats(): ActiveChat[] {
    const { manager } = this
    if (!manager) return []
    const scope = this.currentScreen.scope()
    return manager
      .getRuns()
      .filter((record) => record.mode === 'chat' && (LIVE.has(record.status) || record.status === 'interrupted'))
      .flatMap((record): ActiveChat[] => {
        const conversation = manager.getConversation(record.id)
        if (!conversation || record.host === 'shell' || !hasMessages(conversation)) return []
        const { phase } = conversation
        const origin = this.originOf(record, conversation)
        return [
          {
            ...this.placeOf(origin, scope),
            runId: record.id,
            host: record.host,
            title: this.titleInList(origin, titleOf(record.taskName, conversation)),
            snippet: lastText(conversation),
            startedAt: record.startedAt,
            sessionId: conversation.sessionId,
            state:
              wasCutOff(record) || phase.kind === 'interrupted'
                ? 'interrupted'
                : conversation.needsUser
                  ? 'waiting'
                  : phase.kind === 'working' || phase.kind === 'opening'
                    ? 'working'
                    : 'idle',
          },
        ]
      })
      .sort((left, right) => right.startedAt - left.startedAt)
  }

  private knownChats(): KnownChats {
    const scope = this.currentScreen.scope()
    const threads = this.manager?.getChatThreads()?.list() ?? []
    // Most of them are of the same few projects.
    const present = new Map<string, boolean>()
    const exists = (path: string): boolean => {
      const known = present.get(path) ?? this.host.projectName(path) !== undefined
      present.set(path, known)
      return known
    }
    return new Map(
      threads.map((thread) => [threadKey(thread.host, thread.sessionId), { ...this.placeOf(thread, scope, exists), name: this.titleInList(thread, thread.name) }]),
    )
  }

  private elsewhereChats(): ElsewhereChat[] {
    const shared = this.manager ? (this.host.sharedChats?.()?.list() ?? []) : []
    const own = new Set(this.manager?.getChatThreads()?.list().map(({ id }) => id))
    const scope = this.currentScreen.scope()
    return shared
      .filter(({ id }) => !own.has(id))
      .map((chat) => ({ ...this.placeOf(chat, scope), id: chat.id, host: chat.host, title: chat.name, updatedAt: chat.updatedAt }))
  }

  /** What the run on screen, or in the list, was started from. */
  private originOf(record: AiRunRecord | undefined, { host, sessionId }: ChatConversation): ChatOrigin {
    return this.manager?.getChatThreads()?.find(host, sessionId) ?? record?.origin ?? {}
  }

  private placeOf(
    origin: ChatOrigin,
    scope: ReturnType<CurrentChatScreen['scope']>,
    exists = (path: string): boolean => this.host.projectName(path) !== undefined,
  ): ChatPlace {
    const { project } = origin
    return {
      ...(project !== undefined && exists(project) ? { project } : {}),
      onScreen: scope?.has(origin) ?? false,
    }
  }

  private selected(): ReturnType<ConstructorParameters<typeof ChatList>[1]['selected']> {
    if (this.elsewhere) return { elsewhereId: this.elsewhere.id }
    if (this.shown?.kind === 'run') return { runId: this.shown.runId, sessionId: this.conversation?.sessionId }
    return { sessionId: this.shown?.chat.sessionId }
  }

  private unsentRuns(): AiRunRecord[] {
    const { manager } = this
    return (manager?.getRuns() ?? []).filter((record) => {
      if (record.mode !== 'chat' || record.taskPath !== '' || !LIVE.has(record.status)) return false
      const conversation = manager?.getConversation(record.id)
      return conversation !== undefined && !hasMessages(conversation)
    })
  }

  /** False when it is gone; it is not opened either when something else was pressed meanwhile. */
  private async openPast(item: AgentSessionListItem, isLast = this.press()): Promise<boolean> {
    const { manager } = this
    const found = manager?.getSessionHistory()
    const isThere = manager && found && (await found.history.canResume(item))
    const past = isThere ? await manager.readPastChat(item) : null
    const isShown = isLast()
    if (!manager || !found) return false
    if (!isThere) {
      notifyGone()
      void this.list?.refresh()
      return false
    }
    if (!isShown) return true
    // Its AI may have been started meanwhile.
    const live = manager.getRuns().find(({ id, mode, status, host }) => mode === 'chat' && LIVE.has(status) && host === item.host && manager.getConversation(id)?.sessionId === item.id)
    if (live) {
      this.openRun(live.id)
      return true
    }
    const title = manager.getChatThreads()?.find(item.host, item.id)?.name || item.title
    const chat: PastChat = { host: item.host, sessionId: item.id, cwd: item.cwd, title, item }
    const conversation = manager.viewConversation(chat, past)
    this.show({ kind: 'past', chat }, conversation)
    return true
  }

  private async closeChat({ runId, title }: ActiveChat): Promise<void> {
    const { manager } = this
    const record = manager?.getRun(runId)
    if (!manager || !record) return
    if (LIVE.has(record.status)) {
      const confirmed = await showConfirmModal(this.host.app, {
        title: t('aiChat.closeConfirm', 'Stop the AI and close?'),
        message:
          record.taskPath === ''
            ? t('aiChat.closeStops', 'The AI of “{name}” is still running. Closing stops it.', { name: title })
            : t('aiChat.closeStopsTimer', 'The AI of “{name}” is still running. Closing stops it, and the timer.', { name: title }),
        confirmText: t('aiChat.close', 'Stop and close'),
        cancelText: t('aiChat.cancel', 'Cancel'),
      })
      if (!confirmed) return
    }
    const tab = this.tabs.find((each) => each.kind === 'chat' && each.runId === runId)
    if (tab) this.dropTab(tab)
    if (this.shown?.kind === 'run' && this.shown.runId === runId) this.leaveChat()
    const isLive = LIVE.has(record.status)
    if (!isLive) {
      this.keepUndelivered(record)
      manager.releaseRun(runId)
    }
    this.showList()
    if (isLive) await this.host.stop(record)
  }

  // --- the chat ---

  private show(shown: Shown, conversation: ChatConversation): void {
    this.opening = null
    const tab = this.tabOf(shown, conversation)
    const isBeingWritten = tab.draft !== undefined
    this.fill(tab, shown, conversation)
    this.hideTerminal()
    this.contentEl.addClass('is-chat')
    this.draw()
    this.screen?.messages.showEnd()
    if (isBeingWritten) this.screen?.composer.focus()
    this.list?.render()
  }

  /** Puts the chat in the pane, also under a terminal or beside the list, which stay as they are. */
  private fill(tab: ChatTab, shown: Shown, conversation: ChatConversation): void {
    if (this.conversation !== conversation) {
      const hadFocus = this.chatEl.contains(this.chatEl.doc.activeElement)
      this.leaveChat()
      this.conversation = conversation
      this.chatTab = tab
      this.unwatchConversation = conversation.onChange(() => this.scheduleDraw())
      this.shown = shown
      this.buildChat(conversation)
      if (tab.draft) this.screen?.composer.restore(tab.draft)
      tab.draft = undefined
      if (hadFocus) this.screen?.composer.focus()
    }
    this.shown = shown
    // The history on screen is of a chat that ended: its agent is not needed.
    if (shown.kind === 'run') this.manager?.closeViewedConversation()
  }

  /** What was being written stays with its tab. */
  private leaveChat(): void {
    // One that was stopped is let go of, with what still waited in it.
    const isGone = this.shown?.kind === 'run' && !this.manager?.getRun(this.shown.runId)
    const draft = joinDrafts([isGone ? this.conversation?.takeUndelivered() : null, this.screen?.composer.draft])
    if (this.chatTab && draft) this.chatTab.draft = draft
    if (this.chatTab && isGone && this.conversation?.isBlank) this.chatTab.sessionId = undefined
    this.unwatchConversation?.()
    this.unwatchConversation = null
    if (this.screen) {
      this.screen.composer.destroy()
      this.removeChild(this.screen.messages)
    }
    this.screen = null
    this.conversation = null
    this.shown = null
    this.chatTab = null
    this.elsewhere = null
    this.chatEl.empty()
  }

  private buildChat(conversation: ChatConversation): void {
    const drawBlock = this.shownOrigin().bot === undefined ? undefined : this.blockDrawer(conversation)
    const toTerminal = this.manager?.supportsShellSessions() ? (command: string) => void this.toTerminal(command) : undefined
    const messages = this.addChild(new ChatMessages(this.chatEl, this.host.app, conversation, drawBlock, toTerminal))
    const bottom = this.chatEl.createDiv({ cls: 'ai-chat__bottom' })
    const queueEl = bottom.createDiv({ cls: 'ai-chat__queue' })
    const composer = new ChatComposer(bottom, this.composerOptions(conversation))
    this.screen = { messages, composer, queueEl, drawnStart: null, drawnEnd: '' }
  }

  private shownOrigin(): ChatOrigin {
    return this.conversation ? this.originOf(this.shownRecord(), this.conversation) : {}
  }

  private shownBot(): { room: string; name: string } | undefined {
    return this.botOf(this.shownOrigin())
  }

  /** What a Bot wrote for the pane; gone with the Bot. */
  private blockDrawer(conversation: ChatConversation): ConstructorParameters<typeof ChatMessages>[3] {
    return (el, block, blockId) => {
      const bot = this.shownBot()
      if (!bot) return
      this.host.bots?.()?.drawBlock(el, block, {
        room: bot.room,
        blockId: `${conversation.sessionId ?? ''}:${blockId}`,
        send: (text) => void this.send({ text, attachments: [] }),
        mention: (text) => conversation.mention(text),
      })
    }
  }

  private instructionsOf(conversation: ChatConversation): string | undefined {
    return this.originOf(this.shownRecord(), conversation).instructions
  }

  /** Over the messages: when a past chat was started, and that the project's instructions were handed over. */
  private drawStart(el: HTMLElement, conversation: ChatConversation): void {
    const record = this.shownRecord()
    const instructions = this.instructionsOf(conversation)
    el.empty()
    const startedAt = record ? undefined : this.manager?.getChatThreads()?.find(conversation.host, conversation.sessionId)?.startedAt
    if (startedAt !== undefined) el.createDiv({ cls: 'ai-chat__started', text: dayAndTime(startedAt) })
    const bot = record ? this.shownBot() : undefined
    const lastRun = bot && this.host.bots?.()?.lastRun(bot.room)
    if (lastRun) el.createDiv({ cls: 'ai-chat__started', text: lastRun })
    if (instructions === undefined) return
    const passed = el.createEl('button', { cls: 'clickable-icon ai-chat__instructions', attr: { type: 'button' } })
    createIconSpan(passed, 'file-text')
    passed.createSpan({ text: t('aiChat.instructionsPassed', 'Instructions passed') })
    passed.addEventListener('click', () => this.host.openNote(instructions))
  }

  /** A chat about a project has no name until something is sent. */
  private nameOf(conversation: ChatConversation, fallback: string): string {
    const bot = this.shownBot()
    if (bot) return bot.name
    const record = this.shownRecord()
    const project = record?.origin?.project
    const projectName = project !== undefined && !hasMessages(conversation) ? this.host.projectName(project) : undefined
    return projectName === undefined ? titleOf(record?.taskName ?? fallback, conversation) : `${projectName} › ${chatAgentName(conversation.host)}`
  }

  private composerOptions(conversation: ChatConversation): ConstructorParameters<typeof ChatComposer>[1] {
    const record = this.shownRecord()
    const bot = this.shownBot()
    const fresh = record?.taskPath === '' && !hasMessages(conversation)
    return {
      app: this.host.app,
      conversation,
      hosts: fresh ? getEnabledAiHosts(this.host.settings()) : [],
      ...(bot ? { placeholder: t('aiChat.messageBot', 'Talk to the bot') } : {}),
      onSend: (draft) => void this.send(draft),
      onHost: (host) => this.openNew({ host, draft: this.screen?.composer.draft, project: record?.origin?.project, bot: record?.origin?.bot }),
    }
  }

  /** The run on screen; what was known of it last once it was stopped, which lets go of it. */
  private shownRecord(): AiRunRecord | undefined {
    return this.shown?.kind === 'run' ? (this.manager?.getRun(this.shown.runId) ?? this.shown.record) : undefined
  }

  private scheduleDraw(): void {
    if (this.drawTimer !== undefined) return
    this.drawTimer = window.setTimeout(() => {
      this.drawTimer = undefined
      this.draw()
    }, DRAW_EVERY_MS)
  }

  private draw(): void {
    const { conversation, screen } = this
    if (!conversation || !screen) return
    const { chatTab } = this
    if (chatTab) {
      chatTab.sessionId = conversation.sessionId ?? chatTab.sessionId
      chatTab.title = this.shown?.kind === 'past' ? (this.shownBot()?.name ?? this.shown.chat.title) : this.nameOf(conversation, chatTab.title)
      this.drawTabs()
    }
    const instructions = this.instructionsOf(conversation) ?? ''
    if (screen.drawnStart !== instructions) {
      screen.drawnStart = instructions
      this.drawStart(screen.messages.startEl, conversation)
    }
    screen.messages.render()
    this.drawQueue(conversation, screen.queueEl)
    this.drawEnd(conversation)
    screen.composer.setOptions(this.composerOptions(conversation))
    screen.messages.follow()
  }

  /** The card or the dots under the messages; left alone while they stay the same, so that a button can be pressed. */
  private drawEnd(conversation: ChatConversation): void {
    const { screen } = this
    if (!screen) return
    const { phase } = conversation
    const record = this.shownRecord()
    const cutOff = record !== undefined && wasCutOff(record) && phase.kind === 'ended'
    const state = JSON.stringify([phase, cutOff, this.chatTab?.resuming !== undefined])
    if (state === screen.drawnEnd) return
    screen.drawnEnd = state
    const { endEl } = screen.messages
    endEl.empty()
    const cards: ChatCardHost = {
      openSetup: () => this.openSetup(conversation),
      openList: () => {
        this.leaveChat()
        this.showList()
      },
    }
    const ask = t('aiChat.interrupted.ask', 'Continue')
    if (this.chatTab?.resuming) screen.messages.drawSent(endEl, this.chatTab.resuming.draft)
    if (this.chatTab?.resuming || phase.kind === 'working' || (phase.kind === 'opening' && (this.shown?.kind === 'past' || hasMessages(conversation)))) {
      workingRow(endEl, conversation)
    } else if (phase.kind === 'setup') setupCard(endEl, conversation, phase, cards)
    else if (phase.kind === 'signIn') signInCard(endEl, conversation, phase, cards)
    else if (phase.kind === 'interrupted') interruptedCard(endEl, phase.message, () => conversation.goOn(ask), cards)
    else if (cutOff) interruptedCard(endEl, '', () => void this.send({ text: ask, attachments: [] }), cards)
  }

  private drawQueue(conversation: ChatConversation, el: HTMLElement): void {
    // Left alone while it stays the same, so that its buttons can be pressed.
    const waits = conversation.queue.length > 0 && conversation.phase.kind === 'idle'
    const state = JSON.stringify([conversation.queue.map(({ id }) => id), waits])
    if (state === el.dataset['drawn']) return
    el.dataset['drawn'] = state
    el.empty()
    for (const draft of conversation.queue) {
      const row = el.createDiv({ cls: 'ai-chat__queued' })
      row.createSpan({ cls: 'ai-chat__queued-label', text: t('aiChat.sendLater', 'Send later') })
      row.createSpan({ cls: 'ai-chat__queued-text', text: draft.text || draft.attachments.map(({ name }) => name).join(', ') })
      iconButton(row, 'pencil', t('aiChat.edit', 'Edit'), () => {
        const taken = conversation.unqueue(draft.id)
        if (!taken) return
        this.screen?.composer.restore(taken)
        this.screen?.composer.focus()
      })
      iconButton(row, 'x', t('aiChat.remove', 'Remove'), () => conversation.unqueue(draft.id))
    }
    // After a stop they wait until the user says so.
    if (waits) {
      textButton(el.createDiv({ cls: 'ai-chat__queue-send' }), t('aiChat.sendNow', 'Send now'), () => conversation.sendQueued())
    }
  }

  private async send(draft: ChatDraft): Promise<void> {
    const { conversation, shown, manager, chatTab: tab } = this
    if (!conversation || !shown || !manager || !tab) return
    this.screen?.messages.showEnd()
    // The one before is not with the AI yet, though it may run already.
    if (tab.resuming) {
      this.screen?.composer.restore(draft)
      return
    }
    if (shown.kind === 'run' && conversation.phase.kind !== 'ended') {
      conversation.send(draft)
      return
    }
    const { sessionId } = conversation
    if (sessionId === undefined) {
      this.screen?.composer.restore(draft)
      return
    }
    const record = this.shownRecord()
    const first = conversation.items.find((item) => item.kind === 'user')
    const firstMessage = first?.kind === 'user' ? first.text : ''
    const chat: PastChat =
      shown.kind === 'past'
        ? { ...shown.chat, firstMessage }
        : { firstMessage,  host: conversation.host, sessionId, cwd: record?.cwd ?? manager.getSessionHistory()?.folder ?? '', title: titleOf(record?.taskName ?? '', conversation), ...(record?.taskPath ? { taskPath: record.taskPath } : {}) }
    const resuming = { draft, manager }
    tab.resuming = resuming
    this.draw()
    // What is on screen by the time it has started may be another tab, or another pane; AI may be off.
    const isOn = (): boolean => this.host.manager() === manager
    try {
      // The task it was of runs again, with its timer; otherwise it goes on by itself.
      const ofTask = this.shownOrigin().bot === undefined ? await this.host.resumeTask(chat) : undefined
      const next = ofTask === undefined && isOn() ? await this.resumeAlone(chat) : ofTask
      const started = next && isOn() ? manager.getConversation(next) : undefined
      if (next && started && started.phase.kind !== 'ended') {
        tab.resuming = undefined
        started.send(draft)
        if (record?.status === 'interrupted') manager.releaseRun(record.id)
        Object.assign(tab, { runId: next, item: undefined })
        const pane = this.paneOf(tab)
        if (tab === pane.chatTab) pane.fill(tab, { kind: 'run', runId: next, record: manager.getRun(next) }, started)
        pane.giveBack(tab, conversation.takeUndelivered())
      }
    } catch (error) {
      notifyFailure(error)
    }
    const pane = this.paneOf(tab)
    if (tab.resuming === resuming) pane.giveBack(tab, draft)
    pane.draw()
    pane.drawTabs()
  }

  /** The pane that has the tab: this one may have been closed, and opened again as another. */
  private paneOf(tab: ChatTab): ChatView {
    const views = this.host.app.workspace.getLeavesOfType(VIEW_TYPE_AI_CHAT).map(({ view }) => view)
    return views.find((view): view is ChatView => view instanceof ChatView && view.tabs.includes(tab)) ?? this
  }

  /** The message that was not sent is in its own chat again. */
  private giveBack(tab: ChatTab, draft: ChatDraft | undefined): void {
    if (!draft) return
    if (tab.resuming?.draft === draft) tab.resuming = undefined
    if (tab === this.chatTab) this.screen?.composer.restore(draft)
    else tab.draft = joinDrafts([draft, tab.draft])
    if (this.selectedTab() === tab.id) {
      this.screen?.composer.focus()
      return
    }
    new Notice(t('aiChat.notSent', 'Your message to “{name}” was not sent. It is still there when you open the chat again.', { name: tab.title }))
  }

  /** A chat that was stopped is let go of: what its AI never got is in its tab, which is back when it was closed. */
  private keepUndelivered(record: AiRunRecord): void {
    const conversation = this.manager?.getConversation(record.id)
    // The one on screen is asked once it is left.
    const draft = this.chatTab?.runId === record.id ? undefined : conversation?.takeUndelivered()
    if (!conversation || !draft) return
    const tab = this.tabOf({ kind: 'run', runId: record.id, record }, conversation)
    tab.title ||= this.botOf(tab.origin ?? {})?.name ?? titleOf(record.taskName, conversation)
    if (conversation.isBlank) tab.sessionId = undefined
    this.giveBack(tab, draft)
  }

  private async resumeAlone(chat: PastChat): Promise<string | null> {
    const record = await this.manager?.resumeAgentSession({ host: chat.host, sessionId: chat.sessionId, cwd: chat.cwd, name: chat.title })
    return record?.id ?? null
  }

  private openSetup(conversation: ChatConversation): void {
    const { manager } = this
    if (!manager) return
    new AcpSetupModal(this.host.app, {
      settings: this.host.settings(),
      host: conversation.host,
      check: (host, onChange) => manager.checkSetup(host, onChange),
      signIn: (host, signal) => manager.signInToAgent(host, signal),
      openSettings: () => this.host.openSettings(),
      onDone: (_host, ready) => {
        if (!ready) return
        // What was missing is there: the chat goes on by itself.
        if (conversation.phase.kind === 'setup') void conversation.recheckSetup()
        else if (conversation.phase.kind === 'signIn') void conversation.recheckSignIn()
      },
    }).open()
  }

  // --- following the manager ---

  private watchManager(): void {
    this.unwatchManager?.()
    this.leaveChat()
    this.forgetTabs()
    this.manager = this.host.manager()
    // AI was turned off: what was on its way is not sent any more.
    for (const tab of this.closed) if (tab.resuming && tab.resuming.manager !== this.manager) this.giveBack(tab, tab.resuming.draft)
    // No list has a chat that was stopped before its AI kept it: only its tab leads to what was written.
    for (const tab of this.manager ? this.closed : []) {
      if (tab.sessionId !== undefined || this.manager?.getRun(tab.runId ?? '')) continue
      this.closed.delete(tab)
      this.tabs.push(tab)
    }
    this.followTerminals()
    this.unwatchManager =
      this.manager?.onChange((record, change) => {
        if (change === 'persisted' && record.status === 'stopped') this.keepUndelivered(record)
        this.scheduleList(change === 'persisted')
        this.scheduleDraw()
      }) ?? null
    void this.settleTerminals()
  }

  /** Windows is asked whether terminals work, which takes a moment. */
  private async settleTerminals(): Promise<void> {
    const { manager } = this
    if (!manager || manager.supportsShellSessions()) return
    await manager.settleShellSessionSupport()
    if (manager !== this.manager || !manager.supportsShellSessions()) return
    this.screen?.messages.offerTerminal((command) => void this.toTerminal(command))
  }

  /** `reread` when a chat ended, whose row comes from the agent's own files then. */
  private scheduleList(reread: boolean): void {
    this.rereads ||= reread
    window.clearTimeout(this.listTimer)
    this.listTimer = window.setTimeout(() => {
      const { rereads } = this
      this.rereads = false
      this.followTerminals()
      this.drawTabs()
      if (rereads) void this.list?.refresh()
      else this.list?.render()
    }, 300)
  }
}

function hasMessages(conversation: ChatConversation): boolean {
  return conversation.items.some(({ kind }) => kind === 'user') || conversation.queue.length > 0
}

function titleOf(name: string, conversation: ChatConversation): string {
  return chatName(name, conversation.items) || t('aiChat.newChat', 'New chat')
}

function lastText(conversation: ChatConversation): string {
  const texts = conversation.items.flatMap((item) => (item.kind === 'reply' ? splitReply(item.text).text : item.kind === 'user' ? item.text : []))
  return (texts[texts.length - 1] ?? '').slice(0, 300)
}

/** "Yesterday 18:40", in the language of the screens. */
function dayAndTime(at: number): string {
  const locale = getCurrentLocale()
  const day = (time: number): number => new Date(time).setHours(0, 0, 0, 0)
  const days = Math.round((day(at) - day(Date.now())) / 86_400_000)
  const time = new Date(at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
  const date =
    days > -2
      ? new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(days, 'day')
      : new Date(at).toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' })
  return `${date} ${time}`
}

function notifyGone(): void {
  new Notice(t('aiChat.gone', 'This chat can no longer be found (its file or folder is gone).'))
}

/** Why a terminal did not start, or was cut off. A shell that ended by itself has an exit code. */
function notifyCutOff({ status, exitCode, terminalNotice, errorMessage }: AiRunRecord): void {
  if ((status !== 'failed' && status !== 'interrupted') || exitCode !== null || terminalNotice?.quiet) return
  const message = terminalNotice?.message ?? errorMessage
  if (message) new Notice(message)
}

function notifyFailure(error: unknown): void {
  console.error('[ChatView] Could not start the chat', error)
  const message = error instanceof Error ? error.message : String(error)
  new Notice(t('aiChat.startFailed', 'Could not start the chat: {error}', { error: message }))
}
