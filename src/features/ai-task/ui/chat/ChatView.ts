import { ItemView, Menu, Notice, debounce, type App, type WorkspaceLeaf } from 'obsidian'
import { getCurrentLocale, t } from '@/i18n'
import { VIEW_TYPE_AI_CHAT, type TaskChuteSettings } from '@/types'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import type { ChatConversation, ChatDraft } from '@/features/ai-task/chat/ChatConversation'
import { chatName } from '@/features/ai-task/chat/chatName'
import { NEW_CHAT, OpenChatTabs } from '@/features/ai-task/chat/openChatTabs'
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
import { getAiQuotas } from '@/features/ai-task/quota/AiQuotas'
import { createIconSpan } from '@/ui/icons'
import { ChatQuota } from './ChatQuota'
import { AcpSetupModal } from '../setup/AcpSetupModal'
import { FoldedProjects } from './foldedProjects'
import { interruptedCard, setupCard, signInCard, type ChatCardHost } from './ChatCards'
import { ChatComposer } from './ChatComposer'
import { ChatList, type ActiveChat, type ChatListTab, type ChatPlace, type ElsewhereChat, type KnownChats } from './ChatList'
import { ChatMessages, workingRow } from './ChatMessages'
import type { ChatBots } from './chatBots'
import { iconButton, textButton } from './chatDom'
import { ChatTabs, type ChatTab } from './ChatTabs'
import { PastChatsModal } from './PastChatsModal'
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
  /** Where TaskChute writes what it recorded. */
  recordsFolder(): string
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
  /** Undefined when the note is gone. */
  goalName(path: string): string | undefined
  startGoalChat(path: string, mode: 'advance' | 'brainstorm'): void
  /** Asks for a new project; `onCreated` gets its note. */
  createProject(onCreated: (path: string) => void): void
  openNote(path: string): void
  /** The dialog that a project's instructions are written in; undefined where they cannot be. */
  editProject(path: string): void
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
}

/** The Bot whose chats are the only ones, as a part of the Bots' screen. */
export interface OnlyBot {
  id: string
  /** Its folder. */
  room: string
  /** Draws what the screen keeps at the end of the row of tabs. */
  drawEnd?(el: HTMLElement): void
}

type Shown = { kind: 'run'; runId: string; record?: AiRunRecord } | { kind: 'past'; chat: PastChat }

/** From this width on, the list and the chat are side by side. */
const WIDE = 640
/** Agents send many small pieces: the screen follows them at this pace. */
const DRAW_EVERY_MS = 60
const LIVE = new Set<AiRunRecord['status']>(['starting', 'running', 'stopping'])

/** Those that are open, to leave alone the empty chat another one shows. */
const openViews = new Set<ChatView>()
/** By the Bot's id: another Bot can be looked at in between. */
const draftsOf = new Map<string, Map<string, ChatDraft>>()

/**
 * The chats with the AIs, in the right sidebar: the list, and one chat. As a
 * part of the Bots' screen it is the chats with one Bot, as tabs instead.
 */
export class ChatView extends ItemView {
  private list: ChatList | null = null
  private chatEl!: HTMLElement
  private shown: Shown | null = null
  private conversation: ChatConversation | null = null
  /** The chat of another device on screen, instead of `shown`. */
  private elsewhere: SharedChat | null = null
  /** What is on screen of `conversation`. */
  private screen: { messages: ChatMessages; composer: ChatComposer; nameEl: HTMLElement; stateEl: HTMLElement; queueEl: HTMLElement; quota: ChatQuota; drawnStart: string | null; drawnEnd: string } | null = null
  private manager: AiTaskManager | undefined
  private unwatchManager: (() => void) | null = null
  private unwatchConversation: (() => void) | null = null
  private drawTimer: number | undefined
  private listTimer: number | undefined
  /** The next draw of the list reads the agents' files again. */
  private rereads = false
  private readonly currentScreen: CurrentChatScreen
  /** While a past chat is being started again. */
  private resuming = false
  /** The past chat the manager has open is the one this view asked for. */
  private hasViewed = false
  private tabs: ChatTabs | null = null
  private readonly openTabs: OpenChatTabs | null
  /** What was written in the tabs that are not on screen. */
  private readonly drafts: Map<string, ChatDraft>

