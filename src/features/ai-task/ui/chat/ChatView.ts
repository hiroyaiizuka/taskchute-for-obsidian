import { ItemView, Menu, Notice, debounce, type App, type WorkspaceLeaf } from 'obsidian'
import { getCurrentLocale, t } from '@/i18n'
import { VIEW_TYPE_AI_CHAT, type TaskChuteSettings } from '@/types'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import type { ChatConversation, ChatDraft } from '@/features/ai-task/chat/ChatConversation'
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
import { AcpSetupModal } from '../setup/AcpSetupModal'
import { FoldedProjects } from './foldedProjects'
import { interruptedCard, setupCard, signInCard, type ChatCardHost } from './ChatCards'
import { ChatComposer } from './ChatComposer'
import { ChatList, type ActiveChat, type ChatListTab, type ChatPlace, type ElsewhereChat, type KnownChats } from './ChatList'
import { ChatMessages, workingRow } from './ChatMessages'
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

type Shown = { kind: 'run'; runId: string; record?: AiRunRecord } | { kind: 'past'; chat: PastChat }

/** From this width on, the list and the chat are side by side. */
const WIDE = 640
/** Agents send many small pieces: the screen follows them at this pace. */
const DRAW_EVERY_MS = 60
const LIVE = new Set<AiRunRecord['status']>(['starting', 'running', 'stopping'])

/** Those that are open, to leave alone the empty chat another one shows. */
const openViews = new Set<ChatView>()

/**
 * The chats with the AIs, in the right sidebar: the list, and one chat. As a
 * part of the Bots' screen it is the chat with one Bot, without the list.
 */
export class ChatView extends ItemView {
  private list: ChatList | null = null
  private chatEl!: HTMLElement
  private shown: Shown | null = null
  private conversation: ChatConversation | null = null
  /** The chat of another device on screen, instead of `shown`. */
  private elsewhere: SharedChat | null = null
  /** What is on screen of `conversation`. */
  private screen: { messages: ChatMessages; composer: ChatComposer; nameEl: HTMLElement; stateEl: HTMLElement; queueEl: HTMLElement; drawnStart: string | null; drawnEnd: string } | null = null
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

  constructor(
    leaf: WorkspaceLeaf,
    private readonly host: ChatViewHost,
    /** The folder of the only Bot it is for. */
    private readonly onlyBot?: string,
  ) {
    super(leaf)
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
      selected: () => this.selected(),
      openActive: (runId) => this.openRun(runId),
      openPast: (item) => void this.openPast(item),
      openElsewhere: (id) => this.openElsewhere(id),
      close: (chat) => void this.closeChat(chat),
      create: () => this.createHere(),
      createIn: (project) => this.openNew({ project }),
      chooseProject: (button) => this.chooseProject(button),
      folded: new FoldedProjects(this.host.app),
    })
    this.chatEl = this.contentEl.createDiv({ cls: 'ai-chat__chat' })
    const resizing = new ResizeObserver(() => this.contentEl.toggleClass('is-wide', this.contentEl.clientWidth >= WIDE))
    resizing.observe(this.contentEl)
    this.register(() => resizing.disconnect())
    this.register(this.currentScreen.watch(() => this.scheduleList(false)))
    const unwatchShared = this.host.sharedChats?.()?.onChange(() => {
      this.scheduleList(false)
      const { elsewhere } = this
      if (elsewhere && this.sharedChat(elsewhere.id) !== elsewhere) this.openElsewhere(elsewhere.id)
    })
    if (unwatchShared) this.register(unwatchShared)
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
    const found = this.manager?.getSessionHistory()
    const only = new Set(threads.map(({ host, sessionId }) => threadKey(host, sessionId)))
    await found?.history.refresh()
    for (const archived of [false, true]) {
      const page = await found?.history.page({ folder: found.folder, only, archived, limit: 1 })
      if (page?.items[0]) {
        await this.openPast(page.items[0])
        return
      }
    }
    notifyGone()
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

  /** The list; beside a wide chat it is there anyway. Without a list, the way into the chat with the Bot. */
  showList(tab?: ChatListTab): void {
    if (this.onlyBot !== undefined) {
      this.showOnlyBot(this.onlyBot)
      return
    }
    if (this.elsewhere) this.leaveChat()
    this.contentEl.removeClass('is-chat')
    if (tab) this.list?.showTab(tab)
    this.list?.render()
  }

  /** The last chat with the Bot; an agent is started for a new one only once the user asks for it. */
  private showOnlyBot(room: string): void {
    this.leaveChat()
    if (this.showLastOf(room)) return
    const start = this.chatEl.createDiv({ cls: 'ai-chat__start' })
    textButton(start, t('aiChat.messageBot', 'Talk to the bot'), () => this.openBot(room), 'ai-chat__start-button')
  }

  private showLastOf(room: string): boolean {
    const last = this.lastChatWith(room, (status) => LIVE.has(status) || status === 'interrupted')
    if (last) this.openRun(last.id)
    return last !== undefined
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
        for (const left of unsent) if (!isShownElsewhere(left.id, this)) manager.stopRun(left.id)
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

  private async openPast(item: AgentSessionListItem): Promise<void> {
    const { manager } = this
    const found = manager?.getSessionHistory()
    if (!manager || !found) return
    if (!(await found.history.canResume(item))) {
      notifyGone()
      await this.list?.refresh()
      return
    }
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
    if (this.shown?.kind === 'run' && this.shown.runId === runId) this.leaveChat()
    if (LIVE.has(record.status)) await this.host.stop(record)
    else manager.releaseRun(runId)
    this.showList()
  }

  // --- the chat ---

  private show(shown: Shown, conversation: ChatConversation): void {
    if (this.conversation !== conversation) {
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
    this.draw()
    this.screen?.messages.showEnd()
    this.list?.render()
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
  }

  private buildChat(conversation: ChatConversation): void {
    const bar = this.chatEl.createDiv({ cls: 'ai-chat__bar' })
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
    const composer = new ChatComposer(bottom, this.composerOptions(conversation))
    this.screen = { messages, composer, nameEl, stateEl, queueEl, drawnStart: null, drawnEnd: '' }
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
        const typed = this.screen?.composer.draft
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
        if (this.onlyBot !== undefined && !this.shown) this.showLastOf(this.onlyBot)
        this.scheduleList(change === 'persisted')
        this.scheduleDraw()
      }) ?? null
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
    }, 300)
  }
}

function isShownElsewhere(runId: string, here: ChatView): boolean {
  return [...openViews].some((view) => view !== here && view.isShowing(runId))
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
