import { ItemView, Notice, type App, type WorkspaceLeaf } from 'obsidian'
import { t } from '@/i18n'
import { VIEW_TYPE_AI_CHAT, type TaskChuteSettings } from '@/types'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import type { ChatConversation, ChatDraft } from '@/features/ai-task/chat/ChatConversation'
import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import type { AgentSessionListItem } from '@/features/ai-task/sessions/AgentSessionHistory'
import type { AiRunRecord, AiTaskHost } from '@/features/ai-task/types'
import { getEnabledAiHosts, resolveDefaultAiHost } from '@/features/ai-task/config/enabledAgents'
import { AcpSetupModal } from '../setup/AcpSetupModal'
import { interruptedCard, setupCard, signInCard, type ChatCardHost } from './ChatCards'
import { ChatComposer } from './ChatComposer'
import { ChatList, type ActiveChat } from './ChatList'
import { ChatMessages, workingRow } from './ChatMessages'
import { iconButton, textButton } from './chatDom'

/** A past conversation, as much of it as is needed to go on with it. */
export interface PastChat {
  host: AiTaskHost
  sessionId: string
  cwd: string
  title: string
  /** The task it was a run of, when that is known. */
  taskPath?: string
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
}

type Shown = { kind: 'run'; runId: string; record?: AiRunRecord } | { kind: 'past'; chat: PastChat }

/** From this width on, the list and the chat are side by side. */
const WIDE = 640
/** Agents send many small pieces: the screen follows them at this pace. */
const DRAW_EVERY_MS = 60
const LIVE = new Set<AiRunRecord['status']>(['starting', 'running', 'stopping'])

/** The chats with the AIs, in the right sidebar: the list, and one chat. */
export class ChatView extends ItemView {
  private list: ChatList | null = null
  private chatEl!: HTMLElement
  private shown: Shown | null = null
  private conversation: ChatConversation | null = null
  /** What is on screen of `conversation`. */
  private screen: { messages: ChatMessages; composer: ChatComposer; nameEl: HTMLElement; stateEl: HTMLElement; queueEl: HTMLElement; drawnEnd: string } | null = null
  private manager: AiTaskManager | undefined
  private unwatchManager: (() => void) | null = null
  private unwatchConversation: (() => void) | null = null
  private drawTimer: number | undefined
  private listTimer: number | undefined
  /** The next draw of the list reads the agents' files again. */
  private rereads = false
  /** While a past chat is being started again. */
  private resuming = false

  constructor(
    leaf: WorkspaceLeaf,
    private readonly host: ChatViewHost,
  ) {
    super(leaf)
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
    this.list = new ChatList(this.contentEl, {
      active: () => this.activeChats(),
      history: () => this.manager?.getSessionHistory(),
      selected: () => this.selected(),
      openActive: (runId) => this.openRun(runId),
      openPast: (item) => void this.openPast(item),
      close: (chat) => void this.closeChat(chat),
      create: () => this.openNew(),
    })
    this.chatEl = this.contentEl.createDiv({ cls: 'ai-chat__chat' })
    const resizing = new ResizeObserver(() => this.contentEl.toggleClass('is-wide', this.contentEl.clientWidth >= WIDE))
    resizing.observe(this.contentEl)
    this.register(() => resizing.disconnect())
    this.watchManager()
    this.showList()
    await this.list.refresh()
  }