  constructor(
    leaf: WorkspaceLeaf,
    private readonly host: ChatViewHost,
    private readonly onlyBot?: OnlyBot,
  ) {
    super(leaf)
    this.openTabs = onlyBot ? new OpenChatTabs(host.app, onlyBot.id) : null
    this.drafts = (onlyBot && draftsOf.get(onlyBot.id)) ?? new Map<string, ChatDraft>()
    if (onlyBot) draftsOf.set(onlyBot.id, this.drafts)
    this.currentScreen = new CurrentChatScreen(host.app)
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
    this.registerEvent(this.host.app.metadataCache.on('changed', () => this.rereadPassed()))
    openViews.add(this)
    if (this.onlyBot !== undefined) {
      this.contentEl.addClass('is-only-chat')
      this.tabs = new ChatTabs(this.contentEl, {
        tabs: () => this.chatTabs(),
        active: () => this.openTabs?.active ?? NEW_CHAT,
        open: (id) => this.openTab(id),
        close: (tab) => void this.closeTab(tab),
        create: () => this.createTab(),
        history: () => void this.choosePast(),
        drawEnd: this.onlyBot.drawEnd?.bind(this.onlyBot),
      })
      this.chatEl = this.contentEl.createDiv({ cls: 'ai-chat__chat' })
      this.watchManager()
      this.showList()
      return
    }
    this.list = new ChatList(this.contentEl, {
      active: () => this.activeChats(),
      history: () => this.manager?.getSessionHistory(),
      known: () => this.knownChats(),
      elsewhere: () => this.elsewhereChats(),
      projectName: (path) => this.host.projectName(path) ?? '',
      goalName: (path) => this.host.goalName(path) ?? '',
      screenName: () => this.currentScreen.scope()?.title,
      selected: () => this.selected(),
      openActive: (runId) => this.openRun(runId),
      openPast: (item) => void this.openPast(item),
      openElsewhere: (id) => this.openElsewhere(id),
      close: (chat) => void this.closeChat(chat),
      create: () => this.createHere(),
      createIn: (project) => this.openNew({ project }),
      createForGoal: (goal, button) => this.chooseForGoal(goal, button),
      chooseProject: (button) => this.chooseProject(button),
      folded: new FoldedProjects(this.host.app),
    })
    this.chatEl = this.contentEl.createDiv({ cls: 'ai-chat__chat' })
    let wasShown = true
    const resizing = new ResizeObserver(() => {
      const { clientWidth } = this.contentEl
      this.contentEl.toggleClass('is-wide', clientWidth >= WIDE)
      if (clientWidth > 0 && !wasShown) this.refreshShownList()
      wasShown = clientWidth > 0
    })
    resizing.observe(this.contentEl)
    this.register(() => resizing.disconnect())
    // The AIs may have been talked with outside of Obsidian.
    this.registerDomEvent(this.contentEl.win, 'focus', () => this.refreshShownList())
    this.register(this.currentScreen.watch(() => this.scheduleList(false)))
    const unwatchShared = this.host.sharedChats?.()?.onChange(() => {
      this.scheduleList(false)
      const { elsewhere } = this
      if (elsewhere && this.sharedChat(elsewhere.id) !== elsewhere) this.openElsewhere(elsewhere.id)
    })
    if (unwatchShared) this.register(unwatchShared)
    this.register(getAiQuotas(this.host.app).onChange(() => this.scheduleDraw()))
    this.watchManager()
    this.showList()
    await this.list.refresh()
  }

  async onClose(): Promise<void> {
    window.clearTimeout(this.drawTimer)
    window.clearTimeout(this.listTimer)
    openViews.delete(this)
    this.unwatchManager?.()
    this.leaveChat()
    this.closeViewed()
    this.list?.destroy()
    this.list = null
    this.tabs?.destroy()
    this.tabs = null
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
    const threads = this.manager?.getChatThreads()?.list() ?? []
    if (!threads.some((known) => known.id === id)) {
      this.openElsewhere(id)
      return
    }
    const live = this.manager?.liveRunOf(id)
    if (live) {
      this.openRun(live.id)
      return
    }
    const past = await this.pastOf(id)
    if (past) await this.openPast(past)
    else notifyGone()
  }

