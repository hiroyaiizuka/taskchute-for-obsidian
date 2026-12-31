import { ItemView, Menu, Notice, debounce, type App, type WorkspaceLeaf } from 'obsidian'
import { t } from '@/i18n'
import { VIEW_TYPE_AI_CHAT, type TaskChuteSettings } from '@/types'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import { chatActivity } from '@/features/ai-task/chat/chatActivity'
import { rememberBotPicture, type BotIdentity, type BotCopy } from '@/features/ai-task/services/botChatRecovery'
import { deliveryWarning, joinDrafts, type ChatConversation, type ChatDraft } from '@/features/ai-task/chat/ChatConversation'
import { readDraft, writeDraft, type SavedDraft } from '@/features/ai-task/chat/ChatDraftStore'
import { bound } from '@/features/ai-task/chat/ChatLearner'
import { chatName } from '@/features/ai-task/chat/chatName'
import type { ChatItem } from '@/features/ai-task/chat/ChatTranscript'
import { NEW_CHAT, OpenChatTabs, type BlankChat } from '@/features/ai-task/chat/openChatTabs'
import { CurrentChatScreen } from '@/features/ai-task/chat/chatScreen'
import { moveOrigin, threadKey, type BotOwner, type ChatOrigin, type ChatThread } from '@/features/ai-task/chat/ChatThreadStore'
import type { SharedChat, SharedChatStore } from '@/features/ai-task/chat/SharedChatStore'
import { wasCutOff } from '@/features/ai-task/chat/wasCutOff'
import { splitReply } from '@/features/ai-task/chat/replyBlocks'
import { defaultChatSessionArgs } from '@/features/ai-task/acp/acpAgents'
import { chatAgentName, dayAndTime } from '@/features/ai-task/chat/chatWording'
import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import type { AgentSessionListItem } from '@/features/ai-task/sessions/AgentSessionHistory'
import { AI_TASK_HOSTS, type AiRunRecord, type AiTaskHost, type Owner, type Recovery, type Row } from '@/features/ai-task/types'
import { getEnabledAiHosts, resolveDefaultAiHost } from '@/features/ai-task/config/enabledAgents'
import { getAiQuotas } from '@/features/ai-task/quota/AiQuotas'
import { createIconSpan } from '@/ui/icons'
import { createResizeHandle } from '@/ui/components/resizeHandle'
import { runTabLabel, runTabTooltip } from '../runTabLabel'
import { hasUnseen, visibleText } from '../visibleText'
import { ChatQuota } from './ChatQuota'
import { AcpSetupModal } from '../setup/AcpSetupModal'
import { FoldedProjects } from './foldedProjects'
import { interruptedCard, setupCard, signInCard, type ChatCardHost } from './ChatCards'
import { localChat, type LocalChat } from './LocalChat'
import { ChatComposer } from './ChatComposer'
import { chatModelDefaults, type ChatModelSelection } from './ChatModelPicker'
import { ChatList, type ActiveChat, type ChatListTab, type ChatPlace, type ElsewhereChat, type KnownChats } from './ChatList'
import { ChatMessages, workingRow } from './ChatMessages'
import { PaneTabs, type PaneTab } from './PaneTabs'
import { TerminalPane } from './TerminalPane'
import type { ChatBots } from './chatBots'
import { iconButton, textButton } from './chatDom'
import { ChatTabs, type ChatTab } from './ChatTabs'
import { PastChatsModal } from './PastChatsModal'
import { openMenuAt } from './chatPicker'
import { drawSharedChat } from './sharedChatPane'
import { showAiChats } from './showAiChat'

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

/** A chat to go on with; without an id its AI knows nothing of it, and the task of its run, the `record`, starts anew. */
export type ChatToResume = Omit<PastChat, 'sessionId'> & Partial<Pick<PastChat, 'sessionId'>> & { record?: Pick<AiRunRecord, 'id' | 'taskId'>; holdsRequest?: boolean }

export interface ChatViewHost {
  app: App
  /** Where TaskChute writes what it recorded. */
  recordsFolder(): string
  /** Undefined while AI is off. Replaced when it is turned off and on. */
  manager(): AiTaskManager | undefined
  settings(): TaskChuteSettings
  /** Opens the conversation as the next run of the task it was of; undefined when it was of none, null when that did not start. */
  resumeTask(chat: ChatToResume): Promise<string | null | undefined>
  /** Ends the run, or lets go of one that was cut off, and the timer of its task as ■ does. */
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
  projectMenu?: ConstructorParameters<typeof ChatList>[1]['projectMenu']
  bots?(): ChatBots | undefined
  /** The chats of the vault's projects, of every device. */
  sharedChats?(): SharedChatStore | undefined
}

interface NewChat {
  starting?: PaneChat
  host?: AiTaskHost
  pick?: { settings: ChatModelSelection; newTab: boolean }
  draft?: ChatDraft
  project?: string
  /** The folder of the Bot it is with. */
  bot?: string
  /** Sent at once. */
  send?: string
  /** The tab whose draft goes along, as its chat cannot be opened any more. */
  from?: PaneChat
}

/** The Bot whose chats are the only ones, as a part of the Bots' screen. */
export interface OnlyBot {
  id: string
  createdAt?: string
  currentBot?: () => (BotOwner & { room: string }) | undefined
  /** Its folder. */
  room: string
  /** Draws what the screen keeps at the end of the row of tabs. */
  drawEnd?(el: HTMLElement): void
}

function personalRows(item: Recovery): readonly Row[] {
  return item.owner.taskPath !== undefined || item.owner.taskId !== undefined
    ? item.rows.filter(row => row.taskPrompt === false)
    : item.rows
}
function withNotes({ text, notes = [] }: Row): string {
  return [text, ...notes.map(({ name }) => name)].filter(Boolean).join('\n')
}

type ResendChoice = { cancel(): void; warning?: string; send?: () => Promise<void>; confirmDuplicate?: () => Promise<void> }
function plainFirst(item: Recovery): boolean {
  const { owner } = item
  return owner.surface === 'right' && !owner.sessionId && !owner.bot && item.rows.every(row => row.hasImage === false)
}

function waitingFirst(item: Recovery): boolean {
  const plain = plainFirst(item)
  return item.rows.every(row => row.evidence === 'notDelivered' && (
    (row.intent === 'closed' && row.attempt === 1) ||
    (row.intent === 'cancelled' && row.attempt >= 2 && plain)))
}

type InitialItem = { tabId: string; runId: string; revision: number; count: number }
type InitialTicket = {
  stage(draft: ChatDraft, id?: string): Row | undefined
  hold(queue: readonly ChatDraft[], draft?: string, written?: ChatDraft & { id: string }): 'saved' | 'unsaved' | 'unavailable'
  cancel(): void
}
interface DraftSurface {
  openRecoveryDraft?(item: Recovery, tab: object, record: AiRunRecord, owns: () => boolean): Promise<{
    read(): string | undefined
    save(text: string): Promise<boolean>
    send(text: string, confirmedTextOnly?: boolean): Promise<boolean>
    cancel(): void
  } | undefined>
  begin?(tab: object): { bind(tab: object, record: AiRunRecord): InitialTicket | undefined } | undefined
  projects?(): readonly string[]
  pending?(scope: { host: string; project?: string }): readonly InitialItem[] | undefined
  recover?(item: InitialItem): Recovery | undefined
  prepareFirst?(recovered: Recovery, tab: object, row: Row): {
    cancel(): void
    send(): Promise<void>
    cancelBeforeHandoff?(): 'saved' | 'unsaved' | 'unavailable'
  } | undefined
  select(tab: object, record: AiRunRecord): object | undefined
  bindTask?(tab: object, record: AiRunRecord): InitialTicket | undefined
  release(): void
  dispose(): void
}
interface DraftPort {
  registerDraftSurface?(view: object, current: () => object | undefined): DraftSurface | undefined
  draftGrant?(tab: object, grant: object): object | undefined
}
interface ClosePort {
  prepareChatClose(owner: Owner, draft?: string, draftHadAttachments?: boolean, ended?: ChatConversation, written?: ChatDraft & { id: string }): 'saved' | 'unsaved' | 'unavailable'
  checkRecoveryTarget?(item: Recovery): Promise<AgentSessionListItem | undefined>
  copyWithoutNumber?(item: Recovery, box?: string): Promise<string | undefined>
  isUnlisted?(item: Recovery): Promise<boolean>
  chatRecoveries(isDrawn?: boolean): readonly Recovery[]
  chatRecovery(runId: string, sessionId?: string, isDrawn?: boolean): Recovery | undefined
  prepareChatRecoveryResend?(runId: string, revision: number, id: string, attempt: number): ResendChoice | undefined
  discardChatRecovery(runId: string, revision: number, sessionId?: string): boolean
  removeUnconfirmed?(runId: string, id: string): boolean
  unsentOf?(host: AiTaskHost, sessionId: string): (ChatDraft & { alone: boolean; remove(): boolean }) | undefined
}
const attachedTo = (draft: ChatDraft | undefined, what: 'image' | 'note') => draft?.attachments.filter(({ kind }) => kind === what).length ?? 0
const isWritten = (draft?: ChatDraft): boolean => !!draft?.text.trim() || !!draft?.attachments.length
const hasMoreThanPictures = (draft?: ChatDraft): boolean => !!draft?.text || attachedTo(draft, 'note') > 0
function sameOwner(a: Owner, b: Owner): boolean {
  return a.runId === b.runId && a.tabId === b.tabId && a.surface === b.surface && a.host === b.host &&
    a.project === b.project && a.bot === b.bot && a.taskPath === b.taskPath && a.taskId === b.taskId && a.sessionId === b.sessionId
}

// Suppress the old queue transfer for this exact run, including its late persisted notification.
const closedHere = new WeakSet<AiRunRecord>()
// A durable reservation may advance even when its read-back fails before handoff.
const unverifiedTransfers = new WeakMap<ChatConversation, Set<symbol>>()
type Copy = {
  draft?: ChatDraft; waiting: readonly ChatDraft[]
  rows: { text: string; unknown: boolean }[]
  /** It was written, but could not be offered yet: it is not written again. */
  isStored?: boolean
  /** The message that was to go on with the chat. It has no attempt of its own yet: it is kept as if still being written. */
  unissued?: ChatDraft
  written?: ChatDraft & { id: string }
  images: boolean
  retry?: { port: ClosePort; owner: Owner; chat: ChatConversation; initial?: () => string }
}

type Shown = { kind: 'new'; tab: PaneChat } | { kind: 'run'; runId: string; record?: AiRunRecord } | { kind: 'past'; chat: PastChat }

/** A chat that was opened in the pane. Its × ends it, as that of the list does. */
interface PaneChat {
  initialTab?: ReturnType<NonNullable<DraftSurface['begin']>>
  initialQueue?: { ticket: InitialTicket; drafts: Map<ChatDraft, string>; task?: AiRunRecord }
  beforeFirst?: boolean
  sendingFirst?: boolean
  closeFirst?: () => void
  recovery?: Recovery
  unsaved?: Copy
  local?: LocalChat
  /** Only a new sidebar chat, until its first message. */
  blank?: BlankChat
  replaces?: PaneChat
  /** The picker opened another tab instead of switching the current one. */
  independent?: boolean
  warnedDisabled?: boolean
  initial?: boolean
  kind: 'chat'
  id: string
  host: AiTaskHost
  title: string
  runId?: string
  /** Its run, also once the manager has let go of it. */
  record?: AiRunRecord
  sessionId?: string
  /** What was on screen of it last. The manager forgets one that was stopped, and messages may still wait there. */
  conversation?: ChatConversation
  origin?: ChatOrigin
  /** Of a past chat. */
  item?: AgentSessionListItem
  /** What was being written when another tab was opened. */
  draft?: ChatDraft
  /** Its text as this tab last read or wrote it on the device; absent until then. */
  saved?: SavedDraft
  /** The message a past chat is being started again with, and by whom. */
  resuming?: { draft: ChatDraft; manager: AiTaskManager; saved?: boolean }
  /** × was pressed meanwhile: it is ended once it has started, as its timer is that run's by then. */
  isEnded?: boolean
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
const LIST_WIDTH_STORAGE_KEY = 'taskchute-plus.ai-chat-list-width.v1'
const LIST_CLOSED_STORAGE_KEY = 'taskchute-plus.ai-chat-list-closed.v1'
const DEFAULT_LIST_WIDTH = 240
const MIN_LIST_WIDTH = 180
const MIN_CHAT_WIDTH = 320
/** Agents send many small pieces: the screen follows them at this pace. */
const DRAW_EVERY_MS = 60
const LIVE = new Set<AiRunRecord['status']>(['starting', 'running', 'stopping'])
/** See ChatView.closed. By what all panes of the kind share: in the middle, the drafts of its Bot. */
const closedTabs = new WeakMap<App | Map<string, ChatDraft>, Set<PaneChat>>()
/** A fresh sidebar run can outlive its tab, even when there was no draft to keep. */
const unsentChoices = new WeakMap<ChatConversation, BlankChat>()
/** A resumed chat can display the first message before its agent has received it. */
const openingMessages = new WeakMap<ChatConversation, { item: ChatItem; returned: boolean }>()

/** Those that are open, to leave alone the empty chat another one shows. */
const openViews = new Set<ChatView>()
/** Keep the row identity when the person adds attachments and switches tabs. */
const pictureDrafts = new WeakMap<ChatDraft, Row>()
/** By the Bot's id: another Bot can be looked at in between. */
const draftsOf = new Map<string, Map<string, ChatDraft>>()

/**
 * The chats with the AIs, in the right sidebar: the list, and one chat. As a
 * part of the Bots' screen it is the chats with one Bot, as tabs instead.
 */
export class ChatView extends ItemView {
  private list: ChatList | null = null
  private strip: PaneTabs | null = null
  private chatEl!: HTMLElement
  private terminalsEl!: HTMLElement
  private paneTabs: (PaneChat | TerminalTab)[] = []
  /** The tab of `conversation`. */
  private chatTab: PaneChat | null = null
  /**
   * Closed tabs with a message that is not sent, or may come back; it is there
   * when the chat is opened again, also after the pane was closed or AI off.
   */
  private readonly closed: Set<PaneChat>
  private readonly terminals = new Map<string, TerminalPane>()
  /** The terminal on screen, over the chat. */
  private terminal: string | null = null
  private lastTerminal: string | null = null
  /** Terminals whose × was pressed, until it is known whether they are to be stopped. */
  private readonly closing = new Set<string>()
  /** What was pressed last, until it is on screen; `tab` when it was one. */
  private opening: { tab?: PaneChat; runId?: string } | null = null
  private shown: Shown | null = null
  private conversation: ChatConversation | null = null
  /** The chat of another device on screen, instead of `shown`. */
  private elsewhere: SharedChat | null = null
  /** What is on screen of `conversation`. */
  private screen: { messages: ChatMessages; composer: ChatComposer; queueEl: HTMLElement; quota: ChatQuota; drawnStart: string | null; drawnEnd: string } | null = null
  private manager: AiTaskManager | undefined
  private cancelResend?: () => void
  /** What was chosen in the copy of this tab is being handed over: what is written of the copy meanwhile takes nothing back. */
  private handing?: PaneChat
  private discardButton?: HTMLButtonElement
  private readonly noImages = new Map<string, Map<string, number>>()
  private returning?: object
  private cancelCopyEdit?: () => void
  private copyScreen?: HTMLElement
  private readonly copyTargets = new WeakMap<PaneChat, { thread: object; path: string; cwd: string }>()
  private surface?: DraftSurface
  private selectedGrant?: () => boolean
  private stopWatchingCopy?: () => void
  private unwatchManager: (() => void) | null = null
  private unwatchConversation: (() => void) | null = null
  private unwatchQueue?: () => void
  private drawTimer: number | undefined
  private listTimer: number | undefined
  /** The next draw of the list reads the agents' files again. */
  private rereads = false
  private readonly currentScreen: CurrentChatScreen
  /** The last replay this pane asked for. Another pane may still be reading it. */
  private viewed: ChatConversation | null = null
  /** The chat that was closed here last: what its AI never got may stay in another pane. */
  private closedRun: string | undefined
  /** It goes over to an AI that was started elsewhere, where the person may be typing. */
  private isFollowing = false
  private tabs: ChatTabs | null = null
  private rightTabs?: OpenChatTabs
  private restoringTabs?: OpenChatTabs
  private nextLocal = 0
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
    const kind = onlyBot ? this.drafts : host.app
    this.closed = closedTabs.get(kind) ?? new Set()
    closedTabs.set(kind, this.closed)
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