  async onClose(): Promise<void> {
    window.clearTimeout(this.drawTimer)
    window.clearTimeout(this.listTimer)
    this.unwatchManager?.()
    this.leaveChat()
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

  /** The list; beside a wide chat it is there anyway. */
  showList(): void {
    this.contentEl.removeClass('is-chat')
    this.list?.render()
  }

  /** A new chat of no task. One that nothing was sent to yet is opened again. */
  openNew(host?: AiTaskHost, draft?: ChatDraft): void {
    const { manager } = this
    if (!manager) return
    const settings = this.host.settings()
    const wanted = host ?? resolveDefaultAiHost(settings)
    const unsent = this.unsentRuns()
    const same = unsent.find((record) => host === undefined || record.host === host)
    const open = (runId: string): void => {
      this.openRun(runId)
      if (draft) this.screen?.composer.restore(draft)
      this.screen?.composer.focus()
    }
    if (same) {
      open(same.id)
      return
    }
    const folder = manager.getSessionHistory()?.folder
    if (folder === undefined) return
    manager.startAgentSession({ host: wanted, cwd: folder, name: '', prompt: '' }).then(
      (record) => {
        open(record.id)
        // The other AI's empty chat is of no use any more.
        for (const left of unsent) manager.stopRun(left.id)
      },
      (error: unknown) => notifyFailure(error),
    )
  }

  // --- the list ---

  private activeChats(): ActiveChat[] {
    const { manager } = this
    if (!manager) return []
    return manager
      .getRuns()
      .filter((record) => record.mode === 'chat' && (LIVE.has(record.status) || record.status === 'interrupted'))
      .flatMap((record): ActiveChat[] => {
        const conversation = manager.getConversation(record.id)
        if (!conversation || record.host === 'shell' || !hasMessages(conversation)) return []
        const { phase } = conversation
        return [
          {
            runId: record.id,
            host: record.host,
            title: titleOf(record.taskName, conversation),
            snippet: lastText(conversation),
            startedAt: record.startedAt,
            sessionId: conversation.sessionId,
            state:
              record.status === 'interrupted' || phase.kind === 'interrupted'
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

  private selected(): { runId?: string; sessionId?: string } {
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
      new Notice(t('aiChat.gone', 'This chat can no longer be found (its file or folder is gone).'))
      await this.list?.refresh()
      return
    }
    const chat: PastChat = { host: item.host, sessionId: item.id, cwd: item.cwd, title: item.title, item }
    const conversation = manager.viewConversation(chat)
    this.show({ kind: 'past', chat }, conversation)
  }

  private async closeChat({ runId, title, state }: ActiveChat): Promise<void> {
    const { manager } = this
    const record = manager?.getRun(runId)
    if (!manager || !record) return
    if (state !== 'interrupted' || LIVE.has(record.status)) {
      const confirmed = await showConfirmModal(this.host.app, {
        title: t('aiChat.closeConfirm', 'Stop “{name}” and close it?', { name: title }),
        message: t('aiChat.closeKeeps', 'The conversation stays in the list of chats.'),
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
      this.buildChat(conversation)
    }
    this.shown = shown
    // The history on screen is of a chat that ended: its agent is not needed.
    if (shown.kind === 'run') this.manager?.closeViewedConversation()
    this.contentEl.addClass('is-chat')
    this.draw()
    this.screen?.messages.showEnd()
    this.list?.render()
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
    this.chatEl.empty()
    this.contentEl.removeClass('is-chat')
  }

  private buildChat(conversation: ChatConversation): void {
    const bar = this.chatEl.createDiv({ cls: 'ai-chat__bar' })
    iconButton(bar, 'arrow-left', t('aiChat.back', 'Back to the list'), () => this.showList()).addClass('ai-chat__back')
    const stateEl = bar.createSpan({ cls: 'ai-chat__state' })
    const nameEl = bar.createDiv({ cls: 'ai-chat__name' })
    iconButton(bar, 'square-pen', t('aiChat.newChat', 'New chat'), () => this.openNew()).addClass('ai-chat__new')
    const messages = this.addChild(new ChatMessages(this.chatEl, this.host.app, conversation))
    const bottom = this.chatEl.createDiv({ cls: 'ai-chat__bottom' })
    const queueEl = bottom.createDiv({ cls: 'ai-chat__queue' })
    const composer = new ChatComposer(bottom, this.composerOptions(conversation))
    this.screen = { messages, composer, nameEl, stateEl, queueEl, drawnEnd: '' }
  }

  private composerOptions(conversation: ChatConversation): ConstructorParameters<typeof ChatComposer>[1] {
    const record = this.shownRecord()
    const fresh = record?.taskPath === '' && !hasMessages(conversation)
    return {
      app: this.host.app,
      conversation,
      hosts: fresh ? getEnabledAiHosts(this.host.settings()) : [],
      onSend: (draft) => void this.send(draft),
      onHost: (host) => this.openNew(host, this.screen?.composer.draft),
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
    const name = this.shown?.kind === 'past' ? this.shown.chat.title : titleOf(this.shownRecord()?.taskName ?? screen.nameEl.getText(), conversation)
    if (screen.nameEl.getText() !== name) screen.nameEl.setText(name)
    const busy = conversation.phase.kind === 'working' || conversation.phase.kind === 'opening' || this.resuming
    const live = this.shown?.kind === 'run' && conversation.phase.kind !== 'ended'
    screen.stateEl.className = `ai-chat__state is-${conversation.needsUser ? 'waiting' : busy ? 'working' : live ? 'idle' : 'none'}`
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
    const cutOff = record?.status === 'interrupted' && phase.kind === 'ended'
    const state = JSON.stringify([phase, cutOff, this.resuming])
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
    const chat: PastChat =
      shown.kind === 'past'
        ? shown.chat
        : { host: conversation.host, sessionId, cwd: record?.cwd ?? manager.getSessionHistory()?.folder ?? '', title: titleOf(record?.taskName ?? '', conversation), ...(record?.taskPath ? { taskPath: record.taskPath } : {}) }
    this.resuming = true
    this.draw()
    try {
      // The task it was of runs again, with its timer; otherwise it goes on by itself.
      const ofTask = await this.host.resumeTask(chat)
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

function hasMessages(conversation: ChatConversation): boolean {
  return conversation.items.some(({ kind }) => kind === 'user') || conversation.queue.length > 0
}

/** A task's name, or what the chat was started with. */
function titleOf(name: string, conversation: ChatConversation): string {
  if (name) return name
  const first = conversation.items.find((item) => item.kind === 'user')
  const text = first?.kind === 'user' ? first.text.trim().split('\n')[0] : ''
  return text || t('aiChat.newChat', 'New chat')
}

function lastText(conversation: ChatConversation): string {
  const texts = conversation.items.flatMap((item) => (item.kind === 'reply' || item.kind === 'user' ? item.text : []))
  return (texts[texts.length - 1] ?? '').slice(0, 300)
}

function notifyFailure(error: unknown): void {
  console.error('[ChatView] Could not start the chat', error)
  const message = error instanceof Error ? error.message : String(error)
  new Notice(t('aiChat.startFailed', 'Could not start the chat: {error}', { error: message }))
}