  /** What the agent kept of a chat, by the chat's id. */
  private async pastOf(id: string): Promise<AgentSessionListItem | undefined> {
    const found = this.manager?.getSessionHistory()
    // The agent's own id changes when it starts over after a sign-in: then there are two of the same chat.
    const threads = this.manager?.getChatThreads()?.list().filter((known) => known.id === id) ?? []
    if (!found || threads.length === 0) return undefined
    const only = new Set(threads.map(({ host, sessionId }) => threadKey(host, sessionId)))
    await found.history.refresh()
    for (const archived of [false, true]) {
      const { items } = await found.history.page({ folder: found.folder, only, archived, limit: 1 })
      if (items[0]) return items[0]
    }
    return undefined
  }

  private openElsewhere(id: string): void {
    const chat = this.sharedChat(id)
    this.leaveChat()
    if (!chat) {
      this.showList()
      return
    }
    this.elsewhere = chat
    drawSharedChat(this.chatEl, chat, {
      app: this.host.app,
      back: () => this.showList(),
      openFile: (path) => this.host.openNote(path),
      startedText: dayAndTime(chat.startedAt),
    })
    this.contentEl.addClass('is-chat')
    this.list?.render()
  }

  private sharedChat(id: string): SharedChat | undefined {
    return this.host.sharedChats?.()?.list().find((chat) => chat.id === id)
  }

  /** The list; beside a wide chat it is there anyway. Without a list, the tab that was open last. */
  showList(tab?: ChatListTab): void {
    if (this.onlyBot !== undefined) {
      this.showTabs(this.onlyBot.room)
      return
    }
    if (this.elsewhere) this.leaveChat()
    this.contentEl.removeClass('is-chat')
    if (tab) this.list?.showTab(tab)
    this.list?.render()
    this.refreshShownList()
  }

  private refreshShownList(): void {
    if (this.list?.el.isShown()) void this.list.refresh()
  }

  // --- the tabs of a Bot ---

  private showTabs(room: string): void {
    const last = this.openTabs?.isUntouched ? this.lastChatWith(room, (status) => LIVE.has(status) || status === 'interrupted') : undefined
    if (last) this.openRun(last.id)
    else this.openTab(this.openTabs?.active ?? NEW_CHAT)
  }

  /** An agent is started for a new one only once the user asks for it. */
  private showStart(): void {
    if (this.chatEl.querySelector('.ai-chat__start')) return
    const start = this.chatEl.createDiv({ cls: 'ai-chat__start' })
    textButton(start, t('aiChat.messageBot', 'Talk to the bot'), () => this.createTab(), 'ai-chat__start-button')
  }

  private chatTabs(): ChatTab[] {
    const threads = this.manager?.getChatThreads()?.list() ?? []
    return (this.openTabs?.ids ?? []).map((id): ChatTab => {
      const fresh = t('aiChat.newChat', 'New chat')
      const record = this.runOf(id)
      const conversation = record && this.manager?.getConversation(record.id)
      if (!record || !conversation) return { id, title: threads.find((thread) => thread.id === id)?.name || fresh, state: 'none' }
      const isNew = !hasMessages(conversation)
      return { id, title: isNew ? fresh : titleOf(record.taskName, conversation), state: isNew ? 'none' : stateOf(record, conversation) }
    })
  }

  /** The id of a chat stays when it is gone on with in another run. */
  private chatIdOf(record: AiRunRecord | undefined, { host, sessionId }: ChatConversation): string {
    return this.manager?.getChatThreads()?.find(host, sessionId)?.id ?? record?.id ?? NEW_CHAT
  }

  /** The run on this device that a chat goes on in, or was cut off in. */
  private runOf(id: string): AiRunRecord | undefined {
    if (id === NEW_CHAT) return undefined
    const runs = (this.manager?.getRuns() ?? []).filter((record) => {
      if (record.mode !== 'chat' || !(LIVE.has(record.status) || record.status === 'interrupted')) return false
      const conversation = this.manager?.getConversation(record.id)
      return conversation !== undefined && this.chatIdOf(record, conversation) === id
    })
    return runs.find(({ status }) => LIVE.has(status)) ?? runs[0]
  }

  private openTab(id: string): void {
    const run = this.runOf(id)
    if (run) this.openRun(run.id)
    else {
      this.leaveChat()
      this.closeViewed()
      this.openTabs?.show(id)
      if (id === NEW_CHAT) this.showStart()
      else void this.openPastTab(id)
    }
    this.tabs?.render()
  }