  /** The sidebar may be closed, or its drafts set aside while AI is off. */
  static renameRightTabs(app: App, oldPath: string, path: string): void {
    new OpenChatTabs(app).renameRight(oldPath, path, true)
    for (const view of openViews) {
      if (view.host.app === app) view.restoringTabs?.renameRight(oldPath, path, false)
    }
    for (const tab of closedTabs.get(app) ?? []) {
      if (tab.local && tab.origin) moveOrigin(tab.origin, oldPath, path)
      if (tab.blank) moveOrigin(tab.blank, oldPath, path)
    }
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
      this.chatEl = this.contentEl.createDiv({ cls: 'ai-chat__chat' }).createDiv({ cls: 'ai-chat__body' })
      this.watchManager()
      this.showList()
      return
    }
    const invalidate = (path: string) => {
      const origin = this.chatTab?.origin
      if (origin && [origin.task, origin.project].includes(path)) {
        this.cancelResend?.()
        this.releaseDraft()
      }
    }
    const removed = this.host.app.vault?.on?.('delete', file => invalidate(file.path))
    if (removed) this.registerEvent(removed)
    const rename = this.host.app.vault?.on?.('rename', (file, oldPath) => {
      invalidate(oldPath)
      let changed = false
      for (const tab of this.paneTabs) {
        if (tab.kind !== 'chat') continue
        if (tab.local && tab.origin) {
          if (moveOrigin(tab.origin, oldPath, file.path)) changed = true
        } else if (tab.blank) {
          const next = { ...tab.blank }
          if (!moveOrigin(next, oldPath, file.path)) continue
          tab.blank = next
          changed = true
        } else if (tab.record && tab.origin && !tab.sessionId && !this.manager?.getRun(tab.record.id)) {
          // Its AI was stopped before the chat had a number. Only this tab knows what its words were written for.
          const task = { task: tab.record.taskPath }
          tab.origin = { ...tab.origin }
          moveOrigin(tab.origin, oldPath, file.path)
          if (moveOrigin(task, oldPath, file.path)) tab.record = { ...tab.record, taskPath: task.task }
        }
      }
      if (changed) this.rememberRightTabs()
    })
    if (rename) this.registerEvent(rename)
    this.strip = new PaneTabs(this.contentEl, {
      showList: () => this.showList(),
      open: (id) => void this.openPaneTab(id),
      close: (id) => void this.closePaneTab(id),
      add: (button) => this.openAddMenu(button),
      initialListClosed: this.host.app.loadLocalStorage(LIST_CLOSED_STORAGE_KEY) === true,
      saveListClosed: (closed) => {
        this.host.app.saveLocalStorage(LIST_CLOSED_STORAGE_KEY, closed || null)
        if (!closed) this.refreshShownList()
      },
    })
    // A detached × can still call close(id) after the same id is selected again.
    // Only the current tab strip can cancel a live first attempt.
    this.contentEl.querySelector('.ai-chat__pane-tabs')?.addEventListener('click', event => {
      const tab = this.currentDraftTab()
      if (!tab?.closeFirst) return
      const close = this.contentEl.querySelector('.ai-chat__open-tab.is-active .ai-chat__open-tab-close')
      if (close && event.composedPath().includes(close)) {
        event.stopPropagation()
        tab.closeFirst()
      }
    }, true)
    const chat = this.contentEl.createDiv({ cls: 'ai-chat__chat' })
    this.chatEl = chat.createDiv({ cls: 'ai-chat__body' })
    this.terminalsEl = chat.createDiv({ cls: 'ai-chat__terminals' })
    const saved: unknown = this.host.app.loadLocalStorage(LIST_WIDTH_STORAGE_KEY)
    let preferred = typeof saved === 'number' && Number.isFinite(saved) ? saved : DEFAULT_LIST_WIDTH
    const clamp = (width: number): number =>
      Math.max(MIN_LIST_WIDTH, Math.min(Math.round(width), this.contentEl.clientWidth - MIN_CHAT_WIDTH))
    const applyWidth = (): void => this.contentEl.style.setProperty('--ai-chat-list-width', `${clamp(preferred)}px`)
    createResizeHandle(this.contentEl, {
      label: t('bot.resize', 'Change the width'),
      isBefore: true,
      width: () => clamp(preferred),
      onResize: (width) => {
        const next = clamp(width)
        if (next === clamp(preferred)) return
        preferred = next
        applyWidth()
      },
      onEnd: () => this.host.app.saveLocalStorage(LIST_WIDTH_STORAGE_KEY, preferred),
    })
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
      openPast: (item) => void this.openPast(item).then((opened) => opened || this.fillScreen()),
      openElsewhere: (id) => this.openElsewhere(id),
      close: ({ runId, title }) => void this.closeChat(title, runId),
      create: () => this.createHere(),
      createIn: (project) => this.openNew({ project }),
      createForGoal: (goal, button) => this.chooseForGoal(goal, button),
      chooseProject: (button) => this.chooseProject(button),
      projectMenu: this.host.projectMenu,
      folded: new FoldedProjects(this.host.app),
    })
    this.contentEl.querySelector<HTMLElement>('.ai-chat__list')?.addEventListener('keydown', (event) => {
      // Opening the row can focus the textarea before Enter inserts its line break.
      if (event.key === 'Enter' && event.target === this.contentEl.doc.activeElement && this.focusedListRow()) event.preventDefault()
    }, true)
    let previousWidth = this.contentEl.clientWidth
    const layout = (): void => {
      const { clientWidth } = this.contentEl
      const isWide = clientWidth >= WIDE
      this.contentEl.toggleClass('is-wide', isWide)
      if (isWide) applyWidth()
      if (clientWidth > 0 && (previousWidth === 0 || isWide !== (previousWidth >= WIDE))) this.refreshShownList()
      previousWidth = clientWidth
    }
    layout()
    const resizing = new ResizeObserver(layout)
    resizing.observe(this.contentEl)
    this.register(() => resizing.disconnect())
    // The AIs may have been talked with outside of Obsidian.
    this.registerDomEvent(this.contentEl.win, 'focus', () => this.refreshShownList())
    this.register(this.currentScreen.watch(() => this.scheduleList(false)))
    const unwatchShared = this.host.sharedChats?.()?.onChange(() => {
      this.scheduleList(false)
      this.followElsewhere()
    })
    if (unwatchShared) this.register(unwatchShared)
    this.register(getAiQuotas(this.host.app).onChange(() => this.scheduleDraw()))
    this.watchManager()
    await this.restoreRightTabs()
    await this.list?.refresh()
  }

  async onClose(): Promise<void> {
    window.clearTimeout(this.drawTimer)
    window.clearTimeout(this.listTimer)
    this.keepUnnumbered()
    this.rememberRightTabs()
    this.releaseDraft()
    this.surface?.dispose()
    this.surface = undefined
    openViews.delete(this)
    this.unwatchManager?.()
    // What waits in the tabs beside the one on screen as well.
    const chats = [...this.paneTabs, ...this.closed].map((tab) => (tab.kind === 'chat' ? tab.conversation : undefined))
    for (const chat of new Set([this.conversation, ...chats])) if (chat) this.manager?.keepStopped?.(chat)
    this.leaveChat()
    this.forgetTabs()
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
    if (this.onlyBot || !this.manager) this.showList()
    else void this.restoreRightTabs()
    void this.list?.refresh()
  }

  private requiresGrant(): boolean {
    return !!this.manager?.registerDraftSurface
  }

  private currentDraftTab(): PaneChat | undefined {
    const tab = this.chatTab
    if (!this.onlyBot && openViews.has(this) && this.manager === this.host.manager() && !this.terminal &&
        this.contentEl.hasClass('is-chat') && tab && this.paneTabs.includes(tab) && !tab.origin?.bot &&
        !tab.unsaved) return tab
  }

  private releaseDraft(): void {
    this.chatTab?.initialQueue?.ticket.cancel()
    if (this.chatTab) {
      this.chatTab.initialQueue = undefined
      this.chatTab.initialTab = undefined
    }
    this.cancelCopyEdit?.()
    this.selectedGrant = undefined
    this.surface?.release()
  }

  // Only a person selecting the displayed row may acquire a grant.
  private selectDraft(tab: PaneChat, record: AiRunRecord): boolean {
    const manager = this.manager
    // A chat that began in this tab is put down once its AI has named it.
    const thread = manager?.getChatThreads()?.find(tab.host, tab.sessionId)
    if (thread && tab.origin && !('id' in tab.origin) && thread.goal === tab.origin.goal && thread.project === tab.origin.project &&
        thread.task === tab.origin.task && thread.bot === tab.origin.bot) tab.origin = thread
    if (!manager?.draftGrant || !this.surface || !record.sessionId || this.currentDraftTab() !== tab ||
        manager.getRun(record.id) !== record || tab.record !== record || tab.runId !== record.id ||
        tab.host !== record.host || tab.sessionId !== record.sessionId ||
        manager.getConversation(record.id) !== tab.conversation ||
        manager.getChatThreads()?.find(tab.host, tab.sessionId) !== tab.origin) return false
    const grant = this.surface.select(tab, record)
    const generation = grant && manager.draftGrant(tab, grant)
    if (!grant || !generation) {
      this.surface.release()
      return false
    }
    this.selectedGrant = () => this.currentDraftTab() === tab && this.manager === manager &&
      manager.draftGrant?.(tab, grant) === generation
    return true
  }

  // --- what is not sent, on this device ---

  private draftSaveFailed = false

  /** Follows the text and the id of the tab; writes only when one of them is another. */
  private saveDraft(tab: PaneChat, writing = tab === this.chatTab && this.screen ? this.screen.composer.draft : tab.draft): void {
    if (this.onlyBot || tab.recovery || tab.unsaved || tab.beforeFirst) return
    // What waits for its AI to start is not with the chat yet.
    const text = joinDrafts([tab.resuming?.draft, ...(tab.local?.submitted ?? []), writing])?.text ?? ''
    const next = { id: this.rememberedId(tab), text: text.trim() ? text : '' }
    const { saved } = tab
    if (saved ? saved.text === next.text && (!next.text || saved.id === next.id) : !next.text) return
    this.keepDraftOf(tab, next)
  }

  private keepDraftOf(tab: PaneChat, next: SavedDraft): void {
    try {
      writeDraft(this.host.app, next, tab.saved)
      tab.saved = next
      this.draftSaveFailed = false
    } catch {
      if (!this.draftSaveFailed) new Notice(t('aiChat.unsent.draftNotSaved', 'Draft not saved. Copy your text before leaving this pane.'))
      this.draftSaveFailed = true
    }
  }

  /** What the device has of a tab that no pane has shown yet. From then on the tab knows best. */
  private savedDraftOf(tab: PaneChat, id = this.rememberedId(tab)): ChatDraft | undefined {
    if (this.onlyBot || tab.saved) return undefined
    // Beside the pane that writes it, it would still be here once it was sent there.
    if ([...openViews].some((view) => view !== this && view.paneTabs.some((each) => each.kind === 'chat' && each.saved?.id === id))) return undefined
    try {
      tab.saved = readDraft(this.host.app, id)
      return tab.saved.text ? { text: tab.saved.text, attachments: [] } : undefined
    } catch {
      return undefined
    }
  }

  /** The person threw it away, or the copy of the closed chat has it now. */
  private forgetDraft(tab: PaneChat): void {
    this.savedDraftOf(tab)
    if (tab.saved?.text) this.keepDraftOf(tab, { id: tab.saved.id, text: '' })
  }

  private readonly pictureInBox = new WeakMap<ChatConversation, Row>()
  private readonly botPreviews = new WeakMap<ChatConversation, BotCopy>()

  private currentBot(): BotIdentity | undefined {
    const owner = this.currentBotOwner()
    if (owner && this.onlyBot) return { ...owner, room: this.onlyBot.room }
  }

  private botCopies(): BotCopy[] {
    const bot = this.currentBot()
    return (bot && this.manager?.botCopies?.(bot)) || []
  }

  private showBotCopy(copy: BotCopy, original?: AiRunRecord): void {
    const bot = this.currentBot()
    const { runId, sessionId } = copy.owner
    const host = AI_TASK_HOSTS.find(h => h === copy.owner.host)
    const cwd = ('cwd' in copy ? copy.cwd : 'place' in copy ? copy.place?.cwd : undefined) ?? this.manager?.getSessionHistory()?.folder
    if (!bot || !host || !cwd || !this.manager) return
    const chat = this.manager.botPreview(copy, host, cwd, original)
    if (!chat) return
    const record: AiRunRecord = original ?? { id: runId, host, sessionId, mode: 'chat', taskPath: '', taskName: '',
      origin: { bot: bot.room, botOwner: bot }, cwd, status: 'interrupted', startedAt: 0, events: [] }
    this.botPreviews.set(chat, copy)
    this.show({ kind: 'run', runId: record.id, record }, chat)
    if (copy.draft && !this.screen?.composer.draft.text) this.screen?.composer.restore({ text: copy.draft, attachments: [] })
    if (!original && sessionId) void this.showBotHistory(chat, host, sessionId)
    if (original?.undelivered && this.chatTab) this.restoreBotInput(chat, record.id)
    // A picture must be attached again. The durable row stays until its replacement is saved.
    const picture = copy.rows.find(r => r.hasImage && r.evidence === 'notDelivered')
    if (!picture || !this.screen || (this.resumingBot?.saved && this.resumingBot.copy.owner.runId === runId)) return
    const restored = this.pictureInBox.get(chat)?.id === picture.id
    if (!restored && isWritten(this.screen.composer.draft)) return
    const offered = chat.queue.find(d => bound(chat, d)?.id === picture.id)
    if (!offered) return
    this.pictureInBox.set(chat, picture)
    chat.unqueue(offered.id)
    if (!restored) this.screen.composer.restore({ text: picture.text, attachments: picture.notes ?? [], hadImages: true })
    this.draw()
  }

  private unchangedPicture(): boolean {
    const picture = this.conversation && this.pictureInBox.get(this.conversation)
    const draft = this.screen?.composer.draft
    return !!picture && draft?.text === picture.text &&
      JSON.stringify(draft.attachments) === JSON.stringify(picture.notes ?? [])
  }

  private async showBotHistory(chat: ChatConversation, host: AiTaskHost, sessionId: string): Promise<void> {
    const manager = this.manager
    try {
      const item = await this.findPast(new Set([threadKey(host, sessionId)]))
      if (!item || item.host !== host || item.id !== sessionId || !manager) return
      const past = await manager.readPastChat(item)
      const current = () => this.manager === manager && this.conversation === chat &&
        this.ownsBotOrigin(manager.getChatThreads()?.find(host, sessionId))
      if (!current()) return
      const items = past?.items ?? await manager.readBotHistory(host, sessionId, item.cwd, past)
      if (items && current()) chat.showItems(items)
    } catch { /* A local copy remains readable without the agent's history. */ }
  }

  // Past chats builds a fresh preview. Its tab already owns the draft of this run.
  private readonly restoredBotInput = new WeakMap<PaneChat, AiRunRecord>()

  private restoreBotInput(chat: ChatConversation, runId: string): void {
    const record = this.shownRecord()
    const left = this.takeDraft(chat, true, runId)
    // The tab restored its draft in fill, with the copy as a fallback. Only
    // older runs with neither source need to recover the box from undelivered.
    if (isWritten(this.screen?.composer.draft) ||
        (this.chatTab && record && this.restoredBotInput.get(this.chatTab) === record)) return
    if (this.chatTab && left && !chat.queue.some(row => row.text === left.text &&
        !!row.hadImages === !!left.hadImages && JSON.stringify(row.attachments) === JSON.stringify(left.attachments))) {
      if (record) this.restoredBotInput.set(this.chatTab, record)
      this.giveBack(this.chatTab, left)
    }
  }

  private currentBotOwner(): BotOwner | undefined {
    const bot = this.onlyBot
    const current = bot?.currentBot?.()
    if (!bot || !current || current.id !== bot.id || current.room !== bot.room ||
        (bot.createdAt && current.createdAt !== bot.createdAt)) return
    return { id: current.id, createdAt: current.createdAt }
  }

  private ownsBotOrigin(origin: ChatOrigin | undefined): boolean {
    const owner = this.currentBotOwner()
    return !!owner && origin?.bot === this.onlyBot?.room && origin?.botOwner?.id === owner.id &&
      (!owner.createdAt || origin.botOwner.createdAt === owner.createdAt)
  }

  private ownerAtStart(record: AiRunRecord): BotOwner | undefined {
    const owner = this.currentBotOwner()
    if (!owner) return
    const created = Date.parse(owner.createdAt)
    if (Number.isNaN(created) || record.startedAt >= created) return owner
  }

  private ownsBotRun(record: AiRunRecord | undefined): boolean {
    if (!this.onlyBot?.currentBot) return true
    if (!record || record.mode !== 'chat') return false
    const chat = this.manager?.getConversation(record.id)
    if (!chat) return false
    const thread = this.manager?.getChatThreads()?.find(chat.host, chat.sessionId)
    if (thread?.botOwner) return this.ownsBotOrigin(thread)
    if (record.origin?.botOwner) return this.ownsBotOrigin(record.origin)
    // Earlier releases kept the room on the thread, even for a resumed run.
    // Only the run has a reliable start time.
    return (thread ?? record.origin)?.bot === this.onlyBot.room && !!this.ownerAtStart(record)
  }

  /** Older history can be read by room and last activity. It never authorizes a live queue. */
  private canReadBotHistory(thread: ChatThread | undefined, updatedAt: number): boolean {
    if (!this.onlyBot || !thread || thread.bot !== this.onlyBot.room) return false
    if (!this.onlyBot.currentBot) return true
    if (thread.botOwner) return this.ownsBotOrigin(thread)
    const owner = this.currentBotOwner()
    return !!owner && !(updatedAt > 0 && updatedAt < Date.parse(owner.createdAt))
  }

  openRun(runId: string): void {
    const record = this.manager?.getRun(runId)
    if (!this.ownsBotRun(record)) return
    const conversation = this.manager?.getConversation(runId)
    if (!conversation) return
    if (this.onlyBot?.currentBot && record?.origin?.bot && LIVE.has(record.status) && !record.origin.botOwner) {
      const owner = this.ownerAtStart(record)
      if (owner) record.origin.botOwner = owner
    }
    if (this.onlyBot?.currentBot && record?.status === 'interrupted') {
      const copy = this.botCopies().find(c => c.owner.runId === this.chatIdOf(record, conversation))
      if (copy) return this.showBotCopy(copy, record)
    }
    this.show({ kind: 'run', runId, record }, conversation)
    if (this.onlyBot?.currentBot && record?.status === 'interrupted' && record.undelivered) this.restoreBotInput(conversation, runId)
  }

  /** A chat of the vault's projects: on this device to go on with it, one of another device to see what it wrote. */
  async openShared(id: string): Promise<void> {
    const threads = this.manager?.getChatThreads()?.list().filter((known) => known.id === id) ?? []
    if (!threads.length) {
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
  private async openFromHistory(only: ReadonlySet<string>, isLast = this.press(), tab?: PaneChat): Promise<boolean> {
    const past = await this.findPast(only)
    if (past) return this.openPast(past, isLast, tab)
    isLast()
    notifyGone()
    return false
  }

  /** What the agent kept of a chat, by the chat's id. */
  private async pastOf(id: string): Promise<AgentSessionListItem | undefined> {
    // The agent's own id changes when it starts over after a sign-in: then there are two of the same chat.
    const threads = this.manager?.getChatThreads()?.list().filter((known) => known.id === id) ?? []
    if (threads.length === 0) return undefined
    return this.findPast(new Set(threads.map(({ host, sessionId }) => threadKey(host, sessionId))))
  }

  private async findPast(only: ReadonlySet<string>): Promise<AgentSessionListItem | undefined> {
    const found = this.manager?.getSessionHistory()
    if (!found) return undefined
    await found.history.refresh()
    for (const archived of [false, true]) {
      const { items } = await found.history.page({ folder: found.folder, only, archived, limit: 1 })
      if (items[0]) return items[0]
    }
    return undefined
  }

  private focusedListRow(): HTMLElement | null {
    const focused = this.contentEl.doc.activeElement
    return focused?.matches('.ai-chat__row-self') && this.contentEl.contains(focused)
      ? focused.closest<HTMLElement>('.ai-chat__row')
      : null
  }

  private openElsewhere(id: string): void {
    const chat = this.sharedChat(id)
    if (!chat) {
      this.leaveChat()
      this.showList()
      return
    }
    this.opening = null
    const fromList = this.focusedListRow()?.dataset['elsewhere'] === id
    this.fillElsewhere(chat)
    this.hideTerminal()
    this.contentEl.addClass('is-chat')
    this.drawTabs()
    if (fromList && this.contentEl.matches('.is-wide.is-list-closed')) {
      this.contentEl.querySelector<HTMLButtonElement>('.ai-chat__toggle-list')?.focus()
    }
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

  /** Without a list, show the tab that was open last. */
  showList(tab?: ChatListTab): void {
    if (this.onlyBot !== undefined) {
      this.showTabs(this.onlyBot.room)
      return
    }
    this.opening = null
    if (tab) this.list?.showTab(tab)
    this.toList()
  }

  private toList(): void {
    this.releaseDraft()
    if (this.chatTab?.beforeFirst || this.copyScreen) this.leaveChat()
    this.returning = undefined
    this.cancelResend?.()
    if (this.elsewhere) this.leaveChat()
    this.contentEl.removeClass('is-chat')
    this.drawTabs()
    this.list?.render()
    this.refreshShownList()
  }

  private refreshShownList(): void {
    if (this.list?.el.isShown()) void this.list.refresh()
  }

  // --- the tabs ---

  /** Before what was pressed is loaded. Returns what tells, once, whether it is to be shown then: nothing else was pressed since. */
  private press(pressed: { tab?: PaneChat; runId?: string } = {}): () => boolean {
    this.cancelResend?.()
    this.returning = undefined
    this.cancelCopyEdit?.()
    this.copyScreen = undefined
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

  private rememberedId(tab: PaneChat): string {
    const session = tab.conversation?.sessionId ?? tab.sessionId
    if (session !== undefined) return threadKey(tab.host, session)
    if (tab.runId) return 'run:' + tab.runId
    return tab.local && !tab.initial ? tab.id : NEW_CHAT
  }

  private rememberChoice(tab: PaneChat, chat: ChatConversation): void {
    if (tab.local) tab.blank = { project: tab.origin?.project, bot: tab.origin?.bot }
    const pick = chat.pendingSettings
    if (!tab.blank || !pick || pick.fromDefaults || (pick.model === undefined && pick.thought_level === undefined)) return
    if (!tab.local && pick.modelSource !== 'explicit' && pick.effortSource !== 'explicit') return
    const { model, modelSource, thought_level, effortSource } = pick
    tab.blank = { ...tab.blank, selection: { model, modelSource, thought_level, effortSource } }
    tab.initial = false
  }

  private tabSaveFailed = false

  private rememberRightTabs(): void {
    if (!this.rightTabs || !this.manager) return
    const ids: string[] = []
    const blanks: Record<string, BlankChat> = {}
    for (const tab of this.paneTabs) {
      if (tab.kind !== 'chat' || tab.recovery || tab.unsaved) continue
      // A background chat may get its session id just before its live conversation is detached.
      tab.sessionId = tab.conversation?.sessionId ?? tab.sessionId
      if (tab.local) this.rememberChoice(tab, tab.local)
      this.saveDraft(tab)
      const id = this.rememberedId(tab)
      const chat = tab.conversation
      if (tab.blank && !tab.local && chat && (hasMessages(chat) || chat.undelivered)) tab.blank = undefined
      if (tab.local && tab.independent) blanks[id] = { ...tab.blank, independent: true }
      else if (tab.blank && (!tab.local || tab.blank.project || tab.blank.bot || tab.blank.selection)) blanks[id] = tab.blank
      ids.push(id)
    }
    const active = this.chatTab ? this.rememberedId(this.chatTab) : this.rightTabs.active
    try {
      this.rightTabs.remember(ids.length ? ids : [NEW_CHAT], ids.includes(active) ? active : ids[0] ?? NEW_CHAT, Object.keys(blanks).length ? blanks : undefined)
      this.tabSaveFailed = false
    } catch {
      if (!this.tabSaveFailed) new Notice(t('aiChat.unsent.tabsNotSaved', 'Could not save the open tabs. They may change after restarting.'))
      this.tabSaveFailed = true
    }
  }

  private async restoreRightTabs(): Promise<void> {
    const manager = this.manager
    if (!manager) return this.showList()
    const tabs = new OpenChatTabs(this.host.app)
    const last = this.press()
    // Reserve saved ids before a user can add a tab while history loads.
    for (const id of tabs.ids) {
      const n = Number(id.split(':')[2])
      if (id.startsWith('new:') && Number.isSafeInteger(n)) this.nextLocal = Math.max(this.nextLocal, n)
    }
    const runs = new Map<string, AiRunRecord>()
    for (const record of tabs.isUntouched ? [] : manager.getRuns()) {
      if (record.mode !== 'chat' || !(LIVE.has(record.status) || record.status === 'interrupted')) continue
      runs.set('run:' + record.id, record)
      const session = record.sessionId ?? manager.getConversation(record.id)?.sessionId
      if (session && record.host !== 'shell') runs.set(threadKey(record.host, session), record)
    }
    const missing = new Set(tabs.ids.filter((id) => id && !runs.has(id) && !id.startsWith('run:') && !id.startsWith('new:')))
    const history = manager.getSessionHistory()
    const past = new Map<string, AgentSessionListItem>()
    if (missing.size && history) {
      this.restoringTabs = tabs
      await history.history.refresh()
      for (const archived of [false, true]) {
        const { items } = await history.history.page({ folder: history.folder, only: missing, archived, limit: missing.size })
        for (const item of items) {
          const key = threadKey(item.host, item.id)
          if (missing.delete(key)) past.set(key, item)
        }
        if (!missing.size) break
      }
    }
    if (manager !== this.manager || !openViews.has(this)) return
    this.restoringTabs = undefined
    this.rightTabs = tabs
    const restored: PaneChat[] = []
    let active: PaneChat | undefined
    for (const id of tabs.ids) {
      const record = runs.get(id)
      const blank = tabs.blank(id)
      // An init event alone does not mean the agent saved a resumable chat.
      const interrupted = blank && record?.status === 'interrupted' && !record.taskPath && !record.undelivered &&
        record.events.every(({ kind }) => kind === 'init' || kind === 'stderr') ? manager.getConversation(record.id) : undefined
      const fresh = interrupted && !interrupted.undelivered && !interrupted.queue.length &&
        interrupted.items.every(({ kind }) => kind === 'notice')
      // Its run ended before it had a number, and what was written in it could not be put in a copy.
      const isLeft = id.startsWith('run:') && !record && !!readDraft(this.host.app, id).text
      if (id.startsWith('new:') || fresh || isLeft) {
        let tab = this.paneTabs.find((each): each is PaneChat => each.kind === 'chat' && each.id === id)
        if (!tab) {
          const previous = fresh && record ? [...this.closed].find((each) =>
            each.runId === record.id && each.draft && !each.resuming && !each.conversation?.queue.length) : undefined
          const settings = this.host.settings()
          const savedHost = record?.host ?? id.split(':')[1]
          const host = previous?.host ?? getEnabledAiHosts(settings).find((agent) => agent === savedHost) ?? resolveDefaultAiHost(settings)
          const { project, bot, selection } = blank ?? {}
          const localId = fresh || isLeft ? 'new:' + host + ':' + String(++this.nextLocal) : id
          tab = this.blankTab(localId, host, { project, bot }, host === savedHost ? selection : undefined)
          tab.independent = blank?.independent
          if (previous) {
            tab.draft = previous.draft
            previous.draft = undefined
            this.closed.delete(previous)
          }
          // It gets a new id: what was written goes along.
          const written = fresh || isLeft ? this.savedDraftOf(tab, id) : undefined
          tab.draft ??= written
        }
        restored.push(tab)
        if (!active || id === tabs.active) active = tab
        continue
      }
      const item = past.get(id)
      const host = record?.host ?? item?.host
      if (!host || host === 'shell') continue
      // An existing tab may have resumed and sent while history was loading.
      const tab: PaneChat = [...this.paneTabs, ...this.closed].find((each): each is PaneChat =>
        each.kind === 'chat' && (this.rememberedId(each) === id || (record !== undefined && each.runId === record.id))) ?? {
        kind: 'chat', id: record?.id ?? id, host, title: record?.taskName || item?.title || t('aiChat.newChat', 'New chat'),
        item, record, runId: record?.id, sessionId: item?.id ?? record?.sessionId, blank,
      }
      this.closed.delete(tab)
      restored.push(tab)
      if (!active || id === tabs.active) active = tab
    }
    // Only tabs opened while loading belong after the saved ones.
    const showSaved = last()
    const ordered = showSaved ? [...this.paneTabs, ...restored] : [...restored, ...this.paneTabs]
    this.paneTabs = [...new Set(ordered)]
    if (!showSaved) return this.drawTabs()
    this.contentEl.addClass('is-chat')
    if (active && tabs.active !== NEW_CHAT) {
      // Keep other tabs reachable while history loads, without saving a new selection.
      if (active.item) this.drawPaneTabs()
      await this.openPaneTab(active.id)
    } else if (this.paneTabs.length && !active) this.fillScreen()
    else this.newInput()
  }

  private async openPaneTab(id: string): Promise<void> {
    const tab = this.paneTabs.find((each) => each.id === id)
    if (!tab) return
    if (tab.kind === 'terminal') {
      this.showTerminal(id)
      return
    }
    if (tab.beforeFirst) return this.showList()
    if (tab.recovery || tab.unsaved) return this.showCopy(tab)
    if (tab.local) {
      this.show({ kind: 'new', tab }, tab.local)
      return
    }
    if (tab === this.chatTab && this.conversation && this.shown) {
      this.show(this.shown, this.conversation)
      // It may have gone on elsewhere. What is there stays while it is read.
      if (this.shown.kind === 'past' && tab.item) await this.openPast(tab.item, this.press({ tab }), tab)
      return
    }
    if (tab.runId !== undefined && this.manager?.getConversation(tab.runId)) {
      this.openRun(tab.runId)
      return
    }
    if (tab.record?.taskPath && tab.conversation?.phase.kind === 'ended' && tab.conversation.sessionId === undefined) {
      this.show({ kind: 'run', runId: tab.record.id, record: tab.record }, tab.conversation)
      return
    }
    // It may have got its id after another tab was opened.
    tab.sessionId ??= tab.conversation?.sessionId
    const press = this.press({ tab })
    let isPressed = tab.sessionId === undefined
    const isLast = (): boolean => (isPressed = press())
    const opened = tab.item
      ? await this.openPast(tab.item, isLast, tab)
      : tab.sessionId !== undefined && (await this.openFromHistory(new Set([threadKey(tab.host, tab.sessionId)]), isLast, tab))
    if (opened) return
    if (!tab.draft) {
      // Its copy has what was sent in it, and is shown in its place.
      const copy = isPressed ? this.activeChats().find(({ runId }) => runId === tab.runId) : undefined
      this.dropTab(tab)
      copy?.recover?.()
    } else if (isPressed) this.openNew({ host: tab.host, project: tab.origin?.project, bot: tab.origin?.bot, from: tab })
  }

  private async closePaneTab(id: string): Promise<void> {
    const tab = this.paneTabs.find((each) => each.id === id)
    if (!tab) return
    if (tab.kind === 'chat') {
      if (tab.closeFirst) return
      if (tab.recovery) return this.dropTab(tab)
      if (tab.unsaved) return this.closeUnsaved(tab, tab.unsaved)
      // One that nothing was sent in is there again, with what is being written, for the next new chat.
      const isUnsent = this.unsentRuns().some((record) => record.id === tab.runId) && !tab.conversation?.undelivered
      const isDiscarded = isUnsent || (tab.local && !tab.local.submitted.length)
      if (isUnsent) this.dropTab(tab)
      else await this.closeChat(tab.title, tab.runId, tab)
      if (isDiscarded && !this.paneTabs.includes(tab)) this.forgetDraft(tab)
      return
    }
    if (this.closing.has(id)) return
    this.closing.add(id)
    const isWanted = await this.askToStop(tab).finally(() => this.closing.delete(id))
    // The tab stays until it has ended, for × to be pressed again when it does not.
    if (isWanted) this.manager?.stopRun(id)
  }

  /** It is saved once more. When it still cannot be, only the person says that it may go. */
  private async closeUnsaved(tab: PaneChat, copy: Copy): Promise<void> {
    if (this.closing.has(tab.id)) return
    if (tab !== this.chatTab) this.showCopy(tab)
    if (this.saveAgain(tab) === false) {
      this.closing.add(tab.id)
      const texts = [...copy.rows.map(({ text }) => text), copy.draft?.text]
      if (!await this.confirmLoss(texts).finally(() => this.closing.delete(tab.id))) return
    }
    if (tab.unsaved === copy && this.paneTabs.includes(tab)) this.dropSaved(tab)
  }

  private confirmLoss(texts: readonly (string | undefined)[]): Promise<boolean> {
    return showConfirmModal(this.host.app, {
      title: t('aiChat.unsent.closeUnsaved', 'Close without saving?'),
      message: t('aiChat.unsent.closeLoses', 'This could not be saved. It is lost when the tab closes, so copy what you need first.'),
      description: texts.filter(Boolean).join('\n\n'),
      confirmText: t('aiChat.unsent.closeAnyway', 'Close without saving'),
      cancelText: t('aiChat.cancel', 'Cancel'),
      destructive: true,
    })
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

  /** With `sessionId`, only the tab of that number: two of them can be of one run. */
  private chatTabOf(runId: string, sessionId?: string): PaneChat | undefined {
    return [...this.paneTabs, ...this.closed].find((tab): tab is PaneChat => tab.kind === 'chat' && (tab.recovery?.owner.runId ?? tab.runId) === runId &&
      (!sessionId || (tab.recovery?.owner.sessionId ?? tab.conversation?.sessionId ?? tab.sessionId ?? sessionId) === sessionId))
  }

  /** Off the row; what was on screen makes room for the chat under it, or the tab beside it. */
  private dropTab(tab: PaneChat | TerminalTab): void {
    const at = this.paneTabs.indexOf(tab)
    if (at < 0) return
    if (tab === this.chatTab) this.releaseDraft()
    this.paneTabs.splice(at, 1)
    if (tab.kind === 'terminal') {
      this.terminals.get(tab.id)?.destroy()
      this.terminals.delete(tab.id)
      if (this.terminal === tab.id) this.hideTerminal()
    } else {
      if (this.opening?.tab === tab) this.opening = null
      if (tab === this.chatTab) this.leaveChat()
      this.keepUnsent(tab)
      // The AI that was started to look at a past chat is needed only with its tab.
      if (!this.conversation) this.closeViewed()
    }
    this.fillScreen(at)
  }

  private keepUnsent(tab: PaneChat): void {
    // A live run still owns its queue, even while a whole pane is closed.
    const run = tab.runId === undefined ? undefined : this.manager?.getRun(tab.runId)
    if (run && LIVE.has(run.status)) {
      if (tab.blank && tab.conversation && !hasMessages(tab.conversation) && !tab.conversation.undelivered) {
        unsentChoices.set(tab.conversation, tab.blank)
      }
      tab.conversation = undefined
    }
    if (tab.resuming || tab.local?.submitted.length || tab.draft || tab.conversation?.queue.length) this.closed.add(tab)
  }

  /** Fill a gap with the neighboring tab or a fresh input. Do not retry a failed start. */
  private fillScreen(at = this.paneTabs.length, failed?: PaneChat): void {
    const next = failed ? undefined : (this.paneTabs[at] ?? this.paneTabs[at - 1])
    const isEmpty = this.contentEl.hasClass('is-chat') && !this.terminal && !this.conversation && !this.elsewhere
    if (!isEmpty || this.opening || this.onlyBot !== undefined) this.drawTabs()
    else if (next) void this.openPaneTab(next.id)
    else if (this.manager && !failed) this.newInput()
    else this.toList()
  }

  private forgetTabs(): void {
    for (const pane of this.terminals.values()) pane.destroy()
    this.terminals.clear()
    for (const tab of this.paneTabs) if (tab.kind === 'chat') this.keepUnsent(tab)
    this.rightTabs = undefined
    this.restoringTabs = undefined
    this.paneTabs = []
    this.opening = null
    this.hideTerminal()
  }

  private selectedTab(): string | undefined {
    if (!this.contentEl.hasClass('is-chat')) return undefined
    return this.terminal ?? this.chatTab?.id ?? ''
  }

  /** The tab the chat has, or a new one. */
  private tabOf(shown: Shown, conversation: ChatConversation): PaneChat {
    const runId = shown.kind === 'run' ? shown.runId : undefined
    const sessionId = conversation.sessionId ?? (shown.kind === 'past' ? shown.chat.sessionId : undefined)
    const isIt = (tab: PaneChat): boolean => !tab.recovery && ((runId !== undefined && tab.runId === runId) || (sessionId !== undefined && tab.host === conversation.host && (tab.sessionId ?? tab.conversation?.sessionId) === sessionId))
    let tab = [...this.paneTabs, ...this.closed].find((each): each is PaneChat => each.kind === 'chat' && isIt(each))
    tab ??= { kind: 'chat', id: runId ?? `${conversation.host}:${sessionId ?? ''}`, host: conversation.host, title: '' }
    if (!this.paneTabs.includes(tab)) this.paneTabs.push(tab)
    tab.isEnded = false
    this.closed.delete(tab)
    const origin = this.originOf(shown.kind === 'run' ? shown.record : undefined, conversation)
    if (!this.onlyBot && runId && !tab.blank && !hasMessages(conversation) && !conversation.undelivered) {
      const blank = unsentChoices.get(conversation)
      if (blank) tab.blank = { ...blank, project: origin.project, bot: origin.bot }
    }
    return Object.assign(tab, { runId, sessionId, origin, item: shown.kind === 'past' ? shown.chat.item : undefined })
  }

  /** A terminal is there while its shell runs, also one that ran on while Obsidian was closed. */
  private followTerminals(): void {
    if (this.onlyBot !== undefined) return
    const shells = (this.manager?.getRuns() ?? []).filter(({ host, mode }) => host === 'shell' && mode === 'terminal')
    const running = new Set(shells.filter(({ status }) => LIVE.has(status)).map(({ id }) => id))
    for (const tab of this.paneTabs.filter(({ kind, id }) => kind === 'terminal' && !running.has(id))) this.dropTab(tab)
    for (const id of running) if (!this.paneTabs.some((tab) => tab.id === id)) this.paneTabs.push({ kind: 'terminal', id })
    // What one that ended wrote is shown nowhere.
    for (const record of shells) {
      if (LIVE.has(record.status)) continue
      if (!record.viewClosed) notifyCutOff(record)
      this.manager?.releaseRun(record.id)
    }
  }

  private drawTabs(): void {
    this.rememberRightTabs()
    this.tabs?.render()
    this.drawPaneTabs()
  }

  private drawPaneTabs(): void {
    this.strip?.render(
      this.paneTabs.map((tab): PaneTab => (tab.kind === 'chat' ? this.drawnChat(tab) : this.drawnTerminal(tab))),
      this.selectedTab(),
    )
  }

  private drawnChat(tab: PaneChat): PaneTab {
    const conversation = tab === this.chatTab ? this.conversation : tab.runId !== undefined ? this.manager?.getConversation(tab.runId) : undefined
    const activity = tab.local ? 'idle' : conversation ? chatActivity(conversation) : 'idle'
    const live = tab.runId !== undefined && conversation && conversation.phase.kind !== 'ended'
    const state = activity !== 'idle' ? activity : tab.resuming ? 'working' : live ? 'idle' : 'none'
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
    const taken = new Set(this.paneTabs.map(({ id }) => manager.getRun(id)?.taskName))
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
    this.removeInitial()
    this.releaseDraft()
    this.cancelResend?.()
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
    const ids = this.paneTabs.filter(({ kind }) => kind === 'terminal').map(({ id }) => id)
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

  /** Puts the command in a terminal that is free, or a new one. They are only on the right. */
  async toTerminal(command: string): Promise<void> {
    if (this.onlyBot !== undefined) {
      await (await showAiChats(this.host.app))?.toTerminal(command)
      return
    }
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

  // --- the tabs of a Bot ---

  private showTabs(room: string): void {
    this.botCopies()
    const tabs = this.openTabs
    // A first visit can already have saved the new-chat placeholder.
    const empty = this.onlyBot?.currentBot && tabs?.ids.length === 1 && tabs.active === NEW_CHAT
    const last = tabs?.isUntouched || empty ? this.lastChatWith(room, (status) => LIVE.has(status) || status === 'interrupted') : undefined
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
  private chatIdOf(record: AiRunRecord | undefined, { host, sessionId }: Pick<PaneChat, 'host' | 'sessionId'>): string {
    return this.manager?.getChatThreads()?.find(host, sessionId)?.id ?? record?.id ?? NEW_CHAT
  }

  /** The run on this device that a chat goes on in, or was cut off in. */
  private runOf(id: string): AiRunRecord | undefined {
    if (id === NEW_CHAT) return undefined
    const runs = (this.manager?.getRuns() ?? []).filter((record) => {
      if (record.mode !== 'chat' || !(LIVE.has(record.status) || record.status === 'interrupted') || !this.ownsBotRun(record)) return false
      const conversation = this.manager?.getConversation(record.id)
      return conversation !== undefined && this.chatIdOf(record, conversation) === id
    })
    return runs.find(({ status }) => LIVE.has(status)) ?? runs[0]
  }

  private openTab(id: string): void {
    const start = this.resumingBot
    if (start?.saved && start.copy.owner.runId === id) {
      if (this.chatTab !== start.tab) this.showBotCopy(start.copy)
      return
    }
    const run = this.runOf(id)
    const copy = !run && this.botCopies().find(c => c.owner.runId === id)
    if (copy) this.showBotCopy(copy)
    else if (run) this.openRun(run.id)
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
    const manager = this.manager
    const past = await this.pastOf(id)
    const isWanted = (): boolean => this.openTabs?.active === id && !this.shown && this.manager === manager &&
      (!this.onlyBot?.currentBot || !!this.currentBotOwner())
    const allowed = () => !this.onlyBot?.currentBot ||
      (!!past && this.canReadBotHistory(manager?.getChatThreads()?.find(past.host, past.id), past.updatedAt))
    if (!isWanted()) return
    if (past && allowed()) await this.openPast(past, () => isWanted() && allowed())
    else if (this.manager?.getChatThreads()?.list().some((thread) => thread.id === id)) notifyGone()
    // Its file is gone, or nothing was ever sent in it. Without AI there is nothing to say about it.
    if (!isWanted() || !this.manager) return
    this.openTabs?.close(id)
    this.giveBack({ kind: 'chat', id, host: resolveDefaultAiHost(this.host.settings()), title: t('aiChat.newChat', 'New chat') }, this.drafts.get(id))
    this.drafts.delete(id)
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
    const bot = this.currentBot()
    const input = wasShown ? this.screen?.composer.draft : this.drafts.get(tab.id)
    const picture = wasShown && this.conversation ? this.pictureInBox.get(this.conversation) : input && pictureDrafts.get(input)
    const draft = picture && input?.text === picture.text ? undefined : input?.text
    const preview = wasShown && this.conversation && this.botPreviews.get(this.conversation)
    if (preview && draft && draft !== preview.draft && !this.unchangedPicture() &&
        (this.shownRecord()?.status === 'stopped' || 'unissued' in preview) &&
        (!bot || !this.manager?.saveStoppedDraft(bot, preview, draft))) return this.warnDiscard()
    if (record && this.onlyBot?.currentBot && record.status !== 'interrupted' &&
        (!bot || !this.manager?.closeBot(bot, record, draft))) return this.warnDiscard()
    const pending = this.resumingBot
    if (pending && !pending.copy.owner.sessionId && pending.copy.owner.runId === tab.id) {
      pending.stopped = true
      pending.tab.isEnded = true
      if (pending.runId) this.manager?.stopRun(pending.runId)
    }
    if (wasShown) this.leaveChat()
    this.openTabs?.close(tab.id)
    this.drafts.delete(tab.id)
    if (wasShown) this.openTab(this.openTabs?.active ?? NEW_CHAT)
    if (record) await this.endRun(record.id)
    this.tabs?.render()
  }

  private async choosePast(): Promise<void> {
    const { manager, onlyBot } = this
    const found = manager?.getSessionHistory()
    if (!found || !onlyBot) return
    const copies = this.botCopies()
    const threads = new Map((manager?.getChatThreads()?.list() ?? []).flatMap((thread) => (thread.bot === onlyBot.room ? [[threadKey(thread.host, thread.sessionId), thread]] : [])))
    await found.history.refresh()
    const { items } = await found.history.page({ folder: found.folder, only: new Set(threads.keys()), limit: Infinity })
    if (manager !== this.manager || (onlyBot.currentBot && !this.currentBotOwner())) return
    const readable = (item: AgentSessionListItem) => {
      const thread = threads.get(threadKey(item.host, item.id))
      return thread === manager?.getChatThreads()?.find(item.host, item.id) && this.canReadBotHistory(thread, item.updatedAt)
    }
    const choices = items.filter(readable).map((item) => ({ item, title: threads.get(threadKey(item.host, item.id))?.name || item.title,
      when: item.updatedAt > 0 ? dayAndTime(item.updatedAt) : '' }))
    const local = new Map<AgentSessionListItem, string>()
    for (const { owner, rows, draft } of copies) {
      const host = AI_TASK_HOSTS.find(h => h === owner.host)
      if (!host || choices.some(c => c.item.host === host && c.item.id === owner.sessionId)) continue
      const title = t('aiChat.held', 'Not sent') + ' · ' + (rows[0]?.text ?? draft ?? '').slice(0, 60)
      const item = { host, id: owner.sessionId ?? owner.runId, title, updatedAt: 0, archived: false, cwd: found.folder, path: '' }
      choices.push({ item, title, when: '' })
      local.set(item, owner.runId)
    }
    new PastChatsModal(this.host.app, choices, (item) => {
      const saved = local.get(item)
      if (saved && manager === this.manager && this.botCopies().some(c => c.owner.runId === saved)) return this.openTab(saved)
      const id = threads.get(threadKey(item.host, item.id))?.id
      if (id !== undefined && manager === this.manager && readable(item)) this.openTab(id)
    }).open()
  }

  /** What is being written stays with its tab: called while that is the active one. */
  private keepDraft(draft: ChatDraft | undefined): void {
    const id = this.openTabs?.active
    if (id === undefined || !this.screen) return
    if (draft && (draft.text.trim() !== '' || draft.attachments.length > 0)) this.drafts.set(id, draft)
    else this.drafts.delete(id)
  }

  private bringDraftBack(chat: ChatConversation): void {
    const { sessionId, isBlank } = chat
    const ids = new Set([this.openTabs?.active ?? NEW_CHAT])
    // What was in a chat that is gone is in the next new one.
    if (sessionId === undefined || isBlank) ids.add(NEW_CHAT)
    const stored = [...ids].map(id => this.drafts.get(id))
    const draft = joinDrafts(stored)
    const picture = stored.find(d => d && pictureDrafts.has(d))
    const row = picture && pictureDrafts.get(picture)
    if (row && chat.queue.some(d => bound(chat, d)?.id === row.id)) this.pictureInBox.set(chat, row)
    for (const id of ids) this.drafts.delete(id)
    if (!draft || !this.screen) return
    this.screen.composer.restore(draft)
    if (!this.isFollowing) this.screen.composer.focus()
  }

  private lastChatWith(room: string, isShown: (status: AiRunRecord['status']) => boolean): AiRunRecord | undefined {
    return (this.manager?.getRuns() ?? [])
      .filter((record) => {
        const conversation = record.mode === 'chat' && isShown(record.status) ? this.manager?.getConversation(record.id) : undefined
        // Of a run from before a restart only the store of the chats knows the Bot.
        return conversation !== undefined && this.originOf(record, conversation).bot === room && this.ownsBotRun(record)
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

  private removeInitial(): void {
    const tab = this.chatTab
    if (!tab?.initial || tab.local?.starting || joinDrafts([this.screen?.composer.draft])) return
    this.paneTabs = this.paneTabs.filter((each) => each !== tab)
    this.leaveChat()
  }

  private blankTab(id: string, host: AiTaskHost, origin: ChatOrigin = {}, selection?: ChatModelSelection): PaneChat & { local: LocalChat } {
    const local = localChat(host, selection ?? chatModelDefaults(this.host.settings(), host, this.manager?.getModelCatalog?.()))
    return {
      kind: 'chat', id, host, title: t('aiChat.newChat', 'New chat'), origin, local,
      record: { id, origin, host, mode: 'chat', taskPath: '', taskName: '', status: 'starting', events: [], startedAt: Date.now() },
    }
  }

  /** The number is only of this pane, and the text of another chat with it may still be on the device. */
  private isTaken(id: string): boolean {
    return [...openViews].some((view) => view.paneTabs.some((tab) => tab.id === id)) || this.draftOf(id) !== ''
  }

  private draftOf(id: string): string {
    try {
      return readDraft(this.host.app, id).text
    } catch {
      return ''
    }
  }

  private newInput(options?: NewChat): void {
    const { project, bot, pick, from } = options ?? {}
    const settings = this.host.settings()
    const host = options?.host ?? resolveDefaultAiHost(settings)
    const previous = from ?? this.chatTab
    const existing = !from && !pick?.newTab && [...this.paneTabs, ...this.closed].find((tab): tab is PaneChat & { local: LocalChat } =>
      tab.kind === 'chat' && !!tab.local && tab.host === host && tab.origin?.project === project && tab.origin?.bot === bot)
    let tab: PaneChat & { local: LocalChat }
    if (existing) {
      tab = existing
      if (this.closed.delete(tab)) this.paneTabs.push(tab)
      if (options) tab.initial = false
      if (pick) tab.local.setWantedSettings(pick.settings)
    } else {
      let id: string
      do id = 'new:' + host + ':' + String(++this.nextLocal)
      while (this.isTaken(id))
      tab = this.blankTab(id, host, { project, bot }, pick?.settings)
      tab.independent = pick?.newTab
      tab.initial = !options
      this.paneTabs.push(tab)
    }
    const occupied = !!pick && !!tab.draft
    const transfer = !occupied && previous && previous !== tab && (!existing || pick) && !pick?.newTab &&
      (from || (previous.local && !previous.local.submitted.length) || this.unsentRuns().some((run) => run.id === previous.runId))
    this.show({ kind: 'new', tab }, tab.local)
    if (!existing && tab === this.currentDraftTab()) tab.initialTab = this.surface?.begin?.(tab)
    const draft = !occupied && ((transfer && previous.draft) || options?.draft)
    if (transfer) {
      if (pick && previous.runId) tab.replaces = previous
      previous.draft = undefined
      this.dropTab(previous)
      this.forgetDraft(previous)
    }
    if (draft) this.screen?.composer.restore(draft)
    if (options) this.screen?.composer.focus()
  }

  private startInput(tab: PaneChat, draft?: ChatDraft): void {
    const local = tab.local
    if (!local || this.chatTab !== tab) return
    if (!local.starting && !getEnabledAiHosts(this.host.settings()).includes(tab.host)) {
      // Submit already cleared the composer. Keep the draft here until the person chooses an AI.
      if (draft) this.screen?.composer.restore(draft)
      if (draft || !tab.warnedDisabled) {
        tab.warnedDisabled = true
        this.screen?.composer.setOptions(this.composerOptions(local))
        new Notice(t('aiChat.chooseEnabledAgent', 'This AI is turned off. Choose an enabled AI.'))
      }
      return
    }
    tab.warnedDisabled = false
    if (draft) local.submitted.push(draft)
    if (local.starting || (local.attempted && !draft)) return
    local.attempted = true
    local.starting = true
    tab.initial = false
    this.rememberChoice(tab, local)
    this.openNew({ host: tab.host, ...tab.origin, starting: tab })
  }

  private finishInput(tab: PaneChat, manager: AiTaskManager, record?: AiRunRecord): boolean {
    const local = tab.local
    if (!local) return false
    local.starting = false
    const pane = this.paneOf(tab)
    const chat = record && manager.getConversation(record.id)
    if (!record || !chat || chat.phase.kind === 'ended' || pane.manager !== manager || !pane.paneTabs.includes(tab)) {
      if (record && !pane.chatTabOf(record.id)) manager.stopRun(record.id)
      pane.giveBack(tab, joinDrafts(local.submitted.splice(0)))
      return false
    }
    const previous = tab.replaces
    if (previous?.runId && pane.chatTab !== tab && !local.submitted.length && manager.getConversation(previous.runId)) {
      previous.draft = tab.draft
      pane.forgetDraft(tab)
      pane.paneTabs[pane.paneTabs.indexOf(tab)] = previous
      manager.stopRun(record.id)
      pane.drawTabs()
      return false
    }
    tab.replaces = undefined
    if (local.pendingSettings) chat.setWantedSettings(local.pendingSettings)
    tab.local = undefined
    tab.id = tab.runId = record.id
    tab.record = record
    tab.conversation = chat
    tab.sessionId = chat.sessionId
    if (!pane.onlyBot && pane === this && tab === pane.currentDraftTab() && !tab.origin?.bot) {
      const ticket = tab.initialTab?.bind(tab, record)
      if (ticket) tab.initialQueue = { ticket, drafts: new Map() }
    }
    tab.initialTab = undefined
    if (pane.chatTab === tab) pane.fill(tab, { kind: 'run', runId: record.id, record }, chat)
    for (const sent of local.submitted) pane.submitRight(tab, chat, sent)
    tab.title = titleOf(record.taskName, chat)
    pane.draw()
    pane.drawTabs()
    return true
  }

  /** A new chat of no task. One that nothing was sent to yet is opened again. */
  openNew({ host, draft, project, bot, send, from, pick, starting }: NewChat): void {
    const { manager } = this
    if (!manager) return
    const settings = this.host.settings()
    const ofBot = bot === undefined ? undefined : this.host.bots?.()?.host(bot)
    const wanted = host ?? ofBot ?? resolveDefaultAiHost(settings)
    const unsent = pick?.newTab || starting?.independent ? [] : this.unsentRuns()
    const waiting = !starting && !from && !pick?.newTab && this.paneTabs.find((tab): tab is PaneChat =>
      tab.kind === 'chat' && !!tab.local?.starting && tab.host === wanted && tab.origin?.project === project && tab.origin?.bot === bot)
    if (waiting && waiting.local) {
      this.show({ kind: 'new', tab: waiting }, waiting.local)
      if (send !== undefined) this.startInput(waiting, { text: send, attachments: [] })
      return
    }
    const same = starting || (from && !this.onlyBot) ? undefined : unsent.find((record) =>
      (this.onlyBot || record.status !== 'stopping') && (host === undefined || record.host === host) &&
      record.origin?.project === project && record.origin?.bot === bot)
    if (!this.onlyBot && !starting && send === undefined && !same) {
      this.newInput({ host: wanted, draft, project, bot, pick, from })
      return
    }
    // The chat on screen is left for another: what was being written goes along.
    const shownId = this.shown?.kind === 'run' ? this.shownRecord()?.id : undefined
    const left = from ?? this.chatTab
    const leaves = from !== undefined || (same?.id !== shownId && unsent.some(({ id }) => id === shownId)) ||
      (!!same && !!pick && !!left?.local && !left.local.submitted.length)
    const isLast = starting ? () => true : this.press({ tab: from, runId: same?.id })
    const open = (runId: string): boolean => {
      const selection = pick?.settings ?? (!same ? chatModelDefaults(settings, wanted, manager.getModelCatalog?.()) : undefined)
      if (selection) manager.getConversation(runId)?.setWantedSettings(selection)
      const occupied = !this.onlyBot && !!pick && !!this.chatTabOf(runId)?.draft
      this.openRun(runId)
      // It may have ended meanwhile: what was written stays where it is.
      if (this.shown?.kind !== 'run' || this.shown.runId !== runId) return false
      if (occupied) return true
      if (leaves && shownId !== undefined) this.drafts.delete(shownId)
      const written = leaves ? left?.draft : draft
      if (leaves && left) {
        left.draft = undefined
        this.saveDraft(left)
      }
      if (from) this.dropTab(from)
      if (written) this.screen?.composer.restore(written)
      this.screen?.composer.focus()
      return true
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
      if (starting) this.finishInput(starting, manager)
      isLast()
      return
    }
    manager.startAgentSession({ host: wanted, cwd: folder, name: '', prompt: send ?? '', extraArgs: defaultChatSessionArgs(wanted), project, bot }).then(
      (record) => {
        if (!isLast()) {
          // An empty chat that nobody sees is of no use. It may have been asked for twice.
          const isWanted = this.opening?.runId === record.id || this.chatTabOf(record.id)
          if (send === undefined && !isWanted) manager.stopRun(record.id)
          return
        }
        if (starting) {
          if (!this.finishInput(starting, manager, record)) return
        } else if (!open(record.id)) {
          this.fillScreen()
          return
        }
        // The other empty chat is of no use any more, unless something was sent in it since.
        const empty = new Set(this.unsentRuns().map(({ id }) => id))
        // Until the project's instructions arrive, its input has no run id yet.
        const panes = this.onlyBot ? [this] : [...openViews].filter((view) => !view.onlyBot && view.manager === manager)
        for (const { id, host, origin } of unsent) {
          if (panes.some((pane) => pane.paneTabs.some((tab) => tab.kind === 'chat' && tab.local?.starting && tab.host === host &&
            tab.origin?.project === origin?.project && tab.origin?.bot === origin?.bot))) continue
          const tab = this.chatTabOf(id)
          if ((starting && tab === this.chatTab) || tab?.draft || !empty.has(id) || isShownElsewhere(id, this) || isHalfWritten(id)) continue
          manager.stopRun(id)
          this.openTabs?.close(id)
          if (tab) this.dropTab(tab)
        }
        this.tabs?.render()
      },
      (error: unknown) => {
        isLast()
        notifyFailure(error)
        if (starting) this.finishInput(starting, manager)
        else this.fillScreen(undefined, from)
      },
    )
  }

  // --- the list ---

  private bindTaskQueue(tab: PaneChat, chat: ChatConversation, record: AiRunRecord): void {
    if (this.onlyBot || !record.taskPath || !record.taskId || record.sessionId || chat.sessionId || tab.sessionId ||
        tab !== this.currentDraftTab() || tab.record !== record || tab.conversation !== chat || tab.initialQueue ||
        tab.runId !== record.id || this.manager?.getRun(record.id) !== record ||
        this.manager.getConversation(record.id) !== chat || isShownElsewhere(record.id, this)) return
    const drafts = new Map<ChatDraft, string>()
    for (const draft of chat.queue) {
      const row = bound(chat, draft)
      if (!row || row.handed || row.evidence !== 'queued' || row.attempt !== 1) return
      drafts.set(draft, row.id)
    }
    // The manager checks and holds the task prompt. Only the follow-ups belong to this queue.
    const ticket = this.surface?.bindTask?.(tab, record)
    if (ticket) tab.initialQueue = { ticket, drafts, task: record }
  }

  private submitRight(tab: PaneChat, chat: ChatConversation, input: ChatDraft): void {
    const initial = tab.initialQueue
    if (!initial) return chat.send(input)
    const previous = new Set(chat.queue)
    const ids = new Set(chat.deliveries.map(r => r.id))
    chat.send(input)
    // send assigns an opaque ID and a new queued object synchronously. Never pair by text or index.
    const added = chat.queue.filter(q => !previous.has(q))
    const fresh = chat.deliveries.filter(r => !ids.has(r.id))
    const row = fresh.length === 1 && added.length === 1 ? bound(chat, added[0]) : undefined
    if (tab === this.currentDraftTab() && tab.initialQueue === initial && !chat.sessionId &&
        row && row === fresh[0] && row.attempt === 1 && !row.handed &&
        (row.evidence === 'queued' || (row.intent === 'stopped' && row.evidence === 'notDelivered'))) {
      initial.drafts.set(added[0], row.id)
    } else {
      initial.ticket.cancel()
      tab.initialQueue = undefined
    }
  }

  private holdInitial(tab: PaneChat, chat: ChatConversation, copy: Copy): (() => string) | undefined {
    const initial = tab.initialQueue
    if (!initial || chat.sessionId || tab.record?.sessionId || tab.sessionId || tab !== this.currentDraftTab() ||
        (initial.task ? initial.task !== tab.record : !copy.waiting.length) ||
        copy.waiting.length !== initial.drafts.size || chat.deliveries.length !== copy.waiting.length + (initial.task ? 1 : 0)) return
    const waiting = Object.freeze([...copy.waiting])
    // Stopping copies queue entries. Both objects must still identify the original delivery.
    const originals = new Map([...initial.drafts].map(([draft, id]) => [id, draft]))
    const ids = waiting.map(draft => {
      const row = bound(chat, draft)
      if (!row || row.attempt !== 1 || row.handed) return
      const original = originals.get(row.id)
      if (row.evidence === 'queued' && original === draft) return row.id
      if (row.intent === 'stopped' && row.evidence === 'notDelivered' && original && bound(chat, original) === row) return row.id
    })
    if (new Set(ids).size !== ids.length || ids.includes(undefined)) return
    const { ticket } = initial
    for (const [i, draft] of waiting.entries()) {
      const row = ticket.stage(draft, ids[i])
      if (!row || row.id !== ids[i]) {
        ticket.cancel()
        return
      }
    }
    tab.initialQueue = undefined
    const notes = copy.draft?.attachments.filter(({ kind }) => kind === 'note')
    const written = notes?.length ? { text: copy.draft?.text ?? '', attachments: notes, id: window.crypto.randomUUID() } : undefined
    const text = (!written && copy.draft?.text) || undefined
    return () => {
      try { return ticket.hold(waiting, text, written) } catch { return 'unsaved' }
    }
  }

  private readFailed = false

  private warnUnreadable(): void {
    if (!this.readFailed) new Notice(t('aiChat.unsent.readFailed', 'Could not read saved messages.'))
    this.readFailed = true
  }

  // Reload can leave the empty interrupted tab selected before the person opens its saved rows.
  private emptyInitialTab(tab: PaneChat, runId: string, host: string): boolean {
    const record = tab.record
    const chat = tab.conversation
    const draft = this.screen?.composer.draft
    return this.currentDraftTab() === tab && tab.runId === runId && tab.id === runId && tab.host === host &&
      !tab.sessionId && !tab.resuming && !tab.local && !tab.recovery && !tab.origin?.project && !tab.origin?.task &&
      !!record && record === this.manager?.getRun(runId) && record.status === 'interrupted' && record.host === host &&
      !record.sessionId && !record.taskPath && !record.taskId && !record.undelivered && !record.origin?.bot &&
      !record.origin?.project && !record.origin?.task && !isShownElsewhere(runId, this) &&
      !!chat && chat === this.manager.getConversation(runId) && chat === this.conversation && chat.host === host &&
      !chat.sessionId && chat.phase.kind === 'ended' && !chat.queue.length && !chat.undelivered &&
      !chat.deliveries.length && !hasMessages(chat) && !!draft && !draft.text && !draft.attachments.length &&
      !tab.draft?.text && !tab.draft?.attachments.length
  }

  private addInitialRows(rows: ActiveChat[], scope: ReturnType<CurrentChatScreen['scope']>): boolean {
    const surface = this.surface
    // What is being sent right now is not offered again.
    if (!surface?.pending || !surface.recover || this.onlyBot || this.currentDraftTab()?.sendingFirst) return true
    const enabled = getEnabledAiHosts(this.host.settings())
    const projects = new Set([undefined, ...this.host.projects().map(p => p.path), ...(surface.projects?.() ?? [])])
    const priorCount = rows.length
    for (const host of enabled) for (const project of projects) {
      const pending = surface.pending({ host, project })
      if (!pending) {
        // Do not offer a partial list of first messages after a failed read.
        rows.length = priorCount
        return false
      }
      for (const item of pending) {
        const { runId, tabId, revision } = item
        if (!tabId || !runId || rows.some(r => r.runId === runId) || this.chatTabOf(runId)?.unsaved) continue
        const title = (item.count ? t('aiChat.held', 'Not sent') : t('aiChat.unsent.draft', 'Draft')) + ' · ' + chatAgentName(host)
        rows.push({ ...this.placeOf({ project }, scope), runId, host, title, snippet: '', state: 'idle', startedAt: 0,
          recover: () => {
            if (this.surface !== surface || this.manager !== this.host.manager() || !openViews.has(this)) return
            const restored = this.chatTabOf(runId)
            if (restored && (project || !this.emptyInitialTab(restored, runId, host))) return
            // Deselect the visible editor without releasing the exact list item before recover.
            const visible = this.contentEl.hasClass('is-chat')
            // Beside the list another chat may have been opened since, which takes these entries back.
            this.releaseDraft()
            const now = surface.pending?.({ host, project })?.find(p => p.runId === runId && p.tabId === tabId && p.revision === revision)
            this.contentEl.removeClass('is-chat')
            const value = now && surface.recover?.(now)
            const owner = value?.owner
            if (!value || !owner || owner.runId !== runId || owner.tabId !== tabId || owner.host !== host ||
                (restored && (owner.taskPath || owner.taskId || owner.sessionId || !waitingFirst(value))) ||
                (!personalRows(value).length && !value.draft) || value.revision !== revision || owner.project !== project || owner.bot || owner.surface !== 'right') {
              if (visible) this.contentEl.addClass('is-chat')
              return
            }
            this.leaveChat(true)
            this.hideTerminal()
            const tab: PaneChat = restored ?? { kind: 'chat', id: runId, runId, host, title }
            tab.recovery = value
            tab.beforeFirst = true
            if (!restored) this.paneTabs.push(tab)
            this.chatTab = tab
            this.contentEl.addClass('is-chat')
            const body = this.chatEl.createDiv({ cls: 'ai-chat__bottom' })
            const reserved = !waitingFirst(value)
            if (reserved) body.createDiv({ text: t('aiChat.unsent.onHold', 'Delivery of one message is unconfirmed. Other messages are on hold.') })
            for (const row of personalRows(value)) {
              const line = body.createDiv({ cls: 'ai-chat__queued' })
              line.createSpan({ cls: 'ai-chat__queued-label', text: row.evidence === 'unknown' || row.unconfirmed ? t('aiChat.unsent.unconfirmed', 'Delivery unconfirmed') : t('aiChat.held', 'Not sent') })
              line.createSpan({ cls: 'ai-chat__queued-text', text: withNotes(row) })
              const send = textButton(line, row.unconfirmed ? t('aiChat.unsent.resend', 'Resend') : t('aiChat.sendNow', 'Send now'), () => void this.sendFirst(tab, value, row, send))
              const task = owner.taskPath !== undefined || owner.taskId !== undefined
              send.disabled = reserved || !surface.prepareFirst || !!owner.sessionId ||
                (task && (!surface.bindTask || !owner.taskPath || !owner.taskId)) ||
                (project && this.host.projectName(project) === undefined) || row.hasImage !== false
              if (row.hasImage !== false) line.createSpan({ text: t('aiChat.unsent.attachAgain', 'Attach the image again before sending.') })
            }
            ChatComposer.recoveredText(body, value.draft ?? '')
            this.drawTabs()
          },
        })
      }
    }
    return true
  }

  private async sendFirst(tab: PaneChat, value: Recovery, row: Row, button: HTMLButtonElement): Promise<void> {
    const surface = this.surface
    const { host, project } = value.owner
    const revision = value.revision
    const snapshot = JSON.stringify([value.owner, row])
    const valid = () => JSON.stringify([value.owner, row]) === snapshot &&
      this.surface === surface && this.currentDraftTab() === tab && tab.recovery === value &&
      this.chatEl.contains(button) && value.revision === revision && personalRows(value).includes(row) && tab.host === host &&
      getEnabledAiHosts(this.host.settings()).includes(tab.host) && (!project || this.host.projectName(project) !== undefined)
    if (!waitingFirst(value) || !surface?.prepareFirst || button.disabled || !valid()) return
    this.cancelResend?.()
    button.disabled = true
    let choice: ReturnType<NonNullable<DraftSurface['prepareFirst']>>
    try { choice = surface.prepareFirst(value, tab, row) } catch { choice = undefined }
    if (!choice) {
      new Notice(t('aiChat.unsent.destinationUnknown', 'Could not verify the destination. No message was sent.'))
      return
    }
    const cancel = () => {
      if (this.cancelResend !== cancel) return
      this.cancelResend = undefined
      choice.cancel()
      button.disabled = false
    }
    this.cancelResend = cancel
    try {
      if (!valid() || !(await showConfirmModal(this.host.app, {
        ...(row.unconfirmed ? { title: t('aiChat.unsent.unconfirmed', 'Delivery unconfirmed'), description: deliveryWarning(), confirmText: t('aiChat.unsent.resend', 'Resend') } :
          { title: t('aiChat.unsent.sendTitle', 'Send this message?'), confirmText: t('aiChat.send', 'Send') }),
        message: [host, project, value.owner.taskPath, row.text].filter(Boolean).join('\n'), cancelText: t('aiChat.cancel', 'Cancel'),
      })) || this.cancelResend !== cancel || !valid()) return
      this.cancelResend = undefined
      tab.sendingFirst = true
      this.chatEl.querySelectorAll<HTMLButtonElement>('.ai-chat__queued button').forEach(action => { action.disabled = true })
      button.closest('.ai-chat__queued')?.querySelector('.ai-chat__queued-label')?.setText(t('aiChat.unsent.unconfirmed', 'Delivery unconfirmed'))
      let closing = false
      if (plainFirst(value) && choice.cancelBeforeHandoff) {
        const finish = choice.cancelBeforeHandoff.bind(choice)
        let status: HTMLElement | undefined
        let canCancel = true
        const close = () => {
          if (!canCancel || tab.closeFirst !== close || !valid()) return
          canCancel = false
          closing = true
          let result: ReturnType<typeof finish>
          try { result = finish() } catch { result = 'unavailable' }
          if (!valid()) return
          if (result === 'saved') return this.dropTab(tab)
          status ??= (button.closest<HTMLElement>('.ai-chat__bottom') ?? this.chatEl).createDiv()
          if (result === 'unsaved') {
            canCancel = true
            status.setText(t('aiChat.unsent.cancelNotSaved', 'Not saved. Retry saving the cancellation before closing.'))
            textButton(status, t('aiChat.unsent.retrySaving', 'Retry saving'), close)
          } else {
            status.setText(t('aiChat.unsent.cancelUnknown', 'Could not confirm cancellation. Return to the list to check the saved messages.'))
          }
        }
        tab.closeFirst = close
      }
      try {
        await choice.send()
      } finally {
        if (!closing) {
          tab.sendingFirst = false
          tab.closeFirst = undefined
        }
      }
      if (!closing && valid()) this.showList()
    } catch {
      new Notice(t('aiChat.unsent.deliveryUnknownSaved', 'Could not verify delivery. Check your saved messages.'))
    } finally {
      cancel()
    }
  }

  private activeChats(): ActiveChat[] {
    const { manager } = this
    if (!manager) return []
    const scope = this.currentScreen.scope()
    const recovered: ActiveChat[] = []
    // The copies whose chat has something of its own to be read: its row is shown as well.
    const besideChat = new Set<string>()
    for (const tab of this.paneTabs) {
      if (tab.kind !== 'chat' || !tab.unsaved || tab.origin?.bot || this.onlyBot) continue
      const copy = tab.unsaved
      recovered.push({ ...this.placeOf(tab.origin ?? {}, scope), runId: 'unsaved:' + tab.id,
        host: tab.host, title: t('aiChat.unsent.notSavedTitle', 'Not saved · {title}', { title: tab.title }), state: 'idle', startedAt: tab.record?.startedAt ?? 0, snippet: '',
        recover: () => {
          if (this.manager === manager && this.host.manager() === manager && tab.unsaved === copy &&
              this.paneTabs.includes(tab)) this.showCopy(tab)
        },
      })
    }
    const port = this.closePort()
    let unreadable = false
    if (port) {
      let entries: readonly Recovery[] = []
      try { entries = port.chatRecoveries(true) } catch { unreadable = true }
      for (const item of entries) {
        const { owner, revision } = item
        const { runId, sessionId, project, taskPath } = owner
        const host = AI_TASK_HOSTS.find(name => name === owner.host)
        if (!host || owner.surface !== 'right' || owner.bot || recovered.some(r => r.runId === runId && r.sessionId === sessionId) ||
          this.paneTabs.some(tab => tab.kind === 'chat' && tab.unsaved && ((tab.runId === runId && (tab.unsaved.retry?.owner.sessionId ?? sessionId) === sessionId) ||
            (sessionId && tab.host === host && tab.unsaved.retry?.owner.sessionId === sessionId)))) continue
        if (entries.find(each => each.owner.runId === runId && each.owner.sessionId === sessionId) !== item) continue
        const personal = personalRows(item)
        if (!personal.length && !item.draft) continue
        const title = personal.some(r => r.evidence === 'unknown') ? t('aiChat.unsent.unconfirmed', 'Delivery unconfirmed') : personal.length ? t('aiChat.held', 'Not sent') : t('aiChat.unsent.draft', 'Draft')
        // A picture is not kept, so what waits with one goes out from the box of the chat alone.
        if (personal.some(row => row.hasImage && row.evidence !== 'unknown') || (sessionId && this.draftOf(threadKey(host, sessionId)).trim())) besideChat.add(runId + sessionId)
        recovered.push({
          ...this.placeOf({ project, task: taskPath }, scope), runId, sessionId, host, title, state: 'idle', snippet: '',
          startedAt: manager.getRun(runId)?.startedAt ?? 0,
          recover: () => {
            if (this.closePort() !== port || this.host.manager() !== manager) return
            const latest = this.currentCopy(item)
            if (!latest || latest.revision !== revision || !sameOwner(owner, latest.owner)) return
            const open = () => {
              let tab = this.paneTabs.find((each): each is PaneChat => each.kind === 'chat' && !!each.recovery && sameOwner(each.recovery.owner, latest.owner)) ?? this.chatTabOf(runId, sessionId)
              // What a chat at work was sent from is beside it, and so is what was left by ■ while its box is written in.
              if (tab && !tab.recovery && (this.liveRun(host, sessionId ?? '')?.id === runId || (latest.rows.some(row => row.intent === 'stopped') && isWritten(this.boxOf(tab))))) tab = undefined
              // After ■ an open tab still shows what waits; one closed with × has nothing to go back to, and its copy gets a tab.
              if (tab && !tab.recovery && manager.getRun(runId)?.status !== 'interrupted') {
                if (this.paneTabs.includes(tab)) return void this.openPaneTab(tab.id)
                tab = undefined
              }
              if (tab && !tab.recovery) {
                // It is opened through the tab of its run, which another one may be in front of.
                if (this.currentDraftTab() !== tab) this.openRun(runId)
                void this.openInterruptedCopy(tab, latest).catch(notifyFailure)
                return
              }
              if (tab) tab.recovery = latest
              if (!tab) {
                tab = { kind: 'chat', id: sessionId && [...this.paneTabs, ...this.closed].some(each => each.id === runId) ? threadKey(host, sessionId) : runId, runId, host, title, recovery: latest }
                this.paneTabs.push(tab)
              }
              this.showCopy(tab, 'list')
            }
            if (!latest.blank || !port.copyWithoutNumber) return open()
            // An open tab keeps what is in its box, and only the row with the number leads back to that.
            const box = threadKey(host, sessionId ?? '')
            const written = [...openViews].flatMap(view => view.paneTabs.flatMap(tab => tab.kind === 'chat' && !tab.recovery && tab.saved?.id === box ? [view.writtenIn(tab)?.text] : []))
            if (written.some(Boolean)) return open()
            const isOpen = written.length > 0
            const isLast = this.press()
            port.copyWithoutNumber(latest, isOpen ? undefined : box).then(id => {
              this.list?.render()
              if (!isLast()) return
              if (!id) return open()
              const again: ActiveChat[] = []
              this.addInitialRows(again, scope)
              again.find(r => r.runId === id)?.recover?.()
            }).catch(notifyFailure)
          },
        })
      }
    }
    if (!this.addInitialRows(recovered, scope) || unreadable) this.warnUnreadable()
    else this.readFailed = false
    return manager
      .getRuns()
      .filter((record) => record.mode === 'chat' && !closedHere.has(record) && !recovered.some(item => item.runId === record.id && (record.sessionId ?? item.sessionId) === item.sessionId) && (LIVE.has(record.status) || record.status === 'interrupted'))
      .flatMap((record): ActiveChat[] => {
        const conversation = manager.getConversation(record.id)
        if (!conversation || record.host === 'shell' || !hasMessages(conversation)) return []
        const origin = this.originOf(record, conversation)
        const thread = manager.getChatThreads()?.find(conversation.host, conversation.sessionId)
        if (thread && recovered.some(item => item.runId === thread.id && item.sessionId === thread.sessionId) && manager.liveRunOf(thread.id, thread.sessionId) === record) return []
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
            select: () => {
              if (manager !== this.manager || manager !== this.host.manager() ||
                  manager.getRun(record.id) !== record || manager.getConversation(record.id) !== conversation ||
                  thread !== manager.getChatThreads()?.find(conversation.host, conversation.sessionId)) return
              this.openRun(record.id)
              const tab = this.currentDraftTab()
              if (tab && tab.record === record && tab.origin === origin && !tab.recovery &&
                  manager.getChatThreads()?.find(tab.host, tab.sessionId) === origin) this.selectDraft(tab, record)
            },
          },
        ]
      })
      .concat(recovered.map(row => (besideChat.has(row.runId + row.sessionId) ? { ...row, sessionId: undefined } : row)))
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
      // Those with a Bot are listed on the device they are on.
      .filter(({ id, bot }) => bot === undefined && !own.has(id))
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
    return { sessionId: this.shown?.kind === 'past' ? this.shown.chat.sessionId : undefined }
  }

  private unsentRuns(): AiRunRecord[] {
    const { manager } = this
    return (manager?.getRuns() ?? []).filter((record) => {
      if (record.mode !== 'chat' || record.taskPath !== '' || !LIVE.has(record.status)) return false
      if (this.onlyBot && this.resumingBot?.runId === record.id) return false
      const conversation = manager?.getConversation(record.id)
      return conversation !== undefined && !hasMessages(conversation) && this.ownsBotRun(record)
    })
  }

  /** False when it is gone; it is not opened either when something else was pressed meanwhile. */
  private async openPast(item: AgentSessionListItem, isLast = this.press(), tab?: PaneChat): Promise<boolean> {
    const { manager } = this
    const retained = this.paneTabs.find((t): t is PaneChat => t.kind === 'chat' && !!t.unsaved &&
      t.host === item.host && t.sessionId === item.id)
    if (retained && isLast()) {
      this.showCopy(retained)
      return true
    }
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
    const live = this.liveRun(item.host, item.id)
    if (live) {
      this.openRun(live.id)
      return true
    }
    const title = manager.getChatThreads()?.find(item.host, item.id)?.name || item.title
    const chat: PastChat = { host: item.host, sessionId: item.id, cwd: item.cwd, title, item }
    if (tab && !past?.items) {
      let local = tab.conversation ?? localChat(item.host, undefined, item.id)
      const opening = openingMessages.get(local)
      if (!this.onlyBot && opening?.returned && local.items.includes(opening.item)) {
        // Keep the stopped run's queue on the tab. Only its provisional line went back to the input.
        const history = local.items.filter((line) => line !== opening.item)
        local = localChat(item.host, undefined, item.id)
        local.showItems(history)
      }
      this.show({ kind: 'past', chat }, local)
      if (this.screen && !local.items.length) {
        const start = this.screen.messages.startEl
        start.empty()
        textButton(start, t('aiChat.back', 'Back to the list'), () => this.showList('all'))
      }
      return true
    }
    const conversation = manager.viewConversation(chat, past)
    this.viewed = conversation
    this.show({ kind: 'past', chat }, conversation)
    return true
  }

  private liveRun(host: AiTaskHost, sessionId: string): AiRunRecord | undefined {
    return this.manager?.getRuns().find((run) => {
      const conversation = run.mode === 'chat' && LIVE.has(run.status) && run.host === host ? this.manager?.getConversation(run.id) : undefined
      return conversation?.sessionId === sessionId && conversation.phase.kind !== 'ended'
    })
  }

  private closePort(): ClosePort | undefined {
    const manager: Partial<ClosePort> | undefined = this.manager
    if (manager?.prepareChatClose && manager.chatRecoveries && manager.chatRecovery) return manager as ClosePort
    return undefined
  }

  private currentCopy(item: Recovery): Recovery | undefined | null {
    try {
      const latest = this.closePort()?.chatRecovery(item.owner.runId, item.owner.sessionId, true)
      return latest && sameOwner(latest.owner, item.owner) && latest.revision === item.revision ? latest : undefined
    } catch {
      this.warnUnreadable()
      return null
    }
  }

  // Reload can restore the interrupted run's ordinary tab before its saved rows are selected.
  private async openInterruptedCopy(tab: PaneChat, item: Recovery): Promise<void> {
    const { host, sessionId, runId } = item.owner
    const manager = this.manager
    const record = tab.record
    const screen = this.screen
    const thread = tab.origin
    if (!manager || !record || !thread || !sessionId || !screen) return
    const available = () => {
      const draft = screen.composer.draft
      return this.manager === manager && this.screen === screen && this.currentDraftTab() === tab &&
        tab.id === runId && tab.runId === runId && tab.host === host && tab.sessionId === sessionId &&
        tab.record === record && manager.getRun(runId) === record && record.status === 'interrupted' &&
        tab.origin === thread && manager.getChatThreads()?.find(host, sessionId) === thread &&
        tab.conversation === manager.getConversation(runId) && tab.conversation?.queue.length === 0 &&
        !tab.recovery && !tab.resuming && !tab.local && !this.selectedGrant &&
        !tab.draft && !this.drafts.has(runId) && !draft.text && !draft.attachments.length
    }
    if (!available()) return
    const current = this.press({ tab })
    const target = await this.closePort()?.checkRecoveryTarget?.(item)
    const isOnlyRead = !target && item.blank && await this.closePort()?.isUnlisted?.(item)
    if (!current() || !(target || isOnlyRead) || !available() || !this.currentCopy(item)) return
    if (target) this.copyTargets.set(tab, { thread, path: target.path, cwd: target.cwd })
    tab.recovery = item
    this.showCopy(tab, 'list')
  }

  // Keep the first verified destination for the life of this tab, including after a redraw.
  private async copyTarget(tab: PaneChat, item: Recovery, ...drawn: [selected?: boolean | 'list', redraw?: boolean]): Promise<AgentSessionListItem | undefined> {
    const manager = this.manager
    const body = this.copyScreen
    const { host, sessionId, runId } = item.owner
    const thread = manager?.getChatThreads()?.find(host, sessionId)
    const previous = this.copyTargets.get(tab)
    const current = () => this.copyScreen === body && this.currentDraftTab() === tab &&
      this.host.manager() === manager && this.manager === manager && tab.recovery === item
    if (!body || !manager || !current()) return
    let target: AgentSessionListItem | undefined
    try {
      target = await this.closePort()?.checkRecoveryTarget?.(item)
    } catch { /* An unreadable history cannot authorize disclosure. */ }
    if (!current()) return
    // Its AI may have got a message of the copy meanwhile: that is another copy now, and no reason to leave it.
    if (!target && this.currentCopy(item) === undefined) return this.refreshCopy(tab, ...drawn)
    if (!target || !target.path || !target.cwd || target.host !== host || target.id !== sessionId ||
        !thread || thread.id !== runId || manager.getChatThreads()?.find(host, sessionId) !== thread ||
        (previous && (previous.thread !== thread || previous.path !== target.path || previous.cwd !== target.cwd))) {
      this.leaveChat()
      this.toList()
      new Notice(t('aiChat.unsent.chatUnknown', 'Could not verify this conversation. Your local copy was kept.'))
      return
    }
    this.copyTargets.set(tab, { thread, path: target.path, cwd: target.cwd })
    return target
  }

  private async resumeCopy(tab: PaneChat, item: Recovery, button: HTMLButtonElement, ask?: string): Promise<void> {
    const manager = this.manager
    const { runId, host, project, sessionId, taskPath, taskId } = item.owner
    if (!manager || !sessionId || tab.host !== host || item.owner.surface !== 'right' || item.owner.bot ||
        button.disabled || this.returning || this.liveRun(tab.host, sessionId)) return
    const thread = manager.getChatThreads()?.find(host, sessionId)
    if (!thread || thread.id !== runId || thread.task !== taskPath || thread.project !== project || thread.bot) return
    const pending = {}
    this.returning = pending
    const current = () => this.returning === pending && manager === this.host.manager() && manager === this.manager &&
      tab === this.chatTab && this.paneTabs.includes(tab) && this.chatEl.contains(button) && this.contentEl.hasClass('is-chat') &&
      manager.getChatThreads()?.find(host, sessionId) === thread && !!this.currentCopy(item)
    button.disabled = true
    try {
      if (!current()) return
      const prior = await this.copyTarget(tab, item)
      if (!prior || !current() || this.liveRun(tab.host, sessionId)) {
        if (this.returning !== pending && this.currentDraftTab() === tab && tab.recovery !== item) new Notice(t('aiChat.unsent.resumeFailed', 'Could not resume this conversation. No message was sent.'))
        return
      }
      const chat = { host: tab.host, sessionId, taskPath, record: { id: runId, taskId },
        title: thread.name, cwd: prior.cwd, item: prior }
      // Starting the same session is separate from handing over any draft.
      const started = taskPath ? await this.host.resumeTask(chat) : await this.resumeAlone(chat)
      if (started && manager === this.host.manager() && this.liveRun(tab.host, sessionId)?.id === started) {
        // A task may be on screen itself by now. What waits stays in the copy, to be chosen.
        if (ask) manager.getConversation(started)?.send({ text: ask, attachments: [] })
        if (current()) this.showCopy(tab, true)
      }
    } catch (error) {
      notifyFailure(error)
    } finally {
      if (this.returning === pending) {
        this.returning = undefined
        button.disabled = false
        new Notice(t('aiChat.unsent.resumeFailed', 'Could not resume this conversation. No message was sent.'))
      }
    }
  }

  private showCopy(tab: PaneChat, selected: boolean | 'list' = false, redraw = false): void {
    void this.renderCopy(tab, selected, redraw).catch(notifyFailure)
  }

  private async renderCopy(tab: PaneChat, selected: boolean | 'list', redraw: boolean): Promise<void> {
    const keep = redraw && tab === this.currentDraftTab() && !!this.selectedGrant?.()
    // A failed first write stays on the same tab. Releasing the surface revokes its one retry.
    const retryFirst = !!tab.unsaved?.retry?.initial && this.chatTab === tab && !this.selectedGrant
    if (!keep && !retryFirst) this.releaseDraft()
    const item = tab.recovery && this.currentCopy(tab.recovery)
    if (item === null) return
    if (!item && !tab.unsaved) return this.dropTab(tab)
    this.opening = null
    if (keep) {
      this.cancelCopyEdit?.()
      this.stopWatchingCopy?.()
      this.chatEl.empty()
    } else this.leaveChat(retryFirst)
    this.hideTerminal()
    this.chatTab = tab
    this.contentEl.addClass('is-chat')
    const body = this.chatEl.createDiv({ cls: 'ai-chat__bottom' })
    if (tab.unsaved) {
      body.createDiv({ text: t('aiChat.unsent.notSaved', 'Not saved. Copy your text before leaving this pane.') })
      const { images, retry } = tab.unsaved
      if (images) body.createDiv({ text: t('aiChat.unsent.imagesNotKept', 'Images are not saved. Attach them again before sending.') })
      if (retry) {
        const save = textButton(body, t('aiChat.unsent.retrySaving', 'Retry saving'), () => {
          if (save.disabled || !this.chatEl.contains(save) || this.chatTab !== tab ||
              !this.contentEl.hasClass('is-chat') || this.host.manager() !== this.manager ||
              this.closePort() !== retry.port || tab.unsaved?.retry !== retry) return
          save.disabled = true
          const isSaved = this.saveAgain(tab)
          if (isSaved) this.dropSaved(tab)
          else if (isSaved === false) {
            save.disabled = false
            new Notice(t('aiChat.unsent.notSaved', 'Not saved. Copy your text before leaving this pane.'))
          }
        })
      }
      for (const line of tab.unsaved.rows) {
        const row = body.createDiv({ cls: 'ai-chat__queued' })
        row.createSpan({ cls: 'ai-chat__queued-label', text: line.unknown ? t('aiChat.unsent.unconfirmed', 'Delivery unconfirmed') : t('aiChat.held', 'Not sent') })
        row.createSpan({ cls: 'ai-chat__queued-text', text: line.text })
        if (line.unknown) row.createDiv({ text: t('aiChat.unsent.mayDuplicate', 'Resending may create a duplicate.') })
      }
    }
    let editRun: AiRunRecord | undefined
    if (item) {
      tab.recovery = item
      this.copyScreen = body
      if (selected) {
        for (const view of openViews) {
          if (view === this || view.manager !== this.manager || view.chatTab?.recovery?.owner.runId !== item.owner.runId ||
              view.chatTab.recovery.owner.sessionId !== item.owner.sessionId) continue
          view.cancelResend?.()
          view.discardButton?.remove()
          view.cancelCopyEdit?.()
          view.copyScreen = undefined
        }
      }
      // Its AI may never have had the chat. What waits is read all the same, and goes nowhere until that is known.
      const isOnlyRead = item.blank && !this.liveRun(tab.host, item.owner.sessionId ?? '') && await this.closePort()?.isUnlisted?.(item).catch(() => true)
      if (isOnlyRead) new Notice(t('aiChat.unsent.chatUnknown', 'Could not verify this conversation. Your local copy was kept.'))
      if ((!isOnlyRead && !await this.copyTarget(tab, item, selected, redraw)) || this.copyScreen !== body || this.currentDraftTab() !== tab ||
          tab.recovery !== item || (keep && !this.selectedGrant?.())) return
      const session = item.owner.sessionId
      const live = session && this.liveRun(tab.host, session)
      const target = live && this.manager?.getConversation(live.id)
      const thread = session && this.manager?.getChatThreads()?.find(tab.host, session)
      // The chat takes nothing until its AI has opened it.
      const isOpening = () => !!target && target.phase.kind === 'opening'
      const waitingForChat: HTMLButtonElement[] = []
      let authorized = keep || !this.requiresGrant()
      if (live && target && thread && thread.id === item.owner.runId && thread.task === item.owner.taskPath &&
          thread.project === item.owner.project && !thread.bot && live.sessionId === session && target.sessionId === session) {
        if (selected && this.surface && this.manager?.liveRunOf(item.owner.runId, session) === live) {
          Object.assign(tab, { runId: live.id, record: live, sessionId: session, conversation: target, origin: thread })
          authorized = this.selectDraft(tab, live)
          if (!authorized) notifyNoGrant()
          if (authorized && selected === 'list' && item.draft) editRun = live
        }
        this.stopWatchingCopy = target.onChange(() => window.queueMicrotask(() => {
          if (!isOpening()) for (const send of waitingForChat.splice(0)) send.disabled = false
          if (!this.cancelResend && this.currentDraftTab() === tab && tab.recovery === item) this.refreshCopy(tab)
        }))
      }
      const personal = personalRows(item)
      if (session && !live && (personal.length || (item.draft && this.surface?.openRecoveryDraft))) {
        const resume = textButton(body, t('aiChat.unsent.resume', 'Resume conversation'), () => void this.resumeCopy(tab, item, resume))
        const ask = t('aiChat.interrupted.ask', 'Continue')
        if (!isOnlyRead) {
          const goOn = textButton(body, ask, () => void this.resumeCopy(tab, item, goOn, ask))
        }
      }
      if (personal.length && !this.closePort()?.prepareChatRecoveryResend) {
        body.createDiv({ text: t('aiChat.unsent.resendUnavailable', 'Resend is unavailable. Your saved messages are still here.') })
      }
      for (const message of personal) {
        const unknown = message.evidence === 'unknown'
        const row = body.createDiv({ cls: 'ai-chat__queued' })
        row.createSpan({ cls: 'ai-chat__queued-label', text: unknown ? t('aiChat.unsent.unconfirmed', 'Delivery unconfirmed') : t('aiChat.held', 'Not sent') })
        row.createSpan({ cls: 'ai-chat__queued-text', text: withNotes(message) })
        const send = textButton(row, unknown ? t('aiChat.unsent.resend', 'Resend') : t('aiChat.sendNow', 'Send now'), () => {
          if (send.disabled || !this.chatEl.contains(send) || !this.contentEl.hasClass('is-chat')) return
          send.disabled = true
          void this.resendCopy(tab, item, message, send)
        })
        const imageFree = message.hasImage === false || (message.hasImage === undefined && this.noImages.get(item.owner.runId)?.get(message.id) === message.attempt)
        if (!imageFree) row.createSpan({ text: t('aiChat.unsent.attachmentsUnknown', 'Attachments cannot be verified. Review before sending.') })
        if (unknown && session) {
          iconButton(row, 'x', t('aiChat.remove', 'Remove'), () => {
            if (this.cancelResend || this.currentDraftTab() !== tab || tab.recovery !== item) return
            if (!this.closePort()?.removeUnconfirmed?.(item.owner.runId, message.id)) this.warnDiscard()
            else this.showCopiesAgain(item)
          })
        }
        if (message.intent === 'unverified') row.createSpan({ text: t('aiChat.unsent.lastUnknown', 'The last attempt could not be verified. Resend is unavailable.') })
        send.disabled = message.intent === 'unverified' || !authorized || !live || !imageFree || !this.closePort()?.prepareChatRecoveryResend
        if (!send.disabled && isOpening()) { send.disabled = true; waitingForChat.push(send) }
      }
    }
    ChatComposer.recoveredText(body, item?.draft ?? tab.unsaved?.draft?.text ?? '')
    if (item && editRun) void this.editCopy(tab, item, editRun, body).catch(notifyFailure)
    const session = item?.owner.sessionId
    if (item && selected && session && personalRows(item).length === item.rows.length &&
        !this.liveRun(tab.host, session) && this.closePort()?.discardChatRecovery) {
      const snapshot = JSON.stringify(item)
      const discard = textButton(body, t('aiChat.unsent.discard', 'Discard local copy'), () => void this.discardCopy(tab, item, snapshot, discard))
      this.discardButton = discard
    }
    this.drawTabs()
    this.list?.render()
  }

  private hasCompetingInput(item: Recovery, record: AiRunRecord): boolean {
    for (const view of openViews) {
      if (view.manager !== this.manager || view.onlyBot) continue
      for (const tab of [...view.paneTabs, ...view.closed]) {
        if (tab.kind !== 'chat' || tab.host !== record.host || (tab.runId !== record.id &&
            tab.runId !== item.owner.runId && tab.sessionId !== item.owner.sessionId)) continue
        const writing = tab === view.chatTab ? view.screen?.composer.draft : undefined
        if (tab.draft || tab.resuming || tab.unsaved || writing?.text || writing?.attachments.length) return true
      }
    }
    return false
  }

  private async editCopy(tab: PaneChat, item: Recovery, record: AiRunRecord, body: HTMLElement): Promise<void> {
    const surface = this.surface
    const input = body.querySelector<HTMLTextAreaElement>('.ai-chat__input')
    const selection = this.selectedGrant
    const manager = this.manager
    const chat = tab.conversation
    if (!surface?.openRecoveryDraft || !input || !selection || !manager || !chat || !item.draft) return
    const owns = () => this.copyScreen === body && this.currentDraftTab() === tab && this.surface === surface &&
      this.selectedGrant === selection && this.manager === manager && this.chatEl.contains(input) &&
      tab.recovery === item && tab.record === record && tab.runId === record.id && tab.conversation === chat &&
      manager.getRun(record.id) === record && manager.getConversation(record.id) === chat &&
      manager.liveRunOf(item.owner.runId, item.owner.sessionId) === record && !this.hasCompetingInput(item, record)
    if (!owns()) return
    const edit = await surface.openRecoveryDraft(item, tab, record, owns)
    if (!edit) return
    if (!owns() || edit.read() !== item.draft || input.value !== item.draft) return edit.cancel()
    const send = textButton(body, t('aiChat.unsent.sendDraft', 'Send draft'), () => void submit().catch(notifyFailure))
    let saving = false
    let generation = 0
    const cancel = () => {
      edit.cancel()
      input.readOnly = true
      send.disabled = true
      input.removeEventListener('input', changed)
      if (this.cancelCopyEdit === cancel) this.cancelCopyEdit = undefined
    }
    const current = () => this.cancelCopyEdit === cancel && owns() && edit.read() === item.draft
    const save = async () => {
      saving = true
      send.disabled = true
      try {
        while (input.value.trim() && input.value !== item.draft) {
          const text = input.value
          if (!current() || !await edit.save(text) || !owns() || edit.read() !== text) return
          const saved = this.closePort()?.chatRecovery(item.owner.runId, item.owner.sessionId)
          if (!saved || !sameOwner(item.owner, saved.owner) || saved.draft !== text ||
              saved.draftHadAttachments !== item.draftHadAttachments ||
              JSON.stringify(saved.rows) !== JSON.stringify(item.rows)) return
          item.revision = saved.revision
          item.draft = text
          this.list?.render()
        }
      } finally {
        saving = false
        if (owns() && input.value.trim() && (!current() || input.value !== item.draft)) {
          cancel()
          new Notice(t('aiChat.unsent.draftNotSaved', 'Draft not saved. Copy your text before leaving this pane.'))
        } else send.disabled = !input.value.trim() || !current() || !!this.cancelResend
      }
    }
    const changed = () => {
      generation++
      if (input.readOnly) return cancel()
      if (!saving) void save().catch(notifyFailure)
    }
    const submit = async () => {
      if (send.disabled || saving || this.cancelResend || !current()) return
      const text = input.value
      const version = item.revision
      const pressed = generation
      const valid = () => this.cancelResend === stop && generation === pressed && item.revision === version &&
        input.value === text && item.draft === text && current()
      const stop = () => {
        if (this.cancelResend === stop) this.cancelResend = undefined
        cancel()
      }
      if (!text.trim() || text !== item.draft) return
      this.cancelResend = stop
      send.disabled = true
      try {
        const confirm = item.draftHadAttachments !== false
        if (confirm && !await showConfirmModal(this.host.app, {
          title: t('aiChat.unsent.textOnlyTitle', 'Send text only?'), message: text,
          description: t('aiChat.unsent.textOnlyBody', 'Saved drafts cannot restore attachments. Only the text above will be sent.'),
          confirmText: t('aiChat.unsent.textOnly', 'Send text only'), cancelText: t('aiChat.cancel', 'Cancel'),
        })) return
        if (!valid() || !await this.copyTarget(tab, item) || !valid()) return
        input.readOnly = true
        this.handing = tab
        const handed = await edit.send(text, confirm).finally(() => { if (this.handing === tab) this.handing = undefined })
        if (!owns()) return this.refreshCopy(tab)
        if (handed) this.refreshCopy(tab)
        else {
          const retained = this.currentCopy(item)
          this.list?.render()
          new Notice(retained ? t('aiChat.unsent.draftKept', 'Draft kept. Select it again to retry.') : t('aiChat.unsent.checkCopy', 'Check the saved copy before trying again.'))
        }
      } finally { stop() }
    }
    this.cancelCopyEdit = cancel
    input.readOnly = false
    input.addEventListener('input', changed)
  }

  /** After something of a copy was removed: a copy with nothing left has no tab. */
  private showCopiesAgain(item: Recovery): void {
    for (const view of openViews) {
      if (view.manager !== this.manager || view.onlyBot) continue
      const tab = view.chatTabOf(item.owner.runId, item.owner.sessionId)
      if (tab?.recovery && sameOwner(tab.recovery.owner, item.owner)) {
        const left = view.closePort()?.chatRecovery(item.owner.runId, item.owner.sessionId)
        if (!left || view.selectedGrant) view.refreshCopy(tab)
        else {
          tab.recovery = left
          if (view.currentDraftTab() === tab) view.showCopy(tab)
        }
      }
      view.list?.render()
    }
  }

  private async discardCopy(tab: PaneChat, item: Recovery, snapshot: string, button: HTMLButtonElement): Promise<void> {
    const port = this.closePort()
    const { runId, host, sessionId, taskPath, project } = item.owner
    if (!port || !sessionId || item.owner.surface !== 'right' || item.owner.bot || button.disabled || this.cancelResend ||
        personalRows(item).length !== item.rows.length) return
    const current = () => {
      if (this.currentDraftTab() !== tab || tab.beforeFirst || tab.recovery !== item || tab.host !== host ||
          this.returning || this.closePort() !== port || this.liveRun(tab.host, sessionId) ||
          !this.chatEl.contains(button) || JSON.stringify(item) !== snapshot) return false
      const copies = port.chatRecoveries().filter(copy => copy.owner.runId === runId && copy.owner.sessionId === sessionId)
      return copies.length === 1 && JSON.stringify(copies[0]) === snapshot && JSON.stringify(this.currentCopy(item)) === snapshot
    }
    const cancel = () => {
      if (this.cancelResend !== cancel) return
      this.cancelResend = undefined
      button.disabled = false
    }
    button.disabled = true
    this.cancelResend = cancel
    try {
      if (!current() || !await this.copyTarget(tab, item) || this.cancelResend !== cancel || !current()) return this.warnDiscard()
      const contents = item.rows.map((row, i) => t('aiChat.unsent.message', 'Message {number}', { number: i + 1 }) + '\n' + row.text)
      if (item.draft) contents.push(t('aiChat.unsent.draft', 'Draft') + '\n' + item.draft)
      const confirmed = await showConfirmModal(this.host.app, {
        title: t('aiChat.unsent.discardTitle', 'Discard this local copy?'),
        message: [[host, project, taskPath].filter(Boolean).join(' · '), ...contents].join('\n\n'),
        description: t('aiChat.unsent.discardBody', 'Only the messages and draft shown above will be removed from this device. Other local copies and chat history will be kept.'),
        confirmText: t('aiChat.unsent.discardConfirm', 'Discard'), cancelText: t('aiChat.cancel', 'Cancel'), destructive: true,
      })
      if (!confirmed || this.cancelResend !== cancel) return
      if (!await this.copyTarget(tab, item) || this.cancelResend !== cancel || !current() ||
          !port.discardChatRecovery(runId, item.revision, sessionId)) return this.warnDiscard()
      this.showCopiesAgain(item)
    } catch {
      this.warnDiscard()
    } finally {
      cancel()
    }
  }

  private warnDiscard(): void {
    new Notice(t('aiChat.unsent.discardUnknown', 'Could not verify the discard. Check the saved copy in the list.'))
  }

  private async resendCopy(tab: PaneChat, item: Recovery, row: Row, button: HTMLButtonElement): Promise<void> {
    this.cancelResend?.()
    const port = this.closePort()
    if (!port?.prepareChatRecoveryResend) return
    const matches = (copy?: Recovery) => {
      if (!copy || copy.revision !== item.revision || !sameOwner(copy.owner, item.owner)) return false
      const rows = personalRows(copy).filter(r => r.id === row.id)
      const target = rows[0]
      return rows.length === 1 && target.hasImage === row.hasImage && target.attempt === row.attempt && target.intent === row.intent &&
        target.evidence === row.evidence && target.text === row.text
    }
    const selected = () => this.chatTab === tab && this.chatEl.contains(button) &&
      this.contentEl.hasClass('is-chat') && this.host.manager() === this.manager && this.closePort() === port &&
      (!this.requiresGrant() || this.selectedGrant?.()) && this.paneTabs.includes(tab) &&
      tab.recovery === item && matches(tab.recovery)
    const current = () => {
      if (!selected()) return false
      // A retained in-memory copy alone cannot authorize a send after a failed read.
      const saved = port.chatRecoveries().filter(r => r.owner.runId === item.owner.runId && r.owner.sessionId === item.owner.sessionId)
      return saved.length === 1 && matches(saved[0]) && matches(port.chatRecovery(item.owner.runId, item.owner.sessionId))
    }
    let choice: ResendChoice | undefined
    let used = false
    const cancel = () => {
      if (this.cancelResend !== cancel) return
      this.cancelResend = undefined
      if (!used) button.disabled = false
      choice?.cancel()
    }
    this.cancelResend = cancel
    try {
      if (!current() || !await this.copyTarget(tab, item) || this.cancelResend !== cancel || !current()) {
        // It is drawn anew with what its copy has now: nothing was sent, and that is said.
        if (this.currentDraftTab() === tab && tab.recovery !== item) new Notice(t('aiChat.unsent.prepareFailed', 'Could not prepare this message. Check the conversation and try again.'))
        return
      }
      choice = port.prepareChatRecoveryResend(item.owner.runId, item.revision, row.id, row.attempt)
      if (this.cancelResend !== cancel) return choice?.cancel()
      const unknown = row.evidence === 'unknown'
      if (!choice || (unknown ? !choice.confirmDuplicate || !choice.warning?.trim() || choice.send
        : !choice.send || choice.confirmDuplicate || choice.warning)) {
        new Notice(t('aiChat.unsent.prepareFailed', 'Could not prepare this message. Check the conversation and try again.'))
        await Promise.resolve()
        return
      }
      if (unknown && !(await showConfirmModal(this.host.app, {
        title: t('aiChat.unsent.unconfirmed', 'Delivery unconfirmed'), message: choice.warning!, confirmText: t('aiChat.unsent.resend', 'Resend'), cancelText: t('aiChat.cancel', 'Cancel'),
      }))) return
      // The target check must not revoke the reservation held by this choice.
      if (unknown && !await this.copyTarget(tab, item)) return
      if (this.cancelResend !== cancel) return
      if (!selected()) {
        if (this.currentDraftTab() === tab) this.refreshCopy(tab)
        return
      }
      used = true
      this.handing = tab
      try {
        if (unknown) await choice.confirmDuplicate!()
        else await choice.send!()
      } finally {
        if (this.handing === tab) this.handing = undefined
        if (this.cancelResend !== cancel) this.refreshCopy(tab)
      }
      // Only the manager's new snapshot can remove a row. A resolved action is not a receipt.
      if (this.cancelResend === cancel) {
        this.cancelResend = undefined
        this.refreshCopy(tab)
        if (this.currentDraftTab() === tab && tab.recovery === item && this.chatEl.contains(button)) {
          button.disabled = false
          new Notice(t('aiChat.unsent.sendUnknown', 'Cannot verify this send. Check the saved message before trying again.'))
        }
      }
    } catch {
      new Notice(t('aiChat.unsent.deliveryUnknown', 'Could not verify delivery.'))
    } finally {
      cancel()
    }
  }

  private refreshCopy(tab: PaneChat, selected: boolean | 'list' = false, redraw = true): undefined {
    const item = tab.recovery
    if (!item || this.handing === tab) return
    let next: Recovery | undefined
    try { next = this.closePort()?.chatRecovery(item.owner.runId, item.owner.sessionId, true) } catch {
      if (this.chatTab === tab) this.cancelResend?.()
      new Notice(t('aiChat.unsent.readFailed', 'Could not read saved messages.'))
      return
    }
    if (this.chatTab === tab && (!next || !sameOwner(next.owner, item.owner) || next.revision !== item.revision)) this.cancelResend?.()
    if (!next || !sameOwner(next.owner, item.owner)) this.dropTab(tab)
    else if (next.revision > item.revision) {
      tab.recovery = next
      if (tab === this.chatTab && this.contentEl.hasClass('is-chat')) this.showCopy(tab, selected, redraw)
    }
    this.list?.render()
  }

  private saveCopy(port: ClosePort, owner: Owner, copy: Copy, ended?: ChatConversation): 'saved' | 'unsaved' | 'unavailable' {
    const written = joinDrafts([copy.unissued, copy.draft])
    const row = copy.written ??= written?.attachments.length && hasMoreThanPictures(written) ? { ...written, id: window.crypto.randomUUID() } : undefined
    const draft = (!row && written?.text) || undefined
    try {
      const { sessionId, host, project } = owner
      if (!sessionId) return 'unavailable'
      const thread = this.manager?.getChatThreads()?.find(host, sessionId)
      const wasStored = copy.isStored
      const attached = draft && written ? written.attachments.length > 0 : undefined
      const outcome = wasStored ? 'saved' : port.prepareChatClose(owner, draft, attached, ended, row)
      if (outcome !== 'saved') return outcome
      copy.isStored = true
      if (this.manager?.getChatThreads()?.find(host, sessionId) !== thread) return 'unavailable'
      // A past chat keeps its own number, whichever run went on with it.
      const id = thread?.id ?? owner.runId
      const item = port.chatRecovery(id, sessionId)
      if (item && (!row || item.rows.some(({ id, text, notes = [] }) => id === row.id && text === row.text && notes.length === attachedTo(row, 'note'))) && (wasStored || (item.rows.length >= copy.waiting.length && (item.rows.length > 0 || draft) &&
          (!draft || item.draft?.endsWith(draft)))) &&
          item.owner.host === host && item.owner.sessionId === sessionId && item.owner.project === project &&
          port.chatRecoveries().filter(r => r.revision === item.revision && sameOwner(r.owner, item.owner)).length === 1) return 'saved'
    } catch { /* Keep the text available for copying. */ }
    return 'unavailable'
  }

  /** Undefined when it is saved, and only the list of tabs cannot be read. */
  private saveAgain(tab: PaneChat): boolean | undefined {
    const { retry } = tab.unsaved ?? {}
    if (!tab.unsaved || !retry || this.closePort() !== retry.port ||
        (retry.initial ? retry.initial() : this.saveCopy(retry.port, retry.owner, tab.unsaved, retry.chat)) !== 'saved') return false
    // A failed write may have advanced the in-memory list only. Rebase a sole stale
    // entry after the body is safe; never reconstruct another window's selection.
    if (this.rightTabs && !retry.owner.sessionId && tab.runId === retry.owner.runId) {
      try {
        const stored = new OpenChatTabs(this.host.app)
        if (stored.ids.length === 1 && stored.ids[0] === 'run:' + tab.runId &&
            stored.active === stored.ids[0]) this.rightTabs = stored
      } catch {
        new Notice(t('aiChat.unsent.tabsUnknown', 'Could not check the saved tab list. Your text is still here.'))
        return undefined
      }
    }
    return true
  }

  /** The list leads back to what was in it. */
  private dropSaved(tab: PaneChat): void {
    tab.unsaved = undefined
    this.dropTab(tab)
    this.closed.delete(tab)
    this.forgetDraft(tab)
    this.list?.render()
  }

  /** × of a chat, in the list or on `pressed`, its tab: its AI ends, and its timer with it. */
  private async closeChat(title: string, runId = '', pressed?: PaneChat): Promise<void> {
    const tab = pressed ?? this.chatTabOf(runId)
    const run = (): AiRunRecord | undefined => this.manager?.getRun(tab?.runId ?? runId)
    const record = run()
    const manager = this.manager
    const original = record && manager?.getConversation(record.id)
    const thread = original?.sessionId && tab && manager?.getChatThreads()?.find(tab.host, original.sessionId)
    const resumed = thread && thread === tab?.origin && thread.id !== record?.id
    const project = tab?.origin?.project
    const taskPath = record?.taskPath
    const taskId = record?.taskId
    const pendingStart = tab?.resuming
    const isAtWork = pendingStart !== undefined || (record !== undefined && LIVE.has(record.status))
    if (isAtWork && !(await this.confirmStop(record, title))) return
    const sessionId = original?.sessionId
    if (!isAtWork && tab === this.chatTab) this.releaseDraft()
    // It may have started again meanwhile.
    const last = tab?.resuming ? undefined : run()
    const conversation = last && this.manager?.getConversation(last.id)
    // Its row leads back to what was written, beside the copy of the run before it. Close only its tab.
    if (tab && resumed && record && record === last && record.status === 'interrupted' &&
        tab.record === record && tab.id === record.id && tab.saved?.text) {
      if (!pressed) this.showList()
      this.dropTab(tab)
      this.closed.add(tab)
      this.list?.render()
      return
    }
    const typed = tab && (tab === this.chatTab ? this.screen?.composer.draft : tab.draft)
    // Blanks alone are no words, as when a message is sent. A copy with such a row is refused as a whole.
    const writing = typed && !typed.text.trim() ? { ...typed, text: '' } : typed
    // The previous run already stopped. The pending submission belongs to neither its
    // saved copy nor a new agent yet. Stop the start and retain the original tab.
    const held = tab?.conversation
    const isUnsaved = held?.phase.kind === 'ended' && manager?.keepStopped?.(held, true) === 'unsaved'
    // A chat that gave up its number, and is in a copy already. What is in its box stays by that number, and joins the copy when that is opened.
    const isInCopy = !!held && held.sessionId === undefined && !pendingStart && !isUnsaved && this.isCopied(held)
    if (tab && !this.onlyBot && !tab.origin?.bot && !tab.recovery && held?.phase.kind === 'ended' && !isInCopy &&
        held.queue.length && (!record || !LIVE.has(record.status)) && (pendingStart || isUnsaved || (held.sessionId !== undefined && hasMoreThanPictures(typed)) || held.queue.some(d => d.deliveryWarning))) {
      if (pendingStart !== tab.resuming || manager !== this.host.manager() || !this.paneTabs.includes(tab)) return
      const rows = held.queue.map(d => ({ text: d.text, unknown: !!d.deliveryWarning }))
      if (isUnsaved) rows.unshift(...held.deliveries.filter(d => d.handed && d.evidence !== 'received' && !held.isTaskPrompt?.(d.message) &&
        !held.queue.some(q => bound(held, q) === d)).map(d => ({ text: d.text, unknown: true })))
      if (pendingStart) {
        rows.push({ text: pendingStart.draft.text, unknown: false })
        tab.isEnded = true
        tab.resuming = undefined
      }
      tab.unsaved = { rows, waiting: held.queue, draft: writing,
        images: [pendingStart?.draft, writing, ...held.queue].some(d => attachedTo(d, 'image')) }
      const port = this.closePort()
      if (port && tab.runId) {
        tab.unsaved.unissued = pendingStart?.draft
        tab.unsaved.retry = { port, chat: held, owner: { runId: tab.runId, tabId: tab.id, surface: 'right', host: tab.host, project,
          taskPath: (record ?? tab.record)?.taskPath || undefined, taskId: (record ?? tab.record)?.taskId, sessionId: held.sessionId } }
        if (this.saveCopy(port, tab.unsaved.retry.owner, tab.unsaved, held) === 'saved') {
          if (hasMoreThanPictures(pendingStart?.draft) || held.queue.some(d => !d.deliveryWarning && hasMoreThanPictures(d))) notifyNotSent(tab)
          if (tab.unsaved.images) new Notice(t('aiChat.unsent.imagesLost', 'Images were not saved. Attach them again before sending.'))
          if (!pressed) this.showList()
          this.dropSaved(tab)
          return
        }
      }
      if (tab === this.chatTab) this.showCopy(tab)
      else new Notice(t('aiChat.unsent.notSavedHere', 'Not saved. Return to the original tab.'))
      return
    }
    // The task's own request is in its note: what is kept of the chat is what the person wrote.
    const theirs = original?.queue.filter(row => !original.isOwnRequest?.(row)) ?? []
    if (tab && !this.onlyBot && record && original && !tab.origin?.bot && isAtWork &&
        ((tab.initialQueue?.task === record && !record.sessionId && !original.sessionId) || writing?.text || writing?.attachments.length || theirs.length || original.undelivered ||
          original.phase.kind === 'working' || original.phase.kind === 'signIn')) {
      if (last !== record || manager !== this.manager || this.host.manager() !== manager || conversation !== original ||
        closedHere.has(record) || !this.paneTabs.includes(tab) || tab.runId !== record.id || tab.record !== record) return
      const draft = writing
      const owner: Owner = { runId: record.id, tabId: tab.id, surface: 'right', host: tab.host,
        project, taskPath: record.taskPath || undefined, taskId, sessionId }
      const port = this.closePort()
      const waiting = theirs
      const images = [draft, ...waiting].some(d => attachedTo(d, 'image')) ||
        original.deliveries.some(row => row.images > 0 && row.evidence !== 'received')
      const automatic = original['automatic'] && bound(original, original['automatic'])
      const rows = original.deliveries.filter(d => d.evidence !== 'received' &&
        !original.isTaskPrompt?.(d.message) && d.message !== automatic?.message).map(d => ({
        text: d.text, unknown: d.evidence === 'unknown' || (d.handed && d.evidence !== 'authRefused'),
      }))
      for (const pending of [...waiting].reverse()) {
        if ('id' in pending && !bound(original, pending)) rows.unshift({ text: pending.text, unknown: !!pending.deliveryWarning })
      }
      const copy: Copy = { rows, waiting, draft, images }
      const isWritten = rows.length > 0 || waiting.length > 0 || !!draft?.text || !!draft?.attachments.length
      let saved = false
      let isRefused = false
      if (port && tab.host === record.host && original.host === tab.host && tab.conversation === original &&
          project === tab.origin?.project && (resumed ? thread === tab.origin : project === record.origin?.project) && !record.origin?.bot &&
          taskPath === record.taskPath && taskId === record.taskId && sessionId === original.sessionId && !isShownElsewhere(record.id, this)) {
        const initial = this.holdInitial(tab, original, copy)
        // What was only written goes back to the box of a new chat.
        const outcome = initial ? initial() : original.isBlank && !rows.length ? 'unavailable' : this.saveCopy(port, owner, copy)
        saved = outcome === 'saved'
        // The request alone is still in the note of the task.
        isRefused = isWritten && (outcome === 'unsaved' || (!!initial && !saved))
        if (!saved) copy.retry = { port, owner, chat: original, initial }
        if (saved) {
          if (rows.some(({ text, unknown }) => text && !unknown) || waiting.some(d => !d.deliveryWarning && hasMoreThanPictures(d))) notifyNotSent(tab)
          this.noImages.set(record.id, new Map(original.deliveries.filter(r => !r.images).map(r => [r.id, r.attempt])))
          if (images) new Notice(t('aiChat.unsent.imagesLost', 'Images were not saved. Attach them again before sending.'))
        }
      }
      // Nothing of it is with the AI, and it could not be kept apart: it goes back to the box of its chat.
      // Another pane that shows it goes on with all of that.
      if (saved || isRefused || !isWritten || (rows.some(({ unknown }) => unknown) && !isShownElsewhere(record.id, this))) {
        closedHere.add(record)
        if (saved || (!isWritten && !isRefused && !waiting.length && !original.undelivered)) {
          if (!pressed) this.showList()
          this.dropTab(tab)
          this.closed.delete(tab)
          this.forgetDraft(tab)
        } else {
          tab.unsaved = copy
          if (tab === this.chatTab) this.showCopy(tab)
          new Notice(t('aiChat.unsent.notSavedHere', 'Not saved. Return to the original tab.'))
        }
        await this.host.stop(record)
        this.list?.render()
        return
      }
    }
    const kept = tab && this.keepWithoutNumber(tab)
    if (tab && kept) {
      if (kept === 'saved') notifyNotSent(tab)
      else {
        if (tab !== this.chatTab) await this.openPaneTab(tab.id)
        if (!await this.confirmLoss([this.writtenIn(tab)?.text]) || !this.paneTabs.includes(tab) || tab.resuming) return
        this.forgetWritten(tab)
      }
      if (!pressed) this.showList()
      this.dropTab(tab)
      this.closed.delete(tab)
      if (last) await this.endRun(last.id)
      this.list?.render()
      return
    }
    if (tab) {
      tab.isEnded = tab.resuming !== undefined
      this.dropTab(tab)
      if (last && conversation?.sessionId !== undefined && !conversation.isBlank && !isShownElsewhere(last.id, this)) {
        if (!pressed) this.endRunQueue(last)
        else if (!this.isCopied(conversation)) this.keepQueue(tab, conversation)
      }
    }
    if (!pressed) this.showList()
    if (last) await this.endRun(last.id)
    this.list?.render()
  }

  /** The pane goes away. Its tabs are found by the number of their chat, and these have none. */
  keepUnnumbered(isWindowGone = false): void {
    for (const tab of [...this.paneTabs]) {
      // One that is starting again goes on without its pane.
      if (tab.kind !== 'chat' || (!isWindowGone && tab.resuming) || this.manager?.getRun(tab.runId ?? '')?.status === 'interrupted') continue
      const kept = this.keepWithoutNumber(tab)
      if (kept === 'saved') this.paneTabs.splice(this.paneTabs.indexOf(tab), 1)
      // There may still be room for the text alone, which the tab is opened with again.
      else if (kept && !tab.resuming && tab.conversation) this.keepQueue(tab, tab.conversation)
    }
  }

  /** What was written in a chat whose AI was stopped before it had a number goes to a copy, which the list leads to. */
  private keepWithoutNumber(tab: PaneChat): 'saved' | 'unsaved' | 'unavailable' | undefined {
    const run = this.manager?.getRun(tab.runId ?? '')
    const chat = tab.conversation ?? (tab === this.chatTab ? this.conversation : undefined)
    if (this.onlyBot || tab.origin?.bot || !tab.runId || tab.local || tab.recovery || tab.unsaved || (run && LIVE.has(run.status)) ||
        (chat?.sessionId ?? tab.sessionId) !== undefined) return undefined
    // What ■ could not keep goes to the copy of its chat first. Still with no room, all of it stays where it is.
    if (chat && this.manager?.keepStopped?.(chat, true) === 'unsaved') return undefined
    const draft = this.writtenIn(tab)
    if (!draft || !hasMoreThanPictures(draft)) return undefined
    const record = run ?? tab.record
    // What was left by ■ is sent one at a time.
    const isStopped = record?.status === 'stopped' && !!chat && !tab.resuming && !this.isCopied(chat)
    const box = this.boxOf(tab)
    const each = isStopped ? [...chat.undeliveredEach, hasMoreThanPictures(box) ? box : undefined].filter((one): one is ChatDraft => isWritten(one)) : [draft]
    const outcome = this.manager?.keepWithoutNumber?.({ runId: tab.runId, host: tab.host, project: tab.origin?.project, taskPath: record?.taskPath || undefined, taskId: record?.taskId, cwd: record?.cwd, isStopped }, ...each) ?? 'unavailable'
    if (outcome === 'saved') this.forgetWritten(tab)
    return outcome
  }

  private writtenIn(tab: PaneChat): ChatDraft | undefined {
    const chat = tab.conversation ?? (tab === this.chatTab ? this.conversation : undefined)
    return joinDrafts([tab.resuming?.draft, chat && this.isCopied(chat) ? undefined : chat?.undelivered, this.boxOf(tab)])
  }

  private boxOf(tab: PaneChat): ChatDraft | undefined {
    const draft = (tab === this.chatTab ? this.screen?.composer.draft : tab.draft) ?? this.savedDraftOf(tab)
    return draft && !draft.text.trim() ? { ...draft, text: '' } : draft
  }

  private forgetWritten(tab: PaneChat): void {
    const chat = tab.conversation ?? (tab === this.chatTab ? this.conversation : undefined)
    chat?.takeUndelivered()
    if (tab.resuming) tab.isEnded = true
    tab.resuming = undefined
    this.forgetDraft(tab)
  }

  /** What the AI did not get yet is in the chat when it is opened again. */
  private keepQueue(tab: PaneChat, conversation: ChatConversation): void {
    const draft = conversation.takeUndelivered()
    if (!draft) return
    this.closed.add(tab)
    this.giveBack(tab, draft)
  }

  private confirmStop(record: AiRunRecord | undefined, name: string): Promise<boolean> {
    return showConfirmModal(this.host.app, {
      title: t('aiChat.closeConfirm', 'Stop the AI and close?'),
      message:
        !record?.taskPath
          ? t('aiChat.closeStops', 'The AI of “{name}” is still running. Closing stops it.', { name })
          : t('aiChat.closeStopsTimer', 'The AI of “{name}” is still running. Closing stops it, and the timer.', { name }),
      confirmText: t('aiChat.close', 'Stop and close'),
      cancelText: t('aiChat.cancel', 'Cancel'),
    })
  }

  private endRunQueue(record: AiRunRecord): void {
    this.closedRun = record.id
    this.keepUndelivered(record)
  }

  private async endRun(id: string): Promise<void> {
    const record = this.manager?.getRun(id)
    if (!record) return
    this.closedRun = id
    if (!LIVE.has(record.status)) this.keepUndelivered(record)
    await this.host.stop(record)
  }

  // --- the chat ---

  private show(shown: Shown, conversation: ChatConversation): void {
    const sameBlank = shown.kind === 'new' && shown.tab === this.chatTab && conversation === this.conversation
    if (!sameBlank) this.releaseDraft()
    this.cancelResend?.()
    this.opening = null
    if (this.chatTab?.local !== conversation) this.removeInitial()
    const tab = shown.kind === 'new' ? shown.tab : this.tabOf(shown, conversation)
    const isBeingWritten = tab.draft !== undefined
    const listHadFocus = this.contentEl.querySelector('.ai-chat__list')?.contains(this.contentEl.doc.activeElement)
    const row = this.focusedListRow()
    const fromList = row && (shown.kind === 'run'
      ? row.dataset['run'] === shown.runId
      : shown.kind === 'past' && row.dataset['key'] === threadKey(shown.chat.host, shown.chat.sessionId))
    this.fill(tab, shown, conversation)
    this.hideTerminal()
    this.contentEl.addClass('is-chat')
    if (shown.kind === 'run' && shown.record?.taskPath) this.bindTaskQueue(tab, conversation, shown.record)
    this.draw()
    this.screen?.messages.showEnd()
    if (!this.isFollowing && listHadFocus && this.contentEl.matches('.is-wide.is-list-closed')) {
      if (fromList && this.chatEl.querySelector('.ai-chat__composer:not(.is-hidden)')) this.screen?.composer.focus()
      else this.contentEl.querySelector<HTMLButtonElement>('.ai-chat__toggle-list')?.focus()
    } else if (isBeingWritten && !this.isFollowing) this.screen?.composer.focus()
    this.list?.render()
  }

  /** Puts the chat in the pane, also under a terminal or beside the list, which stay as they are. */
  private fill(tab: PaneChat, shown: Shown, conversation: ChatConversation): void {
    const changed = () => {
      if (!this.onlyBot && conversation.sessionId && tab.initialQueue?.task) {
        tab.initialQueue.ticket.cancel()
        tab.initialQueue = undefined
      }
      // A live pick can finish before the next scheduled draw.
      if (tab.blank) this.rememberChoice(tab, conversation)
      this.scheduleDraw()
    }
    if (this.chatTab === tab && this.shown?.kind === 'new' && shown.kind === 'run' && this.screen) {
      // Keep the textarea, IME composition, pending file reads and selection intact.
      this.unwatchConversation?.()
      this.unwatchConversation = conversation.onChange(changed)
      this.conversation = conversation
      const old = this.screen.messages
      this.shown = shown
      this.screen.messages = this.makeMessages(conversation)
      old.el.replaceWith(this.screen.messages.el)
      this.removeChild(old)
      this.screen.drawnStart = null
    } else if (this.conversation !== conversation) {
      const hadFocus = this.chatEl.contains(this.chatEl.doc.activeElement)
      this.leaveChat()
      this.conversation = conversation
      this.chatTab = tab
      // Panes can share a replay. A stopped run's queue stays with its tab until a new run takes it.
      const held = shown.kind === 'past' && tab.conversation?.queue.length ? tab.conversation : undefined
      const unsent = shown.kind === 'past' && !held ? this.unsentOf(conversation) : undefined
      if (!held) {
        // The archived rows are transferred by takeBotCopy. A reopened preview is not a second queue.
        const staged = tab.resuming?.saved || (this.resumingBot?.saved && this.resumingBot.tab === tab)
        if (tab.conversation && !staged && !this.botPreviews.has(conversation)) conversation.takeQueue(tab.conversation)
        tab.conversation = conversation
      }
      this.unwatchConversation = conversation.onChange(changed)
      this.unwatchQueue = held?.onChange(() => this.scheduleDraw())
      this.shown = shown
      this.openTabs?.show(this.chatIdOf(this.shownRecord(), conversation))
      this.buildChat(conversation)
      if (this.openTabs) this.bringDraftBack(conversation)
      else {
        const saved = this.savedDraftOf(tab)
        const own = tab.draft ?? saved
        let draft = own
        // What is in the box is not joined with what was left by ■.
        if (unsent && !(unsent.alone && isWritten(own))) {
          const id = this.rememberedId(tab)
          draft = joinDrafts([unsent, own])
          this.keepDraftOf(tab, { id, text: draft?.text ?? '' })
          // What cannot be moved stays in the copy alone, or it could be sent from both.
          if (this.draftSaveFailed || !unsent.remove()) {
            draft = own
            this.keepDraftOf(tab, { id, text: own?.text ?? '' })
          }
        }
        if (draft) this.screen?.composer.restore(draft)
      }
      tab.draft = undefined
      this.rereadPassed()
      if (hadFocus) this.screen?.composer.focus()
    }
    this.shown = shown
    tab.record = this.shownRecord()
    // The history on screen is of a chat that ended: its agent is not needed.
    if (shown.kind !== 'past') this.closeViewed()
  }

  /** What was left when a past chat was closed, unless a tab still shows it. */
  private unsentOf({ host, sessionId }: ChatConversation): ReturnType<NonNullable<ClosePort['unsentOf']>> {
    if (this.onlyBot || sessionId === undefined) return undefined
    const shows = (tab: PaneChat | TerminalTab) => tab.kind === 'chat' && tab.host === host &&
      (tab.recovery?.owner.sessionId === sessionId || (tab.sessionId === sessionId && !!tab.conversation?.queue.length))
    if ([...openViews].some((view) => [...view.paneTabs, ...view.closed].some(shows))) return undefined
    return this.closePort()?.unsentOf?.(host, sessionId)
  }

  /** Another view may have one open. */
  private closeViewed(): void {
    const viewed = this.viewed
    this.viewed = null
    if (viewed && ![...openViews].some((view) => view !== this && view.conversation === viewed)) this.manager?.closeViewedConversation(viewed)
  }

  /** Whether it is the chat on screen here, or something is being written in it. */
  isShowing(runId: string): boolean {
    if (this.drafts.has(runId) || this.chatTabOf(runId)?.draft) return true
    return this.shown?.kind === 'run' && this.shown.runId === runId
  }

  private hasCopyOf(messageId: string, runId?: string): boolean {
    try {
      return this.closePort()?.chatRecoveries().some(({ owner, rows }) => (runId ?? owner.runId) === owner.runId && rows.some(({ id }) => id === messageId)) === true
    } catch { return false /* Unreadable: rather twice than not at all. */ }
  }

  /** Only messages that may have arrived are left, and the list leads to a copy of each. */
  private isKeptApart(conversation: ChatConversation): boolean {
    const thread = this.manager?.getChatThreads()?.find(conversation.host, conversation.sessionId)
    const rows = thread && this.closePort()?.chatRecovery(thread.id, conversation.sessionId)?.rows
    return !!rows && conversation.queue.every((draft) => {
      const delivery = draft.deliveryWarning && bound(conversation, draft)
      return !!delivery && rows.some(({ id }) => id === delivery.id)
    })
  }

  /** All that is left in it went to a copy, whose row leads to it, or it was sent from there. */
  private isCopied(conversation: ChatConversation, keepQueue = false, runId?: string): boolean {
    const ids = [conversation.unsentId, ...(keepQueue ? [] : conversation.queue.map((draft) => bound(conversation, draft)?.id))].filter((id) => id !== undefined)
    return ids.length > 0 && ids.every((id) => this.manager?.wasCopied?.(conversation, id) || (runId !== undefined && this.hasCopyOf(id, runId)))
  }

  private takeDraft(conversation: ChatConversation, keepQueue: boolean, runId?: string): ChatDraft | undefined {
    // In the box as well, it could be sent from both. When AI is turned off, the tab is what is left on screen.
    const isInCopy = runId !== undefined && (conversation.isBlank || this.manager === this.host.manager()) && this.isCopied(conversation, keepQueue, runId)
    const draft = conversation.takeUndelivered(keepQueue)
    if (isInCopy) return undefined
    const opening = openingMessages.get(conversation)
    if (!this.onlyBot && draft && keepQueue && opening) {
      const last = conversation.items.filter((line) => line.kind === 'user').at(-1)
      opening.returned = last === opening.item
    }
    return draft
  }

  /** What was being written stays with its tab. */
  private leaveChat(enteringFirst = false): void {
    this.copyScreen = undefined
    this.discardButton = undefined
    this.stopWatchingCopy?.()
    this.stopWatchingCopy = undefined
    if (!enteringFirst) this.releaseDraft()
    if (this.chatTab?.beforeFirst) {
      const index = this.paneTabs.indexOf(this.chatTab)
      if (index >= 0) this.paneTabs.splice(index, 1)
    }
    this.returning = undefined
    this.cancelResend?.()
    const goneRun = this.shown?.kind === 'run' && !this.manager?.getRun(this.shown.runId) ? this.shown.runId : undefined
    const isGone = goneRun !== undefined
    const closed = this.shown?.kind === 'run' && this.closedRun === this.shown.runId
    const keepQueue = !closed && (this.conversation?.sessionId !== undefined || !!this.chatTab?.record?.taskPath)
    const { unsentId } = this.conversation ?? {}
    // Another stop can replace the tab's queue while the first unsent message is still on screen.
    const returned = isGone && this.chatTab?.conversation && this.conversation && !this.botPreviews.has(this.conversation) ? this.takeDraft(this.conversation, keepQueue, goneRun) : null
    const picture = this.conversation && this.pictureInBox.get(this.conversation)
    const offered = picture && this.conversation && this.botPreviews.has(this.conversation) && this.unchangedPicture()
    const draft = joinDrafts([returned, offered ? undefined : this.screen?.composer.draft])
    if (draft && picture) pictureDrafts.set(draft, picture)
    this.keepDraft(draft)
    if (this.chatTab && draft && (draft.text.trim() !== '' || draft.attachments.length > 0)) this.chatTab.draft = draft
    // The whole pane may be closing, and nothing looks at its tabs after this. A copy may have it, or the record of its run.
    if (this.chatTab && returned && unsentId !== undefined && !this.hasCopyOf(unsentId)) this.saveDraft(this.chatTab, draft)
    if (this.chatTab && isGone && this.conversation?.isBlank) this.chatTab.sessionId = undefined
    this.unwatchConversation?.()
    this.unwatchConversation = null
    this.unwatchQueue?.()
    this.unwatchQueue = undefined
    if (this.screen) {
      this.screen.composer.destroy()
      this.removeChild(this.screen.messages)
    }
    this.screen = null
    this.shownQueue = []
    this.conversation = null
    this.shown = null
    const last = this.chatTab?.conversation
    if (this.chatTab && last?.phase.kind === 'ended' && last.queue.length === 0 && last.sessionId !== undefined) this.chatTab.conversation = undefined
    this.chatTab = null
    this.elsewhere = null
    this.chatEl.empty()
    this.containerEl.removeClass('has-quota')
  }

  private makeMessages(conversation: ChatConversation): ChatMessages {
    const drawBlock = this.shownOrigin().bot === undefined ? undefined : this.blockDrawer(conversation)
    const toTerminal = this.manager?.supportsShellSessions() ? (command: string) => void this.toTerminal(command) : undefined
    return this.addChild(new ChatMessages(this.chatEl, this.host.app, conversation, drawBlock, toTerminal))
  }

  private buildChat(conversation: ChatConversation): void {
    const messages = this.makeMessages(conversation)
    const bottom = this.chatEl.createDiv({ cls: 'ai-chat__bottom' })
    const queueEl = bottom.createDiv({ cls: 'ai-chat__queue' })
    const quota = new ChatQuota(bottom, getAiQuotas(this.host.app))
    const composer = new ChatComposer(bottom, this.composerOptions(conversation))
    this.screen = { messages, composer, queueEl, quota, drawnStart: null, drawnEnd: '' }
    // Rendering also fires onDraft. Only actual edits may clear a recovered draft.
    if (this.onlyBot) bottom.addEventListener('input', () => {
      const record = this.shownRecord()
      if (conversation !== this.conversation || !record?.undelivered || !LIVE.has(record.status) || !this.ownsBotRun(record)) return
      const { text } = composer.draft
      record.undelivered = text ? { text, attachments: [] } : undefined
      this.manager?.persistSessionStateForRendererReload()
    })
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
      isOver: !this.botPreviews.has(conversation) && conversation.phase.kind === 'ended' && conversation.sessionId === undefined && !record?.taskPath,
      hosts: getEnabledAiHosts(this.host.settings()),
      settings: this.host.settings(),
      catalog: this.manager?.getModelCatalog?.(),
      ...(bot ? { placeholder: t('aiChat.messageBot', 'Talk to the bot') } : {}),
      onInput: this.shown?.kind === 'new' ? () => {
        if (this.chatTab?.local === conversation) this.startInput(this.chatTab)
      } : undefined,
      onDraft: () => {
        if (this.chatTab && this.screen) this.saveDraft(this.chatTab)
      },
      ...(this.onlyBot && this.resumingBot?.saved && this.resumingBot.tab === this.chatTab ? {
        stopBotStart: () => {
          const pending = this.resumingBot
          if (!pending || pending.tab !== this.chatTab || this.conversation !== conversation) return
          pending.stopped = true
          if (pending.runId) this.manager?.stopRun(pending.runId)
        },
      } : {}),
      onSend: (draft) => {
        if (conversation === this.conversation) void this.send(draft, true)
      },
      onOpenNewTab: (host, settings) => {
        if (this.conversation !== conversation || !getEnabledAiHosts(this.host.settings()).includes(host)) return
        const newTab = !fresh || hasMessages(conversation)
        const origin = this.shownOrigin()
        this.openNew({
          host, pick: { settings, newTab }, draft: newTab ? undefined : this.screen?.composer.draft,
          project: origin.project, bot: origin.bot,
        })
      },
    }
  }

  /** The run on screen; what was known of it last once it was stopped, which lets go of it. */
  private shownRecord(): AiRunRecord | undefined {
    if (this.shown?.kind === 'new') return this.shown.tab.record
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
    const start = JSON.stringify([this.originOf(this.shownRecord(), conversation).passed, this.projectToInstruct(conversation)])
    if (screen.drawnStart !== start) {
      screen.drawnStart = start
      this.drawStart(screen.messages.startEl, conversation)
    }
    screen.messages.render()
    if (chatTab?.conversation) this.drawQueue(chatTab.conversation, screen.queueEl)
    else screen.queueEl.empty()
    const opening = this.resumingBot?.tab === chatTab ? this.resumingBot?.target : undefined
    this.drawEnd(opening?.phase.kind === 'signIn' || opening?.phase.kind === 'setup' ? opening : conversation)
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
    const state = JSON.stringify([phase, cutOff, this.chatTab?.resuming !== undefined])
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
    if (this.chatTab?.resuming) screen.messages.drawSent(endEl, this.chatTab.resuming.draft)
    if ((this.chatTab?.resuming && phase.kind !== 'signIn' && phase.kind !== 'setup') || phase.kind === 'working' || (phase.kind === 'opening' && (this.shown?.kind === 'past' || hasMessages(conversation)))) {
      workingRow(endEl, conversation)
    } else if (phase.kind === 'setup') setupCard(endEl, conversation, phase, cards)
    else if (phase.kind === 'signIn') signInCard(endEl, conversation, phase, cards)
    else if (phase.kind === 'interrupted') interruptedCard(endEl, phase.message, () => conversation.goOn(ask), cards)
    else if (cutOff) interruptedCard(endEl, '', () => void this.send({ text: conversation.sessionId === undefined ? '' : ask, attachments: [] }), cards)
  }

  private shownQueue: readonly ChatDraft[] = []

  private drawQueue(conversation: ChatConversation, el: HTMLElement): void {
    // A past chat has no run to send them in: they go along when it goes on.
    const waits = conversation.queue.length > 0 && conversation.phase.kind === 'idle' && this.shown?.kind === 'run'
    // Left alone while it stays the same, so that its buttons can be pressed.
    const { isOver } = this.composerOptions(conversation)
    const picture = this.pictureInBox.get(conversation)
    const peer = this.botStartingElsewhere(conversation)
    const reservedId = peer?.resumingBot?.selected
    const queue = picture || reservedId ? conversation.queue.filter(d => {
      const id = bound(conversation, d)?.id
      return !id || (picture?.id !== id && reservedId !== id)
    }) : conversation.queue
    const openingCopy = this.botPreviews.has(conversation) && !!(this.resumingBot || peer)
    const state = JSON.stringify([openingCopy, !!peer, queue.map((draft) => [draft.id, draft.isHeld, !!draft.deliveryWarning, conversation.canSendNow(draft)]), waits, isOver])
    if (state === el.dataset['drawn'] && queue.every((draft, i) => draft === this.shownQueue[i])) return
    this.shownQueue = queue
    el.dataset['drawn'] = state
    el.empty()
    const tab = this.chatTab
    const run = tab?.record
    const individual = waits && tab?.runId && run && tab.conversation === conversation
    // Obsidian was closed on it: the one that is chosen starts its AI again, and the others go on waiting.
    const isCutOff = !isOver && this.shown?.kind === 'run' && conversation.phase.kind === 'ended' && tab?.record?.status === 'interrupted'
    for (const draft of queue) {
      const row = el.createDiv({ cls: 'ai-chat__queued' })
      const tracked = draft.isHeld && typeof conversation.transferredFrom === 'function'
      const delivery = tracked ? bound(conversation, draft) : undefined
      const missing = () => {
        row.addClass('has-warning')
        row.createDiv({ text: t('aiChat.unsent.imagesLost', 'Images were not saved. Attach them again before sending.') })
      }
      const preview = this.botPreviews.get(conversation)
      const saved = preview?.rows.find(r => r.id === delivery?.id)
      if (preview && saved) {
        const unknown = saved.evidence === 'unknown'
        row.createSpan({ cls: 'ai-chat__queued-label', text: unknown ? t('aiChat.unsent.unconfirmed', 'Delivery unconfirmed') : t('aiChat.held', 'Not sent') })
        row.createSpan({ cls: 'ai-chat__queued-text', text: draft.text || draft.attachments.map(n => n.name).join(', ') })
        if (unknown) {
          row.addClass('has-warning')
          row.createDiv({ text: deliveryWarning() })
        }
        if (saved.hasImage) missing()
        else textButton(row, unknown ? t('aiChat.unsent.resend', 'Resend') : t('aiChat.sendNow', 'Send now'),
          () => void this.resumeBot(conversation, preview, saved), 'ai-chat__queued-send').disabled = openingCopy
        iconButton(row, 'x', t('aiChat.remove', 'Remove'), () => {
          const bot = this.currentBot()
          if (!bot || this.resumingBot || this.conversation !== conversation || !conversation.queue.includes(draft)) return
          const next = this.manager?.removeBotRow(bot, preview, saved.id)
          if (!next) return this.warnDiscard()
          if (next.rows.length || next.draft) this.botPreviews.set(conversation, next)
          else this.botPreviews.delete(conversation)
          conversation.unqueue(draft.id)
          this.draw()
        }).disabled = openingCopy
        continue
      }
      const moved = delivery && conversation.transferredFrom(delivery)
      const reserved = moved && delivery && unverifiedTransfers.get(moved)?.has(delivery.message)
      if (draft.deliveryWarning || reserved) {
        row.addClass('has-warning')
        row.createSpan({ cls: 'ai-chat__queued-label', text: t('aiChat.unsent.unconfirmed', 'Delivery unconfirmed') })
        row.createSpan({ cls: 'ai-chat__queued-text', text: draft.text })
        row.createDiv({ text: reserved ? t('aiChat.unsent.lastUnknown', 'The last attempt could not be verified. Resend is unavailable.') : draft.deliveryWarning })
        if (draft.hadImages) missing()
        else if (!reserved && individual && tab && run && conversation.sessionId && delivery?.evidence === 'unknown') {
          const resend = textButton(row, t('aiChat.unsent.resend', 'Resend'), () => void this.resendLive(tab, run, conversation, delivery, resend))
        }
        iconButton(row, 'x', t('aiChat.remove', 'Remove'), () => {
          if (!this.forget(conversation, draft)) return
          conversation.unqueue(draft.id)
          this.list?.render()
        })
        continue
      }
      row.createSpan({ cls: 'ai-chat__queued-label', text: draft.isHeld ? t('aiChat.held', 'Not sent') : t('aiChat.sendLater', 'Send later') })
      row.createSpan({ cls: 'ai-chat__queued-text', text: draft.text || draft.attachments.map(({ name }) => name).join(', ') })
      if (draft.hadImages && (this.onlyBot || run?.origin?.bot)) {
        missing()
        iconButton(row, 'x', t('aiChat.remove', 'Remove'), () => this.forget(conversation, draft) && conversation.unqueue(draft.id))
        if (individual && delivery) iconButton(row, 'pencil', t('aiChat.edit', 'Edit'), () => {
          if (this.conversation !== conversation || !conversation.queue.includes(draft) || isWritten(this.screen?.composer.draft)) return
          this.pictureInBox.set(conversation, { id: delivery.id, text: draft.text, attempt: delivery.attempt,
            evidence: 'notDelivered', intent: 'stopped', hasImage: true })
          this.screen?.composer.restore(draft)
          this.draw()
        })
        continue
      }
      const stopped = individual && draft.isHeld && 'stopped' in draft && draft.stopped
      if (stopped || isCutOff || conversation.canSendNow(draft)) {
        const send = textButton(row, t('aiChat.sendNow', 'Send now'), () => {
          if (isCutOff) {
            if (this.conversation !== conversation || tab?.resuming || !conversation.queue.includes(draft)) return
            // It is with the tab before it leaves the chat: it is never in neither.
            const id = bound(conversation, draft)?.id
            if (run?.origin?.bot && id) return void this.send({ text: draft.text, attachments: draft.attachments }, false, id)
            void this.send({ text: draft.text, attachments: draft.attachments })
            // A run of the chat that is there already took all that waits along, and this one with it.
            const { conversation: now } = this
            const taken = conversation.unqueue(draft.id) || !now || !id ? undefined : now.queue.find((each) => (bound(now, each)?.id ?? each.copyId) === id)
            if (taken) now?.unqueue(taken.id)
            return
          }
          if (stopped && (!this.chatEl.contains(row) || this.chatTab !== tab || this.conversation !== conversation ||
            this.manager !== this.host.manager() || this.manager?.getRun(run.id) !== run ||
            this.manager?.getConversation(run.id) !== conversation || conversation.phase.kind !== 'idle' ||
            !conversation.queue.includes(draft))) return
          if (moved && delivery) {
            if (tab && run) void this.resendLive(tab, run, conversation, delivery, send, draft)
            return
          }
          if (tracked && !delivery && !this.forget(conversation, draft)) return
          void conversation.sendNow(draft.id)
        }, 'ai-chat__queued-send')
        if (peer) send.disabled = true
      }
      if (!isOver) iconButton(row, 'pencil', t('aiChat.edit', 'Edit'), () => {
        if (!conversation.queue.includes(draft) || !this.forget(conversation, draft)) return
        conversation.unqueue(draft.id)
        this.screen?.composer.restore(draft)
        // Not in the box and in the row at once, until the next time it is drawn.
        this.draw()
        this.screen?.composer.focus()
      })
      iconButton(row, 'x', t('aiChat.remove', 'Remove'), () => this.forget(conversation, draft) && conversation.unqueue(draft.id))
    }
    el.toggleClass('has-warning', !!el.querySelector('.ai-chat__queued.has-warning'))
    // After a stop they wait until the user says so.
    if (waits && (!individual || queue.some(draft => !draft.deliveryWarning && !('stopped' in draft && draft.stopped)))) {
      textButton(el.createDiv({ cls: 'ai-chat__queue-send' }), t('aiChat.sendNow', 'Send now'), () => conversation.sendQueued())
    }
  }

  /** Takes what waits out of its copy on this device first: it would come back otherwise. */
  private forget(chat: ChatConversation, draft: ChatConversation['queue'][number]): boolean {
    const thread = this.manager?.getChatThreads()?.find(chat.host, chat.sessionId)
    const id = bound(chat, draft)?.id ?? draft.copyId
    const record = this.shownRecord()
    if (id && record?.origin?.bot && record.status === 'interrupted') {
      if (this.manager?.removeInterruptedRow(record, chat, id)) {
        this.removedBotRow(record, id)
        return true
      }
      this.warnDiscard()
      return false
    }
    const gone = !draft.isHeld || (!this.cancelResend && (!thread || !id || this.closePort()?.removeUnconfirmed?.(thread.id, id) === true))
    if (!gone) this.warnDiscard()
    return gone
  }

  private async resendLive(tab: PaneChat, run: AiRunRecord, chat: ChatConversation,
    delivery: ChatConversation['deliveries'][number], button: HTMLButtonElement,
    held?: ChatConversation['queue'][number]): Promise<void> {
    const manager = this.manager
    const session = chat.sessionId
    const current = () => !!manager && this.manager === manager &&
      (this.currentDraftTab() === tab || (!!tab.origin?.bot && this.chatTab === tab && this.contentEl.hasClass('is-chat'))) &&
      tab.record === run && tab.runId === run.id && tab.host === chat.host && tab.conversation === chat &&
      this.conversation === chat && manager.getConversation(run.id) === chat && manager.getRun(run.id) === run &&
      run.status === 'running' && !!session && chat.sessionId === session && run.sessionId === session &&
      this.liveRun(chat.host, session) === run && !closedHere.has(run) && (!!run.origin?.bot || !isShownElsewhere(run.id, this))
    if (!manager || button.disabled || this.cancelResend || !current() || !this.chatEl.contains(button) ||
        !chat.queue.some(d => (!held || d === held) && bound(chat, d) === delivery)) return
    // The selected row leaves the queue during handoff. Keep validating the selection, not the old DOM.
    const moved = chat.transferredFrom(delivery)
    if (held && !moved) return
    let owns = current
    let prepared = moved ? manager.prepareTransferredResend(chat, delivery, owns) : null
    if (prepared !== null) {
      // A copy of it is on this device: only the tab that was chosen for that may use it.
      prepared?.cancel()
      if (!this.selectedGrant?.() && !this.selectDraft(tab, run)) return notifyNoGrant()
      const grant = this.selectedGrant
      owns = () => current() && this.selectedGrant === grant && grant?.() === true
      prepared = manager.prepareTransferredResend(chat, delivery, owns)
    }
    if (prepared === null && held) return chat.sendNow(held.id)
    const choice = prepared === null ? chat.prepareResend(delivery, chat, owns) : prepared
    if (!choice || (held ? !choice.send || choice.confirmDuplicate || choice.warning :
        !choice.confirmDuplicate || !choice.warning || choice.send)) return choice?.cancel()
    const cancel = () => {
      if (this.cancelResend !== cancel) return
      this.cancelResend = undefined
      choice.cancel()
      button.disabled = false
    }
    button.disabled = true
    this.cancelResend = cancel
    try {
      if (!held && !(await showConfirmModal(this.host.app, {
        title: t('aiChat.unsent.unconfirmed', 'Delivery unconfirmed'), message: choice.warning!, description: delivery.text,
        confirmText: t('aiChat.unsent.resend', 'Resend'), cancelText: t('aiChat.cancel', 'Cancel'),
      }))) return
      if (this.cancelResend !== cancel || !owns() || !this.chatEl.contains(button)) return
      await (choice.confirmDuplicate ?? choice.send)!()
      if (moved && prepared && current() && chat.queue.some(d => bound(chat, d) === delivery)) {
        const thread = manager.getChatThreads()?.find(chat.host, session)
        if (!thread || thread !== tab.origin) return
        const saved = manager.chatRecovery(thread.id, session)?.rows.find(r => r.id === delivery.id)
        if (saved?.intent === 'unverified' && saved.attempt > delivery.attempt) {
          const messages = unverifiedTransfers.get(moved) ?? new Set<symbol>()
          unverifiedTransfers.set(moved, messages.add(delivery.message))
          this.shownQueue = []
          this.scheduleDraw()
        }
      }
    } catch (error) { notifyFailure(error) } finally { cancel() }
  }

  /** Once a saved Bot conversation resumes, every pane follows its one live queue.
   * In particular, fill must not takeQueue from an old replay a second time. */
  private shareBotRun(record: AiRunRecord, target: ChatConversation): void {
    if (!target.sessionId || !record.origin?.bot) return
    for (const view of openViews) {
      if (view === this || view.manager !== this.manager || !view.ownsBotRun(record)) continue
      for (const tab of [...view.paneTabs, ...view.closed]) {
        if (tab.kind !== 'chat' || tab.recovery || !tab.conversation || tab.conversation === target ||
            tab.conversation.host !== target.host || tab.conversation.sessionId !== target.sessionId ||
            (!view.botPreviews.has(tab.conversation) && tab.record?.status !== 'interrupted')) continue
        Object.assign(tab, { conversation: target, runId: record.id, record })
        if (tab === view.chatTab) view.openRun(record.id)
      }
    }
  }

  private removedBotRow(record: AiRunRecord, id: string): void {
    if (!record.sessionId) return
    for (const view of openViews) {
      const chat = view.conversation
      if (view.manager !== this.manager || !chat || chat.sessionId !== record.sessionId || chat.host !== record.host) continue
      const preview = view.botPreviews.get(chat)
      if (!preview || !preview.rows.some(r => r.id === id)) continue
      const pending = view.resumingBot
      const latest = view.botCopies().find(c => c.owner.sessionId === record.sessionId && c.owner.host === record.host)
      if (latest && pending && pending.tab === view.chatTab) pending.copy = latest
      if (latest) view.botPreviews.set(chat, latest)
      else view.botPreviews.delete(chat)
      const held = chat.queue.find(d => bound(chat, d)?.id === id)
      if (held) chat.unqueue(held.id)
      if (view.pictureInBox.get(chat)?.id === id) {
        if (view.unchangedPicture() && latest) view.showBotCopy(latest, record)
        view.pictureInBox.delete(chat)
      }
      view.shownQueue = []
      view.draw()
    }
  }

  private botStartingElsewhere(chat: ChatConversation): ChatView | undefined {
    const session = chat.sessionId
    if (!session || !this.shownRecord()?.origin?.bot) return
    return [...openViews].find(view => view !== this && view.manager === this.manager &&
      view.resumingBot?.copy.owner.sessionId === session && view.resumingBot.copy.owner.host === chat.host)
  }

  private drawBotPeers(chat: ChatConversation): void {
    if (!chat.sessionId) return
    for (const view of openViews) {
      if (view !== this && view.manager === this.manager && view.conversation?.sessionId === chat.sessionId &&
          view.conversation.host === chat.host) view.draw()
    }
  }

  private canStageBotInput(copy: BotCopy, chat: ChatConversation): boolean {
    // A before-first draft or picture is already stored, and cannot also be appended as a new row.
    return !!copy.owner.sessionId || ('unissued' in copy && !copy.draft && !this.pictureInBox.has(chat))
  }

  private resumingBot?: { selected?: string; runId?: string; target?: ChatConversation; tab: PaneChat; copy: BotCopy; saved?: boolean; stopped?: boolean; following: Map<string, ChatDraft> }

  private async resumeBot(from: ChatConversation, copy: BotCopy, row?: Row, draft?: ChatDraft, submitted = false): Promise<void> {
    const { manager, chatTab } = this
    const bot = this.currentBot()
    const { host, sessionId } = from
    if (!chatTab) return
    const pending: NonNullable<ChatView['resumingBot']> = { copy, tab: chatTab, selected: row?.id, following: new Map() }
    const shown = () => chatTab === this.chatTab && (this.conversation === from || !!pending.saved)
    const current = () => manager === this.host.manager() && (shown() ||
      (draft && chatTab.resuming?.draft === draft && !chatTab.isEnded &&
        (this.paneTabs.includes(chatTab) || this.closed.has(chatTab)))) &&
      !pending.stopped && !!this.currentBot() && this.botCopies().some(e => JSON.stringify(e) === JSON.stringify(pending.copy))
    if (!manager || !bot || this.resumingBot || !current()) {
      if (draft && this.conversation === from) {
        this.screen?.composer.restore(draft)
        new Notice(t('aiChat.unsent.resendUnavailable', 'Resend is unavailable. Your saved messages are still here.'))
      }
      return
    }
    this.resumingBot = pending
    this.drawBotPeers(from)
    let staged: ReturnType<AiTaskManager['stageBotInput']>
    if (draft) chatTab.resuming = { draft, manager }
    this.draw()
    const cwd = this.shownRecord()?.cwd ?? manager.getSessionHistory()?.folder
    let changedOwner = false
    let next: AiRunRecord | undefined
    try {
      if (!cwd || (row?.evidence === 'unknown' && !(await showConfirmModal(this.host.app, {
        title: t('aiChat.unsent.unconfirmed', 'Delivery unconfirmed'), message: deliveryWarning(), description: row.text,
        confirmText: t('aiChat.unsent.resend', 'Resend'), cancelText: t('aiChat.cancel', 'Cancel'),
      })))) return
      if (!current() || (sessionId && this.liveRun(host, sessionId))) return
      if (!getEnabledAiHosts(this.host.settings()).includes(host) || !manager.canResumeBot(copy, cwd)) {
        new Notice(t('aiChat.unsent.resendUnavailable', 'Resend is unavailable. Your saved messages are still here.'))
        return
      }
      if (submitted && draft && this.canStageBotInput(copy, from)) {
        staged = manager.stageBotInput(bot, copy, draft, this.pictureInBox.get(from))
        if (!staged) return this.warnDiscard()
        pending.copy = staged.copy
        pending.saved = true
        chatTab.resuming = { draft, manager, saved: true }
        this.draw()
      }
      next = sessionId ? await manager.resumeAgentSession({ host, sessionId, cwd, name: '' }) :
        await manager.startAgentSession({ host, cwd, name: '', prompt: '', bot: bot.room, extraArgs: defaultChatSessionArgs(host) })
      pending.runId = next.id
      if (pending.stopped) return
      const target = manager.getConversation(next.id)
      if (target) {
        pending.target = target
        await new Promise<void>(resolve => {
          const check = () => {
            const phase = target.phase
            if (phase.kind === 'opening') return
            if (phase.kind === 'setup' || (phase.kind === 'signIn' && phase.problem?.kind !== 'cancelled')) {
              if (shown()) this.draw()
              return
            }
            off()
            if (phase.kind === 'interrupted' && !pending.stopped) {
              new Notice(phase.message || t('aiChat.interrupted.cause', 'The connection was lost and the AI stopped.'))
            }
            resolve()
          }
          const off = target.onChange(check)
          check()
        })
      }
      // Return a submission only if its intended destination changed during a successful start.
      changedOwner = target?.phase.kind === 'idle' && !current()
      const offeredPicture = this.pictureInBox.get(from)
      const picture = offeredPicture && !pending.following.has(offeredPicture.id) ? offeredPicture : undefined
      const writing = shown() ? this.screen?.composer.draft : this.drafts.get(copy.owner.runId)
      if (!target || target.phase.kind !== 'idle' || changedOwner || (sessionId && sessionId !== target.sessionId) ||
          !manager.takeBotCopy(bot, pending.copy, next, from, picture && !submitted ? undefined : writing?.text)) return
      const started = next
      next = undefined
      this.shareBotRun(started, target)
      // The caption is still a waiting row until the person submits the box.
      if (picture && !submitted && isWritten(writing)) this.pictureInBox.set(target, picture)
      if (chatTab.runId && manager.getRun(chatTab.runId)?.status === 'interrupted') manager.releaseRun(chatTab.runId)
      if (shown()) {
        this.openRun(started.id)
        // This tab already owns the draft that travelled with the new run.
        if (this.chatTab && this.conversation === target && started.undelivered) this.restoredBotInput.set(this.chatTab, started)
        // A previously unnumbered copy and its new live tab have different ids.
        if ((!sessionId || picture) && writing && this.conversation === target) {
          this.drafts.delete(copy.owner.runId)
          if (!this.screen?.composer.draft.text) this.screen?.composer.restore(writing)
        }
      } else Object.assign(chatTab, { runId: started.id, record: started, sessionId: target.sessionId, conversation: target })
      const owns = () => (this.conversation === target || (!!draft && chatTab.conversation === target)) &&
        !!this.currentBot() && this.manager === manager &&
        manager.getRun(started.id) === started && manager.getConversation(started.id) === target
      if (!owns()) return
      // Only submissions made during this start are automatic. A restart loses that permission.
      for (const queued of target.queue) {
        const delivery = bound(target, queued)
        const follow = delivery && pending.following.get(delivery.id)
        if (!delivery || !follow || queued.deliveryWarning) continue
        queued.isHeld = false
        queued.attachments = follow.attachments
        if (attachedTo(follow, 'image')) {
          queued.hadImages = false
          rememberBotPicture(target, delivery.id)
        }
      }
      const input = staged?.row ?? picture
      if (input && submitted) {
        const offered = target.queue.find(d => bound(target, d)?.id === input.id)
        if (!offered) return
        if (staged && draft) {
          if (attachedTo(draft, 'image')) rememberBotPicture(target, input.id)
          offered.attachments = draft.attachments
          chatTab.resuming = undefined
          await target.sendNow(offered.id)
          return
        }
        // Keep a recoverable input until send records its own delivery.
        if (draft) started.undelivered = { text: draft.text, attachments: draft.attachments.filter(a => a.kind === 'note'), hadImages: true }
        target.unqueue(offered.id)
        started.undelivered = writing?.text ? { text: writing.text, attachments: [] } : undefined
      }
      if (draft) {
        target.send(draft)
        chatTab.resuming = undefined
      }
      if (!row) return
      const delivery = target.deliveries.find(d => d.id === row.id)
      if (delivery) {
        const choice = target.prepareResend(delivery, target, owns)
        if (row.evidence === 'unknown') await choice?.confirmDuplicate?.()
        else await choice?.send?.()
      }
    } catch (error) { notifyFailure(error) } finally {
      this.resumingBot = undefined
      this.drawBotPeers(from)
      if (next) {
        if (next.status === 'stopping' || next.status === 'stopped') pending.stopped = true
        closedHere.add(next)
        manager.stopRun(next.id)
      }
      if (draft && chatTab.resuming?.draft === draft) {
        const pane = this.paneOf(chatTab)
        const writing = pane.chatTab === chatTab ? pane.screen?.composer.draft : this.drafts.get(copy.owner.runId)
        const restored = staged && changedOwner && !pending.stopped && !isWritten(writing) && staged.undo()
        if (!staged || restored) {
          if (restored) this.botPreviews.set(from, restored)
          pane.giveBack(chatTab, draft)
        } else {
          chatTab.resuming = undefined
          if (shown() && this.currentBot()) this.showBotCopy(pending.copy)
        }
      }
      this.draw()
      this.drawTabs()
    }
  }

  // Stage against the pane starting the agent, but only the submitting box
  // can replace a picture. The other pane may have its own pending caption.
  private stageFollowing(starter: ChatView, from: ChatConversation, draft: ChatDraft): void {
    const bot = starter.currentBot()
    const pending = starter.resumingBot
    if (pending && bot && starter.chatTab === pending.tab) {
      const picture = pending.saved && starter === this ? undefined : this.pictureInBox.get(from)
      const offered = picture && pending.copy.rows.find(row => row.id === picture.id)
      const added = (!picture || (offered && attachedTo(draft, 'image'))) &&
        this.manager?.stageBotInput(bot, pending.copy, draft, offered)
      if (added) {
        pending.following.set(added.row.id, draft)
        pending.copy = added.copy
        pending.saved = true
        starter.showBotCopy(added.copy)
        return
      }
    }
    this.screen?.composer.restore(draft)
    this.warnDiscard()
  }

  private async send(draft: ChatDraft, submitted = false, selectedBotRow?: string): Promise<void> {
    const { conversation, shown, manager, chatTab: tab } = this
    if (!conversation || !shown || !manager || !tab) return
    const interrupted = this.shownRecord()
    if (interrupted?.origin?.bot && conversation.sessionId && interrupted.status === 'interrupted') {
      const peer = this.botStartingElsewhere(conversation)
      if (peer) {
        if (submitted) this.stageFollowing(peer, conversation, draft)
        return
      }
      const active = this.liveRun(conversation.host, conversation.sessionId)
      if (active && this.ownsBotRun(active) && !this.resumingBot) {
        const live = manager.getConversation(active.id)!
        tab.conversation = live
        this.openRun(active.id)
        if (selectedBotRow) {
          const match = live.queue.find(d => bound(live, d)?.id === selectedBotRow)
          if (match && !match.hadImages && !match.deliveryWarning) await live.sendNow(match.id)
          return
        }
        if (submitted) return this.send(draft, true)
        return
      }
    }
    const pending = this.resumingBot
    if (submitted && pending && pending.tab === tab && this.canStageBotInput(pending.copy, conversation)) {
      return this.stageFollowing(this, conversation, draft)
    }
    const preview = this.botPreviews.get(conversation)
    if (preview) return this.resumeBot(conversation, preview, undefined, draft, submitted)
    if (shown.kind === 'new') return this.startInput(tab, draft)
    this.screen?.messages.showEnd()
    // The one before is not with the AI yet, though it may run already.
    if (tab.resuming) {
      this.screen?.composer.restore(draft)
      return
    }
    if (shown.kind === 'run' && conversation.phase.kind !== 'ended') {
      if (submitted && tab.record?.origin?.bot && (this.currentBot() || !this.onlyBot)) {
        const picture = this.pictureInBox.get(conversation)
        if (picture) {
          if (!this.onlyBot && !attachedTo(draft, 'image')) return this.screen?.composer.restore({ ...draft, hadImages: true })
          const offered = conversation.queue.find(d => bound(conversation, d)?.id === picture.id)
          if (!offered) return this.screen?.composer.restore(draft)
          this.pictureInBox.delete(conversation)
          // unqueue persists immediately, before submitRight records the new delivery.
          tab.record.undelivered = { text: draft.text, attachments: draft.attachments.filter(a => a.kind === 'note'), hadImages: true }
          conversation.unqueue(offered.id)
        }
        tab.record.undelivered = undefined
      }
      this.submitRight(tab, conversation, draft)
      return
    }
    const { sessionId } = conversation
    const record = this.shownRecord()
    if (sessionId === undefined && !record?.taskPath) {
      this.screen?.composer.restore(draft)
      return
    }
    // Another pane may have gone on with it meanwhile.
    const live = sessionId === undefined ? undefined : this.liveRun(conversation.host, sessionId)
    if (live) {
      this.openRun(live.id)
      if (selectedBotRow) return
      return this.shown === shown ? this.screen?.composer.restore(draft) : this.send(draft)
    }
    const first = conversation.items.find((item) => item.kind === 'user')
    const firstMessage = first?.kind === 'user' ? first.text : ''
    const chat: ChatToResume =
      shown.kind === 'past'
        ? { ...shown.chat, firstMessage }
        : { firstMessage, record, holdsRequest: conversation.holdsRequest, host: conversation.host, sessionId, cwd: record?.cwd ?? manager.getSessionHistory()?.folder ?? '', title: titleOf(record?.taskName ?? '', conversation), ...(record?.taskPath ? { taskPath: record.taskPath } : {}) }
    const thread = sessionId && manager.getChatThreads()?.find(tab.host, sessionId)
    const emptyBot = !thread && record?.status === 'interrupted' && record.sessionId === sessionId &&
      record.host === tab.host && this.ownsBotOrigin(record.origin) ? this.currentBot() : undefined
    const { runId } = tab
    const resuming = { draft, manager }
    tab.resuming = resuming
    this.draw()
    // What is on screen by the time it has started may be another tab, or another pane; AI may be off.
    const isOn = (): boolean => this.host.manager() === manager
    let next: string | null | undefined
    try {
      // The task it was of runs again, with its timer; otherwise it goes on by itself.
      const ofTask = this.shownOrigin().bot === undefined ? await this.host.resumeTask(chat) : undefined
      next = ofTask === undefined && isOn() ? await this.resumeAlone(chat, emptyBot) : ofTask
      let started = next && !tab.isEnded && isOn() ? manager.getConversation(next) : undefined
      if (next && this.onlyBot?.currentBot) {
        const owner = this.currentBotOwner()
        const threads = manager.getChatThreads()
        const matches = thread ? thread === threads?.find(chat.host, sessionId) && thread.bot === this.onlyBot.room &&
          (thread.botOwner ? this.ownsBotOrigin(thread) : owner && threads.bindBot(thread, owner)) :
          emptyBot && !threads?.find(chat.host, sessionId) && record && manager.getRun(record.id) === record &&
            this.ownsBotOrigin(record.origin) && this.ownsBotOrigin(manager.getRun(next)?.origin)
        if (!started || !owner || !matches) {
          manager.stopRun(next)
          started = undefined
        }
      }
      if (next && started && started.phase.kind !== 'ended') {
        if (!this.onlyBot && record?.origin?.bot && !manager.takeInterruptedBot(record, conversation, next)) {
          tab.resuming = undefined
          manager.stopRun(next)
          return this.warnDiscard()
        }
        tab.resuming = undefined
        started.takeQueue(tab.conversation ?? conversation)
        const active = record?.origin?.bot && manager.getRun(next)
        if (active) this.shareBotRun(active, started)
        if (selectedBotRow) {
          const selected = started.queue.find(d => bound(started, d)?.id === selectedBotRow)
          if (!selected || selected.deliveryWarning || selected.hadImages) return
          started.unqueue(selected.id)
        }
        const before = !this.onlyBot && sessionId !== undefined && started.phase.kind === 'opening' ? started.items.length : undefined
        started.send(draft)
        const added = before === undefined ? undefined : started.items[before]
        if (added?.kind === 'user') openingMessages.set(started, { item: added, returned: false })
        // A newly typed chat can acquire its thread after the tab was created.
        if (thread && record && tab.record === record && tab.id === thread.id && record.id === thread.id &&
            tab.conversation === conversation && record.sessionId === sessionId && thread.sessionId === sessionId &&
            thread.host === tab.host && !thread.bot && !thread.task && !thread.goal && !record.taskPath &&
            !(tab.origin && 'id' in tab.origin) && tab.origin?.project === thread.project &&
            manager.getChatThreads()?.find(tab.host, sessionId) === thread) tab.origin = thread
        if (record?.status === 'interrupted') manager.releaseRun(record.id)
        // What the copy of the run before has is sent from there.
        const left = this.takeDraft(conversation, true, runId)
        Object.assign(tab, { runId: next, record: manager.getRun(next), sessionId: started.sessionId, item: undefined, conversation: started })
        // A history tab can acquire its first thread when this submission is recorded.
        if (!thread && shown.kind === 'past' && sessionId && tab.id === tab.host + ':' + sessionId &&
            started.sessionId === sessionId && tab.record?.id === next && !tab.record.taskPath &&
            !(tab.origin && 'id' in tab.origin)) {
          const created = manager.getChatThreads()?.find(tab.host, sessionId)
          if (created && created.id === next && created.host === tab.host && created.sessionId === sessionId &&
              !created.task && !created.bot && !created.goal && created.project === tab.origin?.project) tab.origin = created
        }
        const pane = this.paneOf(tab)
        if (tab === pane.chatTab) pane.fill(tab, { kind: 'run', runId: next, record: manager.getRun(next) }, started)
        if (thread && !thread.task && !thread.bot && thread === tab.origin && tab.record && !tab.record.taskPath &&
            pane === this && this.currentDraftTab() === tab && thread === manager.getChatThreads()?.find(tab.host, sessionId)) {
          this.selectDraft(tab, tab.record)
        }
        pane.giveBack(pane.oneTabOf(tab, next), left)
      }
    } catch (error) {
      notifyFailure(error)
    }
    const pane = this.paneOf(tab)
    if (tab.resuming === resuming) {
      if (selectedBotRow) tab.resuming = undefined
      else pane.giveBack(tab, draft)
    }
    pane.draw()
    pane.drawTabs()
    if (tab.isEnded && isOn()) for (const id of [next, record?.id]) if (id) await this.endRun(id)
  }

  /** Where the task was started, its run may have got a tab beside `tab`: only one is ever shown, and has what was written in both. */
  private oneTabOf(tab: PaneChat, runId: string): PaneChat {
    const twin = this.paneTabs.find((each): each is PaneChat => each.kind === 'chat' && each !== tab && !each.recovery && each.runId === runId)
    if (!twin) return tab
    const [kept, gone] = tab === this.chatTab ? [tab, twin] : [twin, tab]
    const written = gone.draft ?? this.savedDraftOf(gone)
    this.paneTabs.splice(this.paneTabs.indexOf(gone), 1)
    this.forgetDraft(gone)
    if (written) this.giveBack(kept, written)
    return kept
  }

  /** The pane that has the tab: this one may have been closed, and opened again as another. */
  private paneOf(tab: PaneChat): ChatView {
    return [...openViews].find((view) => view.paneTabs.includes(tab)) ?? this
  }

  /** The message that was not sent is in its own chat again. */
  private giveBack(tab: PaneChat, draft: ChatDraft | undefined): void {
    if (!draft) return
    if (tab.resuming?.draft === draft) tab.resuming = undefined
    // One that nothing was sent in is only known by its run.
    const run = tab.sessionId === undefined ? undefined : this.manager?.getRun(tab.runId ?? '')
    const preview = tab.conversation && this.botPreviews.get(tab.conversation)
    const id = this.openTabs ? preview?.owner.runId ?? this.chatIdOf(run, tab) : undefined
    if (tab === this.chatTab) this.screen?.composer.restore(draft)
    else {
      // A tab that was not shown yet may have a text on the device.
      tab.draft = joinDrafts([draft, id === undefined ? tab.draft : this.drafts.get(id), this.savedDraftOf(tab)])
      if (id !== undefined && tab.draft) this.drafts.set(id, tab.draft)
      this.saveDraft(tab)
    }
    if (this.selectedTab() === tab.id) {
      this.screen?.composer.focus()
      return
    }
    // Where a new chat is started, nothing is seen of what waits for it.
    if (id && this.openTabs?.ids.includes(id)) return
    notifyNotSent(tab)
  }

  /** A chat that was stopped is let go of: what its AI never got is in its tab, which is back when it was closed. */
  private keepUndelivered(record: AiRunRecord, notified = false): void {
    if (closedHere.has(record)) return
    const identity = this.currentBot()
    // This board already saved the waiting rows in closeBot. Only a different board needs the replay.
    if (identity && this.closedRun === record.id) return
    if (identity && this.chatTab?.runId === record.id && this.closedRun !== record.id) {
      // Another board may already have saved this run when its tab was closed.
      const id = this.chatIdOf(record, this.chatTab)
      const copy = this.manager?.stoppedBot?.(identity, record.id) ?? this.botCopies().find(c =>
        c.owner.runId === id && c.owner.host === record.host && c.owner.sessionId === record.sessionId)
      if (copy) return this.showBotCopy(copy, record)
    }
    const views = [...openViews]
    const conversation = this.manager?.getConversation(record.id)
    const bot = conversation && this.originOf(record, conversation).bot
    const id = conversation && this.chatIdOf(record, conversation)
    // Where it is on screen, was closed, or has a tab; otherwise on the right, which shows a tab for it, or with its Bot.
    const pane =
      views.find(({ chatTab }) => chatTab?.runId === record.id) ??
      views.find(({ closedRun }) => closedRun === record.id) ??
      views.find((view) => (view.openTabs ? id && view.openTabs.ids.includes(id) : view.chatTabOf(record.id))) ??
      views.find(({ onlyBot }) => !onlyBot) ??
      views.find(({ onlyBot }) => onlyBot && onlyBot.room === bot)
    if (pane !== this) {
      if (!notified) pane?.keepUndelivered(record)
      return
    }
    // Only this pane takes the stopped run's messages when it opens the chat again.
    for (const view of views) {
      if (view === this) continue
      const other = view.chatTabOf(record.id)
      if (other) other.conversation = undefined
    }
    const closer = views.find((view) => view !== this && view.closedRun === record.id)
    if (closer) {
      closer.closedRun = undefined
      this.closedRun = record.id
    }
    // The one on screen is asked once it is left. A copy that is open is not the chat.
    if (this.chatTab?.runId === record.id && !this.chatTab.recovery) {
      if (closer && conversation?.undelivered) notifyNotSent(this.chatTab)
      return
    }
    if (!conversation) return
    const keepQueue = !views.some((view) => view.closedRun === record.id) && (conversation.sessionId !== undefined || !!record.taskPath)
    const isUnsent = !!conversation.undelivered
    const draft = this.takeDraft(conversation, keepQueue, record.id)
    if (!draft && !conversation.queue.length) {
      if (isUnsent) notifyNotSent({ title: titleOf(record.taskName, conversation) })
      return
    }
    if (!draft && this.isKeptApart(conversation)) return
    const tab = this.tabOf({ kind: 'run', runId: record.id, record }, conversation)
    tab.title ||= this.botOf(tab.origin ?? {})?.name ?? titleOf(record.taskName, conversation)
    if (keepQueue) {
      if (tab.conversation?.phase.kind === 'ended') conversation.takeQueue(tab.conversation)
      tab.conversation = conversation
      if (tab === this.chatTab && this.screen) {
        this.unwatchQueue?.()
        this.unwatchQueue = conversation.onChange(() => this.scheduleDraw())
        // The same IDs in a different queue need new button handlers.
        this.screen.queueEl.dataset['drawn'] = ''
      }
    }
    if (conversation.isBlank) tab.sessionId = undefined
    if (!draft && !this.openTabs) notifyNotSent(tab)
    else this.giveBack(tab, draft)
  }

  private async resumeAlone({ host, sessionId, cwd, title }: ChatToResume, emptyBot?: BotIdentity): Promise<string | null> {
    if (sessionId === undefined) {
      new Notice(t('aiChat.notStartedAnew', 'The task could not be started again, so your message was not sent.'))
      return null
    }
    const record = await this.manager?.resumeAgentSession({ host, sessionId, cwd, name: title, ...(emptyBot && { emptyBot }) })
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
    this.surface?.dispose()
    this.surface = undefined
    this.noImages.clear()
    this.manager = this.host.manager()
    const drafts: DraftPort | undefined = this.manager
    if (!this.onlyBot && drafts?.draftGrant) {
      this.surface = drafts.registerDraftSurface?.(this, () => {
        const tab = this.chatTab
        const retry = tab?.unsaved?.retry
        // A stopped first write can be retried only on the original, still visible tab.
        // Keep it outside currentDraftTab so it never acquires editing or sending rights.
        if (tab && retry?.initial && !this.onlyBot && openViews.has(this) && !this.terminal &&
            this.contentEl.hasClass('is-chat') && this.paneTabs.includes(tab) && !tab.origin?.bot &&
            this.manager === drafts && this.host.manager() === drafts && this.closePort() === retry.port &&
            tab.runId === retry.owner.runId && tab.record?.id === tab.runId && tab.host === retry.owner.host) return tab
        return this.currentDraftTab()
      })
    }
    // AI was turned off: what was on its way is not sent any more.
    for (const tab of this.closed) if (tab.resuming && tab.resuming.manager !== this.manager) {
      if (tab.resuming.saved) tab.resuming = undefined
      else this.giveBack(tab, tab.resuming.draft)
    }
    // No list has a chat that was stopped before its AI kept it: only its tab leads to what was written.
    for (const tab of this.manager ? this.closed : []) {
      if (tab.sessionId !== undefined || this.manager?.getRun(tab.runId ?? '')) continue
      this.closed.delete(tab)
      this.paneTabs.push(tab)
    }
    this.followTerminals()
    this.unwatchManager =
      this.manager?.onChange((record, change) => {
        // keepThread copies the origin when the first message receives a session number.
        const origin = record.origin
        if (this.onlyBot?.currentBot && origin?.bot === this.onlyBot.room && !origin.botOwner &&
            record.mode === 'chat' && record.status === 'running' && !record.sessionId &&
            !this.manager?.isResumedChat(record.id)) {
          const owner = this.ownerAtStart(record)
          if (owner) origin.botOwner = owner
        }
        if (this.resumingBot?.runId === record.id && record.status === 'stopping') this.resumingBot.stopped = true
        const tab = this.chatTabOf(record.id)
        if (tab?.recovery && !tab.beforeFirst) this.refreshCopy(tab)
        // The chats from before a restart are read after the screen is there.
        this.followRuns()
        if (change === 'persisted' && record.status === 'stopped') this.keepUndelivered(record, true)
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

  private followRuns(): void {
    if (!this.onlyBot || !this.openTabs || this.chatTab?.resuming || this.shown?.kind === 'run') return
    this.isFollowing = true
    if (this.openTabs.isUntouched) this.showTabs(this.onlyBot.room)
    else if (this.runOf(this.openTabs.active)) this.openTab(this.openTabs.active)
    this.isFollowing = false
  }

  /** A send can still be looking up its task after the whole pane closed. */
  static resumingAfterClose(app: App, manager: AiTaskManager) {
    return [...(closedTabs.get(app) ?? [])]
      .filter((tab) => !tab.isEnded && tab.resuming?.manager === manager)
      .map((tab) => ({
        host: tab.host, sessionId: tab.sessionId ?? tab.conversation?.sessionId, record: tab.record,
        show: async () => {
          const view = await showAiChats(app)
          if (tab.item) await view?.openPast(tab.item)
          else if (tab.runId) view?.openRun(tab.runId)
        },
      }))
  }

  /** Open conversations only. A hidden tab keeps its draft outside the composer. */
  openChatTabs() {
    return this.paneTabs.filter((tab): tab is PaneChat => tab.kind === 'chat').map((tab) => ({
      host: tab.host, sessionId: tab.sessionId ?? tab.conversation?.sessionId, record: tab.record,
      conversation: tab.conversation, resuming: !!tab.resuming,
      draft: tab === this.chatTab ? this.screen?.composer.draft : tab.draft,
      show: () => this.openPaneTab(tab.id),
      close: () => this.dropTab(tab),
    }))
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

function isShownElsewhere(runId: string, here: ChatView): boolean {
  return [...openViews].some((view) => view !== here && view.isShowing(runId))
}

/** To a Bot, in a chat that may be on no screen now. */
function isHalfWritten(runId: string): boolean {
  return [...draftsOf.values()].some((drafts) => drafts.has(runId))
}

function stateOf(record: AiRunRecord, conversation: ChatConversation): ActiveChat['state'] {
  return wasCutOff(record) || conversation.phase.kind === 'interrupted' ? 'interrupted' : chatActivity(conversation)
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

function notifyNotSent({ title }: Pick<PaneChat, 'title'>): void {
  new Notice(t('aiChat.notSent', 'Your message to “{name}” was not sent. It is still there when you open the chat again.', { name: title }))
}

function notifyNoGrant(): void {
  new Notice(t('aiChat.unsent.readOnly', 'This tab cannot edit the saved text. Check the original conversation.'))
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