  private async openPastTab(id: string): Promise<void> {
    const isWanted = (): boolean => this.openTabs?.active === id && !this.shown
    const past = await this.pastOf(id)
    if (!isWanted()) return
    if (past) await this.openPast(past, isWanted)
    else if (this.manager?.getChatThreads()?.list().some((thread) => thread.id === id)) notifyGone()
    // Its file is gone, or nothing was ever sent in it. Without AI there is nothing to say about it.
    if (!isWanted() || !this.manager) return
    this.openTabs?.close(id)
    this.openTab(this.openTabs?.active ?? NEW_CHAT)
  }

  private createTab(): void {
    const room = this.onlyBot?.room
    if (room === undefined) return
    const unsent = this.unsentRuns().find(({ origin }) => origin?.bot === room)
    if (unsent) {
      this.openRun(unsent.id)
      this.screen?.composer.focus()
    } else this.openNew({ bot: room })
  }

  private async closeTab(tab: ChatTab): Promise<void> {
    const record = this.runOf(tab.id)
    const isAtWork = tab.state === 'working' || tab.state === 'waiting'
    if (record && isAtWork && !(await this.confirmStop(record, tab.title))) return
    const wasShown = this.openTabs?.active === tab.id
    if (wasShown) this.leaveChat()
    this.openTabs?.close(tab.id)
    this.drafts.delete(tab.id)
    if (wasShown) this.openTab(this.openTabs?.active ?? NEW_CHAT)
    if (record) await this.endRun(record)
    this.tabs?.render()
  }

  private async choosePast(): Promise<void> {
    const { manager, onlyBot } = this
    const found = manager?.getSessionHistory()
    if (!found || !onlyBot) return
    const threads = new Map((manager?.getChatThreads()?.list() ?? []).flatMap((thread) => (thread.bot === onlyBot.room ? [[threadKey(thread.host, thread.sessionId), thread]] : [])))
    await found.history.refresh()
    const { items } = await found.history.page({ folder: found.folder, only: new Set(threads.keys()), limit: Infinity })
    const choices = items.map((item) => ({ item, title: threads.get(threadKey(item.host, item.id))?.name || item.title, when: dayAndTime(item.updatedAt) }))
    new PastChatsModal(this.host.app, choices, (item) => {
      const id = threads.get(threadKey(item.host, item.id))?.id
      if (id !== undefined) this.openTab(id)
    }).open()
  }

  /** What is being written stays with its tab: called while that is the active one. */
  private keepDraft(): void {
    const id = this.openTabs?.active
    const draft = this.screen?.composer.draft
    if (id === undefined || !draft) return
    if (draft.text !== '' || draft.attachments.length > 0) this.drafts.set(id, draft)
    else this.drafts.delete(id)
  }

  private bringDraftBack(): void {
    const id = this.openTabs?.active
    const draft = id === undefined ? undefined : this.drafts.get(id)
    if (id === undefined || !draft || !this.screen) return
    this.drafts.delete(id)
    this.screen.composer.restore(draft)
  }

  private lastChatWith(room: string, isShown: (status: AiRunRecord['status']) => boolean): AiRunRecord | undefined {
    return (this.manager?.getRuns() ?? [])
      .filter((record) => {
        const conversation = record.mode === 'chat' && isShown(record.status) ? this.manager?.getConversation(record.id) : undefined
        // Of a run from before a restart only the store of the chats knows the Bot.
        return conversation !== undefined && this.originOf(record, conversation).bot === room
      })
      .sort((left, right) => right.startedAt - left.startedAt)[0]
  }

  /** The chat with a Bot that is open, or a new one. */
  openBot(room: string): void {
    const live = this.lastChatWith(room, (status) => LIVE.has(status))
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
  private createHere(): void {
    const project = this.currentScreen.scope()?.project
    // It is on no screen: the way back leads to where it is listed.
    if (project === undefined) this.list?.showTab('all')
    this.openNew({ project })
  }

  private chooseProject(button: HTMLElement): void {
    const menu = new Menu()
    for (const { path, name } of this.host.projects()) {
      menu.addItem((item) => item.setTitle(name).setIcon('folder').onClick(() => this.openNew({ project: path })))
    }
    menu.addSeparator()
    menu.addItem((item) =>
      item
        .setTitle(t('aiChat.createProject', 'Create a new project'))
        .setIcon('plus')
        .onClick(() => this.host.createProject((path) => this.openNew({ project: path }))),
    )
    openMenuAt(menu, button)
  }

  private chooseForGoal(goal: string, button: HTMLElement): void {
    const menu = new Menu()
    menu.addItem((item) =>
      item.setTitle(t('goals.aiPicker.brainstorm', 'Brainstorm')).setIcon('message-circle').onClick(() => this.host.startGoalChat(goal, 'brainstorm')),
    )
    menu.addItem((item) =>
      item.setTitle(t('goals.aiPicker.advance', 'Advance')).setIcon('play').onClick(() => this.host.startGoalChat(goal, 'advance')),
    )
    openMenuAt(menu, button)
  }

  /** A new chat of no task. One that nothing was sent to yet is opened again. */
  openNew({ host, draft, project, bot, send }: NewChat): void {
    const { manager } = this
    if (!manager) return
    const settings = this.host.settings()
    const wanted = host ?? resolveDefaultAiHost(settings)
    const unsent = this.unsentRuns()
    const same = unsent.find((record) => (host === undefined || record.host === host) && record.origin?.project === project && record.origin?.bot === bot)
    // The chat on screen is left for another: what was being written goes along.
    const shownId = this.shown?.kind === 'run' ? this.shownRecord()?.id : undefined
    const leaves = same?.id !== shownId && unsent.some(({ id }) => id === shownId)
    const written = draft ?? (leaves ? this.screen?.composer.draft : undefined)
    const open = (runId: string): void => {
      this.openRun(runId)
      if (written) this.screen?.composer.restore(written)
      this.screen?.composer.focus()
    }
    const said = send === undefined ? undefined : { text: send, attachments: [] }
    if (same) {
      // They may have been written or changed since it was opened.
      void manager.readInstructions(same).then(() => {
        open(same.id)
        if (said) void this.send(said)
      })
      return
    }
    const folder = manager.getSessionHistory()?.folder
    if (folder === undefined) return
    manager.startAgentSession({ host: wanted, cwd: folder, name: '', prompt: send ?? '', project, bot }).then(
      (record) => {
        open(record.id)
        // The other empty chat is of no use any more.
        for (const { id } of unsent) {
          if (isShownElsewhere(id, this)) continue
          manager.stopRun(id)
          this.openTabs?.close(id)
          this.drafts.delete(id)
        }
        this.tabs?.render()
      },
      (error: unknown) => notifyFailure(error),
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
            state: stateOf(record, conversation),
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
    const { project, goal, task } = origin
    return {
      ...(project !== undefined && exists(project) ? { project } : {}),
      ...(goal !== undefined && exists(goal) ? { goal } : {}),
      ...(task === undefined ? {} : { isTask: true }),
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

  private async openPast(item: AgentSessionListItem, isWanted = (): boolean => true): Promise<void> {
    const { manager } = this
    const found = manager?.getSessionHistory()
    if (!manager || !found) return
    if (!(await found.history.canResume(item))) {
      notifyGone()
      await this.list?.refresh()
      return
    }
    if (!isWanted()) return
    const title = manager.getChatThreads()?.find(item.host, item.id)?.name || item.title
    const chat: PastChat = { host: item.host, sessionId: item.id, cwd: item.cwd, title, item }
    const conversation = manager.viewConversation(chat)
    this.hasViewed = true
    this.show({ kind: 'past', chat }, conversation)
  }

  private async closeChat({ runId, title }: ActiveChat): Promise<void> {
    const { manager } = this
    const record = manager?.getRun(runId)
    if (!manager || !record) return
    if (LIVE.has(record.status) && !(await this.confirmStop(record, title))) return
    if (this.shown?.kind === 'run' && this.shown.runId === runId) this.leaveChat()
    await this.endRun(record)
    this.showList()
  }

  private confirmStop({ taskPath }: AiRunRecord, name: string): Promise<boolean> {
    return showConfirmModal(this.host.app, {
      title: t('aiChat.closeConfirm', 'Stop the AI and close?'),
      message:
        taskPath === ''
          ? t('aiChat.closeStops', 'The AI of “{name}” is still running. Closing stops it.', { name })
          : t('aiChat.closeStopsTimer', 'The AI of “{name}” is still running. Closing stops it, and the timer.', { name }),
      confirmText: t('aiChat.close', 'Stop and close'),
      cancelText: t('aiChat.cancel', 'Cancel'),
    })
  }

  private async endRun({ id }: AiRunRecord): Promise<void> {
    const record = this.manager?.getRun(id)
    if (!record) return
    if (LIVE.has(record.status)) await this.host.stop(record)
    else this.manager?.releaseRun(id)
  }

  // --- the chat ---

  private show(shown: Shown, conversation: ChatConversation): void {
    const isOther = this.conversation !== conversation
    if (isOther) {
      this.leaveChat()
      this.conversation = conversation
      this.unwatchConversation = conversation.onChange(() => this.scheduleDraw())
      this.shown = shown
      this.buildChat(conversation)
    }
    this.shown = shown
    // The history on screen is of a chat that ended: its agent is not needed.
    if (shown.kind === 'run') this.closeViewed()
    this.contentEl.addClass('is-chat')
    this.openTabs?.show(this.chatIdOf(this.shownRecord(), conversation))
    if (isOther) this.bringDraftBack()
    this.draw()
    this.screen?.messages.showEnd()
    this.list?.render()
    this.tabs?.render()
  }

  /** Another view may have one open. */
  private closeViewed(): void {
    if (this.hasViewed) this.manager?.closeViewedConversation()
    this.hasViewed = false
  }

  /** Whether it is the chat on screen here. */
  isShowing(runId: string): boolean {
    return this.shown?.kind === 'run' && this.shown.runId === runId
  }

  private leaveChat(): void {
    this.keepDraft()
    this.unwatchConversation?.()
    this.unwatchConversation = null
    if (this.screen) {
      this.screen.composer.destroy()
      this.removeChild(this.screen.messages)
    }
    this.screen = null
    this.conversation = null
    this.shown = null
    this.elsewhere = null
    this.chatEl.empty()
    this.contentEl.removeClass('is-chat')
    this.containerEl.removeClass('has-quota')
  }

  private buildChat(conversation: ChatConversation): void {
    const bar = this.chatEl.createDiv({ cls: 'ai-chat__bar' })
    // The tabs say the same.
    bar.toggle(this.onlyBot === undefined)
    iconButton(bar, 'arrow-left', t('aiChat.back', 'Back to the list'), () => this.showList()).addClass('ai-chat__back')
    const stateEl = bar.createSpan({ cls: 'ai-chat__state' })
    const nameEl = bar.createDiv({ cls: 'ai-chat__name' })
    iconButton(bar, 'square-pen', t('aiChat.newChat', 'New chat'), () => {
      const bot = this.shownBot()?.room
      if (bot === undefined) this.createHere()
      else this.openNew({ bot })
    }).addClass('ai-chat__new')
    const drawBlock = this.shownOrigin().bot === undefined ? undefined : this.blockDrawer(conversation)
    const messages = this.addChild(new ChatMessages(this.chatEl, this.host.app, conversation, drawBlock))
    const bottom = this.chatEl.createDiv({ cls: 'ai-chat__bottom' })
    const queueEl = bottom.createDiv({ cls: 'ai-chat__queue' })
    const quota = new ChatQuota(bottom, getAiQuotas(this.host.app))
    const composer = new ChatComposer(bottom, this.composerOptions(conversation))
    this.screen = { messages, composer, nameEl, stateEl, queueEl, quota, drawnStart: null, drawnEnd: '' }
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

  /** The project of a chat that nothing was sent in yet, while it has no instructions to hand over. */
  private projectToInstruct(conversation: ChatConversation): string | undefined {
    const { project, passed } = this.shownRecord()?.origin ?? {}
    return hasMessages(conversation) || passed?.some(({ kind }) => kind === 'instructions') ? undefined : project
  }

  /** The notes that will be handed over may have been written or changed. */
  private readonly rereadPassed = debounce(() => {
    const record = this.shownRecord()
    if (record?.origin?.project === undefined || !this.conversation || hasMessages(this.conversation)) return
    void this.manager?.readInstructions(record).then(() => this.scheduleDraw())
  }, 300)

  /** Over the messages: when a past chat was started, and what the AI was given of the project. */
  private drawStart(el: HTMLElement, conversation: ChatConversation): void {
    const record = this.shownRecord()
    const { passed = [] } = this.originOf(record, conversation)
    const project = this.projectToInstruct(conversation)
    el.empty()
    const startedAt = record ? undefined : this.manager?.getChatThreads()?.find(conversation.host, conversation.sessionId)?.startedAt
    if (startedAt !== undefined) el.createDiv({ cls: 'ai-chat__started', text: dayAndTime(startedAt) })
    const bot = record ? this.shownBot() : undefined
    const lastRun = bot && this.host.bots?.()?.lastRun(bot.room)
    if (lastRun) el.createDiv({ cls: 'ai-chat__started', text: lastRun })
    if (passed.length > 0) {
      const row = el.createDiv({ cls: 'ai-chat__passed' })
      row.createSpan({ text: t('aiChat.passed', 'Given to the AI') })
      for (const { kind, path } of passed) {
        const name = path.slice(path.lastIndexOf('/') + 1)
        const note = row.createEl('button', { cls: 'clickable-icon', attr: { type: 'button', 'aria-label': path } })
        createIconSpan(note, kind === 'goal' ? 'target' : 'file-text')
        note.createSpan({ text: kind === 'goal' ? name.replace(/\.md$/u, '') : name })
        note.addEventListener('click', () => this.host.openNote(path))
      }
    }
    if (project !== undefined) {
      const row = el.createDiv({ cls: 'ai-chat__passed' })
      row.createSpan({ text: t('aiChat.noInstructions', 'No instructions yet') })
      textButton(row, t('aiChat.writeInstructions', 'Write'), () => this.host.editProject(project))
    }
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
      recordsFolder: () => this.host.recordsFolder(),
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
    const name = this.shown?.kind === 'past' ? (this.shownBot()?.name ?? this.shown.chat.title) : this.nameOf(conversation, screen.nameEl.getText())
    if (screen.nameEl.getText() !== name) screen.nameEl.setText(name)
    const busy = conversation.phase.kind === 'working' || conversation.phase.kind === 'opening' || this.resuming
    const live = this.shown?.kind === 'run' && conversation.phase.kind !== 'ended'
    screen.stateEl.className = `ai-chat__state is-${conversation.needsUser ? 'waiting' : busy ? 'working' : live ? 'idle' : 'none'}`
    const start = JSON.stringify([this.originOf(this.shownRecord(), conversation).passed, this.projectToInstruct(conversation)])
    if (screen.drawnStart !== start) {
      screen.drawnStart = start
      this.drawStart(screen.messages.startEl, conversation)
    }
    screen.messages.render()
    this.drawQueue(conversation, screen.queueEl)
    this.drawEnd(conversation)
    this.containerEl.toggleClass('has-quota', screen.quota.draw(conversation))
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
    const state = JSON.stringify([phase, cutOff, this.resuming])
    if (state === screen.drawnEnd) return
    screen.drawnEnd = state
    const { endEl } = screen.messages
    endEl.empty()
    const cards: ChatCardHost = {
      openSetup: () => this.openSetup(conversation),
      openList:
        this.onlyBot !== undefined
          ? undefined
          : () => {
              this.leaveChat()
              this.showList()
            },
    }
    const ask = t('aiChat.interrupted.ask', 'Continue')
    if (this.resuming || phase.kind === 'working' || (phase.kind === 'opening' && (this.shown?.kind === 'past' || hasMessages(conversation)))) {
      workingRow(endEl, conversation)
    } else if (phase.kind === 'setup') setupCard(endEl, conversation, phase, cards)
    else if (phase.kind === 'signIn') signInCard(endEl, conversation, phase, cards)
    else if (phase.kind === 'interrupted') interruptedCard(endEl, phase.message, () => conversation.goOn(ask), cards)
    else if (cutOff) interruptedCard(endEl, '', () => void this.send({ text: ask, attachments: [] }), cards)
  }

  private drawQueue(conversation: ChatConversation, el: HTMLElement): void {
    // Left alone while it stays the same, so that its buttons can be pressed.
    const waits = conversation.queue.length > 0 && conversation.phase.kind === 'idle'
    const state = JSON.stringify([conversation.queue.map((draft) => [draft.id, conversation.canSendNow(draft)]), waits])
    if (state === el.dataset['drawn']) return
    el.dataset['drawn'] = state
    el.empty()
    for (const draft of conversation.queue) {
      const row = el.createDiv({ cls: 'ai-chat__queued' })
      row.createSpan({ cls: 'ai-chat__queued-label', text: t('aiChat.sendLater', 'Send later') })
      row.createSpan({ cls: 'ai-chat__queued-text', text: draft.text || draft.attachments.map(({ name }) => name).join(', ') })
      if (conversation.canSendNow(draft)) {
        textButton(row, t('aiChat.sendNow', 'Send now'), () => void conversation.sendNow(draft.id), 'ai-chat__queued-send')
      }
      iconButton(row, 'pencil', t('aiChat.edit', 'Edit'), () => {
        const taken = conversation.unqueue(draft.id)
        if (taken) this.screen?.composer.restore(taken)
      })
      iconButton(row, 'x', t('aiChat.remove', 'Remove'), () => conversation.unqueue(draft.id))
    }
    // After a stop they wait until the user says so.
    if (waits) {
      textButton(el.createDiv({ cls: 'ai-chat__queue-send' }), t('aiChat.sendNow', 'Send now'), () => conversation.sendQueued())
    }
  }

  private async send(draft: ChatDraft): Promise<void> {
    const { conversation, shown, manager } = this
    if (!conversation || !shown || !manager) return
    this.screen?.messages.showEnd()
    if (shown.kind === 'run' && conversation.phase.kind !== 'ended') {
      conversation.send(draft)
      return
    }
    const { sessionId } = conversation
    if (this.resuming || sessionId === undefined) {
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
    this.resuming = true
    this.draw()
    try {
      // The task it was of runs again, with its timer; otherwise it goes on by itself.
      const ofTask = this.shownOrigin().bot === undefined ? await this.host.resumeTask(chat) : undefined
      const next = ofTask === undefined ? await this.resumeAlone(chat) : ofTask
      const started = next === null ? undefined : manager.getConversation(next)
      if (next === null || !started) {
        this.screen?.composer.restore(draft)
        return
      }
      started.send(draft)
      if (record?.status === 'interrupted') manager.releaseRun(record.id)
      if (this.conversation === conversation) {
        // A tab keeps it by itself.
        const typed = this.openTabs ? undefined : this.screen?.composer.draft
        this.openRun(next)
        if (typed) this.screen?.composer.restore(typed)
      }
    } catch (error) {
      notifyFailure(error)
      this.screen?.composer.restore(draft)
    } finally {
      this.resuming = false
      this.draw()
    }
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
    this.manager = this.host.manager()
    this.unwatchManager =
      this.manager?.onChange((_record, change) => {
        // The chats from before a restart are read after the screen is there.
        this.followRuns()
        this.scheduleList(change === 'persisted')
        this.scheduleDraw()
      }) ?? null
  }

  private followRuns(): void {
    if (!this.onlyBot || !this.openTabs || this.resuming || this.shown?.kind === 'run') return
    if (this.openTabs.isUntouched) this.showTabs(this.onlyBot.room)
    else if (this.runOf(this.openTabs.active)) this.openTab(this.openTabs.active)
  }

  /** `reread` when a chat ended, whose row comes from the agent's own files then. */
  private scheduleList(reread: boolean): void {
    this.rereads ||= reread
    window.clearTimeout(this.listTimer)
    this.listTimer = window.setTimeout(() => {
      const { rereads } = this
      this.rereads = false
      if (rereads) void this.list?.refresh()
      else this.list?.render()
      this.tabs?.render()
    }, 300)
  }
}

function isShownElsewhere(runId: string, here: ChatView): boolean {
  return [...openViews].some((view) => view !== here && view.isShowing(runId))
}

function stateOf(record: AiRunRecord, conversation: ChatConversation): ActiveChat['state'] {
  const { phase } = conversation
  if (wasCutOff(record) || phase.kind === 'interrupted') return 'interrupted'
  if (conversation.needsUser) return 'waiting'
  return phase.kind === 'working' || phase.kind === 'opening' ? 'working' : 'idle'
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

function notifyFailure(error: unknown): void {
  console.error('[ChatView] Could not start the chat', error)
  const message = error instanceof Error ? error.message : String(error)
  new Notice(t('aiChat.startFailed', 'Could not start the chat: {error}', { error: message }))
}
