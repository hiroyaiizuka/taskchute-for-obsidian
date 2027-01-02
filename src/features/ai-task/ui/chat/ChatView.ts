import { ItemView, Menu, Notice, debounce, type App, type WorkspaceLeaf } from 'obsidian'
import { t } from '@/i18n'
import { VIEW_TYPE_AI_CHAT, type TaskChuteSettings } from '@/types'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import { chatActivity } from '@/features/ai-task/chat/chatActivity'
import { ChatCommandStore, type ChatConnectionState } from '@/features/ai-task/chat/ChatCommandStore'
import { deliveryWarning, joinDrafts, type ChatConversation, type ChatDraft, type ChatPhase, type WaitingWord } from '@/features/ai-task/chat/ChatConversation'
import { readDraft, threadAnswerKey, threadDraftKey, writeDraft, type SavedDraft } from '@/features/ai-task/chat/ChatDraftStore'
import { AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import { bound } from '@/features/ai-task/chat/ChatLearner'
import type { PastRecord } from '@/features/ai-task/chat/PastChats'
import { chatName } from '@/features/ai-task/chat/chatName'
import type { ChatItem } from '@/features/ai-task/chat/ChatTranscript'
import { botChatWords } from '@/features/bot/botChatWords'
import { botDrafts, botWords, botWordsWaiting, isHalfWritten, noDrafts, takeWordsBefore, type BotDrafts } from '@/features/bot/BotDrafts'
import { BotHomeChat } from '@/features/bot/BotHomeChat'
import type { BotWordChat } from '@/features/bot/botWord'
import { NEW_CHAT, OpenChatTabs, type BlankChat } from '@/features/ai-task/chat/openChatTabs'
import { onUnstarted, takeUnstarted } from '@/features/ai-task/chat/wordsLeftInBotChats'
import { CurrentChatScreen } from '@/features/ai-task/chat/chatScreen'
import { moveOrigin, threadKey, type ChatOrigin, type ChatThread } from '@/features/ai-task/chat/ChatThreadStore'
import type { SharedChat, SharedChatStore } from '@/features/ai-task/chat/SharedChatStore'
import { wasCutOff } from '@/features/ai-task/chat/wasCutOff'
import { splitReply } from '@/features/ai-task/chat/replyBlocks'
import { defaultChatSessionArgs, getAcpAgent } from '@/features/ai-task/acp/acpAgents'
import { agentText, chatAgentName, dayAndTime, modeWithoutRecord } from '@/features/ai-task/chat/chatWording'
import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { readAiTaskConfig } from '@/features/ai-task/services/AiTaskFrontmatterReader'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import { normalizeFolder, type AgentSessionListItem } from '@/features/ai-task/sessions/AgentSessionHistory'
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
import { interruptedCard, setupCard, signInCard, unreadCard, type ChatCardHost } from './ChatCards'
import { chatLaunchSettings, choicesOf, type ChatChoice, type NextMode } from '@/features/ai-task/chat/chatLaunchSettings'
import { ChosenModes } from '@/features/ai-task/chat/ChosenModes'
import { promiseMode, startingMode } from './chatModeText'
import { localChat, type LocalChat } from './LocalChat'
import { ChatComposer } from './ChatComposer'
import { chatModelDefaults, type ChatModelSelection } from './ChatModelPicker'
import { ChatList, type ActiveChat, type ChatPlace, type ElsewhereChat, type KnownChats } from './ChatList'
import { ChatMessages, drawChatGreeting, workingRow } from './ChatMessages'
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
  cancelStart?(record: AiRunRecord): Promise<void>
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

type CancelQuestion = (owns: () => boolean) => Promise<boolean>

export interface FixedThread {
  questions?: HTMLElement
  readonly questionCount?: number
  pendingQuestion?(): CancelQuestion | undefined
  id: string
  project: string
  permission: (card: HTMLElement, item: Extract<ChatItem, { kind: 'permission' }>) => void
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
  /** Its folder. */
  room: string
  createdAt?: string
  chatsChanged?(): void
  currentBot?(): { id: string; room: string; createdAt: string } | undefined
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
  /** `shown` is the permission a new chat shows when this is pressed. The copy does not say which one it was written under. */
  prepareFirst?(recovered: Recovery, tab: object, row: Row, shown?: ChatChoice): {
    cancel(): void
    /** Why it was not handed over, and the permission its AI started in. */
    send(): Promise<{ reason: string; started: ChatChoice } | undefined>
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
  listIdentity?: symbol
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
  /** Of a chat with a Bot. What it would start with is kept on the device until something is said, and is read there: another pane may have changed it. */
  unsaid?: 'kept' | 'lost' | 'over'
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
  modelSource?: ChatConversation
  origin?: ChatOrigin
  /** Of a past chat. */
  item?: AgentSessionListItem
  /** What was being written when another tab was opened. */
  draft?: ChatDraft
  returnedFrom?: Pick<AiRunRecord, 'id' | 'cwd'>
  /** Its text as this tab last read or wrote it on the device; absent until then. */
  saved?: SavedDraft
  sendingThreadDraft?: { original: string; saved: SavedDraft; edited: string; cancel?: () => ChatDraft }
  /** The message a past chat is being started again with, and by whom. */
  resuming?: { draft: ChatDraft; manager: AiTaskManager; under?: NextMode; held?: symbol; cancelSettings?: () => void; cancel?: () => Promise<void> }
  checking?: 'pending' | 'failed'
  /** The permission last named under its input for a past chat. Undefined once the real one is on screen. */
  named?: NextMode
  /** × was pressed meanwhile: it is ended once it has started, as its timer is that run's by then. */
  isEnded?: boolean
}

/** Send now belongs to the original queue even when this tab shows another run. */
function startingDraft({ resuming }: PaneChat): ChatDraft | undefined {
  return resuming?.held ? undefined : resuming?.draft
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

/** Differs whenever the composer has another permission to show. Before it is connected only what the person chose hurries. */
function shownPermission({ phase, permissionChange, modeNow, nextMode }: ChatConversation): string | undefined {
  const isConnected = phase.kind === 'idle' || phase.kind === 'working'
  if (!isConnected && phase.kind !== 'signIn' && !permissionChange && !nextMode?.isPicked) return undefined
  return JSON.stringify([isConnected || phase, permissionChange, modeNow, nextMode])
}
const LIVE = new Set<AiRunRecord['status']>(['starting', 'running', 'stopping'])
/** See ChatView.closed. By what all panes of the kind share: in the middle, the drafts of its Bot. */
const closedTabs = new WeakMap<App | BotDrafts, Set<PaneChat>>()
/** A fresh sidebar run can outlive its tab, even when there was no draft to keep. */
const unsentChoices = new WeakMap<ChatConversation, BlankChat>()
/** A resumed chat can display the first message before its agent has received it. */
const openingMessages = new WeakMap<ChatConversation, { item: ChatItem; returned: boolean }>()
/** The past chats on screen of which not all could be read. */
const unread = new WeakMap<ChatConversation, { isPart: boolean; isReading?: boolean }>()
/** Where a past chat was last looked for, and what is certain of its file. */
const lookedFor = new WeakMap<ChatConversation, { item: AgentSessionListItem; file?: PastRecord['file'] }>()

/** Those that are open, to leave alone the empty chat another one shows. */
const openViews = new Set<ChatView>()
interface CheckedTask {
  task: ChatToResume & { taskPath: string }
  starting: boolean
}
const checkedTasks = new WeakMap<ChatConversation, CheckedTask>()
/** The chats of before a restart whose permission was looked for. */
const learning = new WeakMap<ChatConversation, Promise<void>>()

/** What was written under the permission of `shown` is not handed to `chat` in another. */
function holdForMode(chat: ChatConversation, { nextMode: shown }: Pick<ChatConversation, 'nextMode'>): void {
  if (shown?.value && shown.value !== chat.modeNow?.value) chat.promisedMode ??= shown
}

/** For the chat of a task that goes on without it: full access was given to the task, so there it asks. */
function withoutFullAccess(host: AiTaskHost, mode: NextMode | undefined): NextMode | undefined {
  return mode?.value && mode.value === getAcpAgent(host).modes?.['skip-permissions'] ? modeWithoutRecord(host, false) : mode
}

/** Nothing is handed over yet: what was kept of the chat of a task holds until that is in `mode`. */
async function goOnIn(chat: ChatConversation, mode: NextMode): Promise<void> {
  const { phase, modeNow } = chat
  const option = chat.options.find(({ category }) => category === 'mode')
  if (!option || (phase.kind !== 'idle' && phase.kind !== 'working')) chat.goOnIn(mode)
  else if (modeNow?.value !== mode.value) await chat.setOption(option.id, mode.value, 'handoff')
}
interface Launch {
  result: Promise<AiRunRecord | undefined>
  users: Set<PaneChat>
}

const connecting = new WeakMap<AiTaskManager, Map<string, Launch>>()

/** Checking settings and submitting a message must join the same launch, including its task timer. */
function shareLaunch(manager: AiTaskManager, tab: PaneChat, host: AiTaskHost, session: string, cwd: string,
  start: () => Promise<AiRunRecord | undefined>): Launch {
  const key = JSON.stringify([host, session, normalizeFolder(cwd)])
  const pending = connecting.get(manager) ?? new Map<string, Launch>()
  const existing = pending.get(key)
  if (existing) {
    existing.users.add(tab)
    return existing
  }
  const result = start().catch(error => {
    notifyFailure(error)
    return undefined
  }).finally(() => pending.delete(key))
  const launch = { result, users: new Set([tab]) }
  connecting.set(manager, pending.set(key, launch))
  return launch
}
/** The chat that was last left for a fresh one, in any pane. Only it is still announced. */
const lastRestarted = new WeakMap<BotDrafts, string>()
/** Its AI has nothing of it, and no number leads to it. */
const isUnnumbered = ({ isBlank, sessionId }: ChatConversation): boolean => isBlank || sessionId === undefined
/** The person knows that something waits in the chat of these. */
const toldOfWaiting = new WeakSet<AiRunRecord>()
/** How long the files of an AI may take until it is too late to announce it. */
const HISTORY_WAIT_MS = 5_000
/** The last Home launch can end before the manager has a thread for it. */
const homeLaunch = new WeakMap<BotDrafts, { id: string; host: AiTaskHost; picked: boolean }>()

/** What one pane cannot do must not keep the others from changing over. */
function attempt(step: () => void): void {
  try {
    step()
  } catch (error) {
    console.error('[ChatView] Could not finish changing the home chat', error)
  }
}

function combineBotDrafts(drafts: readonly (ChatDraft | undefined)[]): ChatDraft | undefined {
  const seen = new Set<string>()
  const unique = drafts.filter((draft): draft is ChatDraft => {
    if (!draft || !isWritten(draft)) return false
    const key = JSON.stringify([draft.text, !!draft.hadImages, draft.attachments])
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  return joinDrafts(unique)
}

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
  /** What was on screen last, to go back to from the list: a tab, or the id of a chat of another device. */
  private lastShown?: PaneChat | TerminalTab | string
  private shown: Shown | null = null
  private conversation: ChatConversation | null = null
  /** The chat of another device on screen, instead of `shown`. */
  private elsewhere: SharedChat | null = null
  private stopClearance?: () => void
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
  private sendingHeld?: { tab: PaneChat; message: symbol }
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
  private readonly home?: BotHomeChat
  private get homeDefault(): AiTaskHost | undefined { return this.home?.defaultHost }
  private readonly openTabs: OpenChatTabs | null
  /** What is half written to this Bot. In the other chats it stays with the tab. */
  private readonly drafts: BotDrafts
  /** The input on screen, in `drafts`. */
  private writing?: string
  /** Of `drafts`: what is sent from here, until a run takes it. */
  private sender = ''
  /** The chat whose waiting messages are in this pane. Another pane with the same chat does not have them as well. */
  private waitingOf?: string
  /** The chat on screen makes way for another one, and its input goes along. */
  private keepsInput = false

  constructor(
    leaf: WorkspaceLeaf,
    private readonly host: ChatViewHost,
    private readonly onlyBot?: OnlyBot,
    private readonly thread?: FixedThread,
  ) {
    super(leaf)
    this.openTabs = onlyBot ? new OpenChatTabs(host.app, onlyBot.id) : null
    this.drafts = onlyBot ? botDrafts(host.app, onlyBot) : noDrafts()
    if (onlyBot) takeWordsBefore(host.app, onlyBot)
    this.currentScreen = new CurrentChatScreen(host.app)
    if (onlyBot) {
      this.home = this.botViews()[0]?.home ?? new BotHomeChat(host.app, onlyBot, this.newHomeId(), this.defaultBotHost())
    }
    const kind = onlyBot || thread ? this.drafts : host.app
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
    this.sender = this.drafts.enter()
    if (this.thread) {
      this.contentEl.addClass('is-only-chat')
      this.chatEl = this.contentEl.createDiv('ai-chat__chat').createDiv('ai-chat__body')
      this.watchManager()
      try {
        const saved = readDraft(this.host.app, threadAnswerKey(this.thread.id))
        if (saved.text) {
          const value: unknown = JSON.parse(saved.text)
          if (!Array.isArray(value) || typeof value[0] !== 'string' || !Number.isInteger(value[1])) throw Error()
          this.answer = { saved, draft: { text: value[0], attachments: [] }, edit: !!value[1] }
        }
      } catch {
        new Notice(t('aiChat.unsent.readFailed'))
      }
      await this.openShared(this.thread.id)
      if (openViews.has(this) && !this.conversation && !this.elsewhere) {
        this.chatEl.createDiv({ text: t('aiChat.unsent.readFailed') })
      }
      return
    }
    const unwatchBots = this.host.bots?.()?.onBotsChanged?.(() => {
      if (!openViews.has(this)) return
      this.followTerminals()
      this.refreshHomeAi()
      this.drawTabs()
    })
    if (unwatchBots) this.register(unwatchBots)
    if (this.onlyBot !== undefined) {
      this.takeUnstarted()
      this.register(onUnstarted(() => this.takeUnstarted()))
      this.contentEl.addClass('is-only-chat')
      this.tabs = new ChatTabs(this.contentEl, {
        tabs: () => this.chatTabs(),
        active: () => this.terminal ?? this.openTabs?.active ?? NEW_CHAT,
        open: (id) => this.openTab(id),
        close: (tab) => void this.closeTab(tab),
        add: (button) => this.openAddMenu(button),
        restart: id => void this.finishBotChat(id, true),
        drawEnd: this.onlyBot.drawEnd?.bind(this.onlyBot),
      })
      const chat = this.contentEl.createDiv({ cls: 'ai-chat__chat' })
      this.chatEl = chat.createDiv({ cls: 'ai-chat__body' })
      this.terminalsEl = chat.createDiv({ cls: 'ai-chat__terminals' })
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
      wayBack: () => this.wayBack(),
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
      archiveChanged: () => {
        for (const view of openViews) if (view.onlyBot && view.manager === this.manager) view.renderBotTabs()
      },
      known: () => this.knownChats(),
      elsewhere: () => this.elsewhereChats(),
      projectName: (path) => this.host.projectName(path) ?? '',
      goalName: (path) => this.host.goalName(path) ?? '',
      selected: () => this.selected(),
      openActive: (runId) => this.openRun(runId),
      openPast: (item) => void this.openPast(item).then((opened) => opened || this.fillScreen()),
      openElsewhere: (id) => this.openElsewhere(id),
      close: ({ runId, title }) => void this.closeChat(title, runId),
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
      this.strip?.drawListToggle()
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
    this.currentScreen.scope()
    this.register(this.currentScreen.watch(() => {
      this.currentScreen.scope()
      this.scheduleList(false)
    }))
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
    const left = this.openTabs?.active
    this.leaveChat()
    // Another pane may have the chat on screen, where the text would be seen only when it is opened again.
    if (left !== undefined) {
      this.botViews().find((view) => view.openTabs?.active === left && !view.terminal && view.screen && !isWritten(view.screen.composer.draft))?.takeLeftDraft()
    }
    // One that is starting again goes on without its pane, and has its message until then.
    if (!this.paneTabs.some((tab) => tab.kind === 'chat' && (tab.resuming || tab.local?.starting))) this.drafts.leave(this.sender)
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
    if (this.chatTab && !getEnabledAiHosts(this.host.settings()).includes(this.chatTab.host)) {
      this.chatTab.resuming?.cancelSettings?.()
    }
    if (this.host.manager() === this.manager) {
      if (this.conversation) this.screen?.composer.setOptions(this.composerOptions(this.conversation))
      return
    }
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
    this.chatTab?.resuming?.cancelSettings?.()
    this.chatTab?.initialQueue?.ticket.cancel()
    if (this.chatTab) {
      this.chatTab.initialQueue = undefined
      this.chatTab.initialTab = undefined
    }
    this.cancelCopyEdit?.()
    this.selectedGrant = undefined
    this.surface?.release()
  }

  // Send now selected this row before the task started. Its tab may now be in the background.
  private selectedForSend(): PaneChat | undefined {
    const tab = this.sendingHeld?.tab
    return tab && !tab.isEnded && this.paneTabs.includes(tab) && openViews.has(this) &&
      this.manager === this.host.manager() ? tab : this.currentDraftTab()
  }

  // Only a person selecting the displayed row may acquire a grant.
  private selectDraft(tab: PaneChat, record: AiRunRecord): boolean {
    const manager = this.manager
    // A chat that began in this tab is put down once its AI has named it.
    const thread = manager?.getChatThreads()?.find(tab.host, tab.sessionId)
    if (thread && tab.origin && !('id' in tab.origin) && thread.goal === tab.origin.goal && thread.project === tab.origin.project &&
        thread.task === tab.origin.task && thread.bot === tab.origin.bot) tab.origin = thread
    if (!manager?.draftGrant || !this.surface || !record.sessionId || this.selectedForSend() !== tab ||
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
    this.selectedGrant = () => this.selectedForSend() === tab && this.manager === manager &&
      manager.draftGrant?.(tab, grant) === generation
    return true
  }

  // --- what is not sent, on this device ---

  private draftSaveFailed = false

  /** Follows the text and the id of the tab; writes only when one of them is another. */
  private saveDraft(tab: PaneChat, writing = tab === this.chatTab && this.screen ? this.screen.composer.draft : tab.draft): void {
    if (this.onlyBot || tab.recovery || tab.unsaved || tab.beforeFirst) return
    const sending = tab.sendingThreadDraft
    if (sending && sending.saved !== tab.saved) return
    // What waits for its AI to start is not with the chat yet.
    const text = joinDrafts([startingDraft(tab), ...(tab.local?.submitted ?? []), writing])?.text ?? ''
    const next = { id: this.rememberedId(tab), text: text.trim() ? text : '' }
    const { saved } = tab
    // Keep later edits alongside the prompt until the chat saves its waiting row.
    if (sending) {
      if (next.id !== sending.saved.id) return
      sending.edited = next.text
      next.text = [sending.original, next.text].filter(Boolean).join('\n')
    }
    if (saved ? saved.text === next.text && (!next.text || saved.id === next.id) : !next.text) return
    this.keepDraftOf(tab, next)
    if (sending && tab.saved === next) sending.saved = next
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

  private isCoordinator(record: AiRunRecord, sessionId = record.sessionId): boolean {
    return record.origin?.role === 'coordinator' ||
      this.manager?.getChatThreads()?.find(record.host, sessionId)?.role === 'coordinator'
  }

  private coordinators(threads = this.manager?.getChatThreads()?.list() ?? []) {
    const local = threads.filter(thread => thread.role === 'coordinator')
    const ids = new Set(local.map(thread => thread.id))
    const sessions = new Set(local.map(thread => threadKey(thread.host, thread.sessionId)))
    for (const run of this.manager?.getRuns() ?? []) {
      if (run.origin?.role !== 'coordinator') continue
      ids.add(run.id)
      const session = run.sessionId ?? this.manager?.getConversation(run.id)?.sessionId
      if (session) sessions.add(threadKey(run.host, session))
    }
    return { ids, sessions }
  }

  openRun(runId: string): void {
    const conversation = this.manager?.getConversation(runId)
    const record = this.manager?.getRun(runId)
    if (!conversation || (record && this.isCoordinator(record, conversation.sessionId))) return
    this.show({ kind: 'run', runId, record }, conversation)
    void this.manager?.readInterrupted?.(runId)
  }

  /** A chat of the vault's projects: on this device to go on with it, one of another device to see what it wrote. */
  async openShared(id: string): Promise<void> {
    if (this.thread && id !== this.thread.id) return
    if (this.coordinators().ids.has(id) || this.sharedChat(id)?.role === 'coordinator') return
    const threads = this.manager?.getChatThreads()?.list().filter((known) => known.id === id) ?? []
    if (this.thread && threads.some(t => t.project !== this.thread?.project || t.bot || t.goal)) return
    if (!threads.length) {
      const starting = this.thread && this.manager?.getConversation(id)
      if (starting && (!starting.sessionId || starting.phase.kind !== 'ended')) {
        if (this.matchesThread(starting, true)) this.openRun(id)
        return
      }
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
    if (this.onlyBot && threads.some(thread => thread.host === 'cursor')) {
      const own = this.botThreads(true).filter(thread => thread.id === id)
      const [item] = await this.botHistory(own)
      return item
    }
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
    if (chat?.role === 'coordinator') return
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
    this.stopClearance = drawSharedChat(this.chatEl, chat, {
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
    if (chat && chat.role !== 'coordinator') this.fillElsewhere(chat)
    else {
      this.leaveChat()
      if (this.terminal === null) this.toList()
    }
  }

  private sharedChat(id: string): SharedChat | undefined {
    return this.host.sharedChats?.()?.list().find((chat) => chat.id === id)
  }

  /** Without a list, show the tab that was open last. */
  showList(): void {
    if (this.onlyBot !== undefined) {
      this.showTabs(this.onlyBot.room)
      return
    }
    this.noteShown()
    this.opening = null
    this.toList()
  }

  private noteShown(): void {
    if (!this.contentEl.hasClass('is-chat')) return
    this.lastShown = this.paneTabs.find(({ id }) => id === this.terminal) ?? this.chatTab ?? this.elsewhere?.id ?? this.opening?.tab ?? this.lastShown
  }

  /** As its tab is pressed, or the row of what has none. */
  private wayBack(): (() => void) | undefined {
    const { lastShown } = this
    if (!lastShown) return undefined
    if (typeof lastShown === 'string') {
      const chat = this.sharedChat(lastShown)
      return chat && chat.role !== 'coordinator' ? () => this.openElsewhere(lastShown) : undefined
    }
    if (this.paneTabs.includes(lastShown)) return () => void this.openPaneTab(lastShown.id)
    return lastShown.kind === 'chat' && lastShown.beforeFirst ? this.activeChats().find(({ runId }) => runId === lastShown.runId)?.recover : undefined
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
    if (pressed.tab !== this.chatTab) this.chatTab?.resuming?.cancelSettings?.()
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
          .onClick(() => {
            if (this.onlyBot) this.addBotInput(host)
            else if (bot === undefined) this.createHere(host)
            else this.openNew({ host, bot })
          }),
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
    if (this.thread) return threadDraftKey(this.thread.id)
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
    const { ids, sessions } = this.coordinators()
    const restored: PaneChat[] = []
    let active: PaneChat | undefined
    for (const id of tabs.ids) {
      const record = runs.get(id)
      if (sessions.has(id) || (id.startsWith('run:') && ids.has(id.slice(4))) ||
          (record && this.isCoordinator(record, manager.getConversation(record.id)?.sessionId))) continue
      const blank = tabs.blank(id)
      // An init event alone does not mean the agent saved a resumable chat.
      const interrupted = blank && record?.status === 'interrupted' && !record.taskPath && !record.undelivered &&
        record.events.every(({ kind }) => kind === 'init' || kind === 'stderr') ? manager.getConversation(record.id) : undefined
      const fresh = interrupted && !interrupted.undelivered && !interrupted.queue.length &&
        interrupted.items.every(({ kind }) => kind === 'notice')
      const stoppedBlank = blank && !blank.bot && missing.has(id)
      const isLeft = !record && (id.startsWith('run:') || stoppedBlank) && !!readDraft(this.host.app, id).text
      if (id.startsWith('new:') || fresh || isLeft) {
        let tab = this.paneTabs.find((each): each is PaneChat => each.kind === 'chat' && each.id === id)
        if (!tab) {
          const previous = fresh && record ? [...this.closed].find((each) =>
            each.runId === record.id && each.draft && !each.resuming && !each.conversation?.queue.length) : undefined
          const settings = this.host.settings()
          const savedHost = record?.host ?? id.split(':')[stoppedBlank ? 0 : 1]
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
    if (tab.record && tab.conversation?.phase.kind === 'ended' && tab.conversation.sessionId === undefined &&
        this.keepsQueue(tab.conversation, tab.record)) {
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
      const failedStart = tab.local?.attempted && !tab.local.starting
      if (isDiscarded && !failedStart && tab.returnedFrom && !this.onlyBot && !tab.origin?.bot) {
        const draft = this.boxOf(tab)
        if (draft && (draft.text.trim() || attachedTo(draft, 'note'))) {
          const { id: runId, cwd } = tab.returnedFrom
          const kept = this.manager?.keepWithoutNumber?.({ runId, cwd, host: tab.host, project: tab.origin?.project, isStopped: true }, draft)
          if (kept === 'saved') notifyNotSent(tab)
          else if (!await this.confirmLoss([draft.text])) return
          if (attachedTo(draft, 'image')) new Notice(t('aiChat.unsent.imagesLost', 'Images were not saved. Attach them again before sending.'))
          if (this.chatTab === tab) this.leaveChat()
          tab.draft = undefined
          tab.returnedFrom = undefined
        }
      }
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
      if (this.terminal === tab.id) {
        this.hideTerminal()
        if (this.openTabs && !this.shown) this.openTab(this.openTabs.active)
      }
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
    const opening = tab.sendingThreadDraft?.cancel?.()
    if (opening) this.paneOf(tab).giveBack(tab, opening)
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
    if (this.thread) return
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
  private ownsTerminal(botId?: string): boolean {
    // Closing a pane leaves the shell with its Bot. Losing the Bot makes the sidebar responsible.
    const owner = botId && this.host.bots?.()?.hasTerminalTabs?.(botId) ? botId : undefined
    return owner === this.onlyBot?.id
  }

  private followTerminals(): void {
    if (this.thread) return
    const shells = (this.manager?.getRuns() ?? []).filter(({ host, mode, terminalBotId }) =>
      host === 'shell' && mode === 'terminal' && this.ownsTerminal(terminalBotId))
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
    this.renderBotTabs()
    this.drawPaneTabs()
  }

  private drawPaneTabs(): void {
    this.noteShown()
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

  private blockedBotWindow(): boolean {
    if (!this.onlyBot) return false
    const main = this.host.app.workspace.rootSplit?.doc ?? this.contentEl.ownerDocument
    if (this.terminalsEl.ownerDocument === main && (this.leaf?.getContainer?.().doc ?? main) === main) return false
    new Notice(t('aiChat.mainTerminal', 'Open this terminal in the main window.'))
    return true
  }

  private openTerminal(): void {
    if (!openViews.has(this) || this.blockedBotWindow() || !this.botMatches(this.onlyBot?.room)) return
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
      const { id } = manager.startShellSession({ terminalBotId: this.onlyBot?.id, name: count === 1 ? name : `${name} ${count}` })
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
    if (!manager || !record || !this.ownsTerminal(record.terminalBotId) || this.blockedBotWindow()) return undefined
    if (known) return known
    // A split must never subscribe twice to the same live PTY or replay its answers.
    if (this.onlyBot) for (const other of openViews) {
      if (other === this || other.manager !== manager) continue
      const screen = other.terminals.get(id)
      if (!screen) continue
      if (other.blockedBotWindow()) return undefined
      other.terminals.delete(id)
      if (other.terminal === id) {
        other.hideTerminal()
        if (other.openTabs && !other.shown) other.openTab(other.openTabs.active)
        other.drawTabs()
      }
      screen.moveTo(this.terminalsEl)
      this.terminals.set(id, screen)
      return screen
    }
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
      if (sample?.program !== null || this.manager?.getRun(id)?.status !== 'running' || this.manager.getRun(id)?.terminalBotId) continue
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

  private botViews(): ChatView[] {
    return [...openViews].filter(view => view.host.app === this.host.app && view.onlyBot && view.drafts === this.drafts)
  }

  private newHomeId(): string {
    return `new:${this.defaultBotHost()}:${window.crypto.randomUUID()}`
  }

  private defaultBotHost(): AiTaskHost {
    return (this.onlyBot && this.host.bots?.()?.host(this.onlyBot.room)) ?? resolveDefaultAiHost(this.host.settings())
  }

  private refreshHomeAi(): void {
    const id = this.home?.id
    const tab = this.chatTab
    const chat = this.conversation
    if (!id || this.openTabs?.active !== id || !tab || !chat || this.terminal || !this.manager) return
    const launch = homeLaunch.get(this.drafts)
    if (!tab.local && launch?.id !== id) return
    const host = this.defaultBotHost()
    if (this.homeDefault === host) return
    const previous = this.home.defaultHost
    this.home.defaultHost = host
    if (chat.hasPickedSettings || (launch?.id === id && launch.picked) ||
        host === tab.host || hasMessages(chat) || chat.undelivered || chat.phase.kind === 'working' ||
        tab.resuming || tab.local?.starting || tab.local?.submitted.length ||
        this.manager.getChatThreads()?.list().some(thread => thread.id === id)) {
      if (!this.home.replace(id, id)) this.home.defaultHost = previous
      return
    }
    this.replaceInput(id, this.newHomeId(), { host, runId: tab.runId })
    if (this.home.id === id) this.home.defaultHost = previous
  }

  private showTabs(room: string): void {
    const { ids } = this.coordinators()
    for (const id of this.openTabs?.ids ?? []) if (ids.has(id)) this.openTabs?.close(id)
    const last = this.openTabs?.isUntouched ? this.lastChatWith(room, (status) => LIVE.has(status) || status === 'interrupted') : undefined
    if (this.home) this.openTabs?.pinHome(this.home.id)
    this.findUnsaid()
    if (last) this.openRun(last.id)
    else this.openTab(this.openTabs?.active ?? NEW_CHAT)
  }

  private chatTabs(): ChatTab[] {
    const threads = this.manager?.getChatThreads()?.list() ?? []
    const chats = (this.openTabs?.ids ?? []).map((id): ChatTab => {
      const fresh = t('aiChat.newChat', 'New chat')
      const record = this.runOf(id)
      const conversation = record && this.manager?.getConversation(record.id)
      if (id === this.home?.id) return { id, home: true, canRestart: this.homeHasConversation(id), title: t('bot.homeChat.title', 'Home chat'),
        state: record && conversation ? stateOf(record, conversation) : 'none' }
      if (!record || !conversation) return { id, title: threads.find((thread) => thread.id === id)?.name || fresh, state: 'none' }
      const isNew = !hasMessages(conversation) && !this.isOfSchedule(record)
      return { id, title: isNew && isBlank(conversation) ? fresh : titleOf(record.taskName, conversation), state: isNew ? 'none' : stateOf(record, conversation) }
    })
    for (const tab of this.paneTabs) {
      if (tab.kind === 'terminal') chats.push({ id: tab.id, title: this.drawnTerminal(tab).title, state: 'none' })
    }
    return chats
  }

  /** The id of a chat stays when it is gone on with in another run. */
  private chatIdOf(record: AiRunRecord | undefined, { host, sessionId }: Pick<PaneChat, 'host' | 'sessionId'>): string {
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

  private openTab(id: string, replay = false): void {
    this.opening = null
    if (this.paneTabs.some(tab => tab.kind === 'terminal' && tab.id === id)) return this.showTerminal(id)
    this.hideTerminal()
    if (id === this.home?.id && !this.home.available) {
      this.leaveChat()
      this.openTabs?.show(id)
      this.chatEl.createDiv({ text: t('aiChat.unsent.readFailed') })
      this.renderBotTabs()
      return
    }
    if (id.startsWith('new:') && this.onlyBot) {
      const host = AI_TASK_HOSTS.find(agent => id.startsWith(`new:${agent}:`))
      if (host) {
        this.showBotInput(id, host)
        if (!this.isFollowing) this.refreshHomeAi()
        return
      }
    }
    const run = this.runOf(id)
    if (run && (this.openTabs?.unsaid(id) || (!run.taskName && this.drafts.waiting(id).length)) && this.hasNothingSaid(run) && this.openUnsaid(id, run)) {
      if (!this.isFollowing) this.refreshHomeAi()
    } else if (run) {
      this.openRun(run.id)
      if (!this.isFollowing) this.refreshHomeAi()
    } else {
      this.leaveChat()
      this.closeViewed()
      this.openTabs?.show(id)
      void this.openPastTab(id, replay)
    }
    this.renderBotTabs()
  }

  /**
   * Its AI has no conversation that could be gone on with: Obsidian ended before anything was said. Only when that was kept
   * of the chat, and nothing that is on the device of it says otherwise.
   */
  private hasNothingSaid(record: AiRunRecord): boolean {
    const chat = record.status === 'interrupted' && this.manager?.getConversation(record.id)
    const threads = this.manager?.getChatThreads()
    return !!chat && !record.taskPath && !record.undelivered && !record.waiting?.length &&
      record.events.every(({ kind }) => kind === 'init' || kind === 'stderr') &&
      !chat.queue.some(({ deliveryWarning }) => deliveryWarning) && chat.items.every(({ kind }) => kind === 'notice') &&
      !!threads?.mayKnow && !threads.mayKnow(record.id, chat.host, chat.sessionId)
  }

  /**
   * Chats that were only begun before this was kept of them. Their record says it as surely when the AI had opened its
   * conversation and nothing came after that. One of a schedule has a name from its start. Their permission is not known:
   * one in which the person is known to have chosen it is none of them.
   */
  private findUnsaid(): void {
    // Without it they are from the release before, and stay as they are until Obsidian is opened again.
    if (!this.manager?.getChatThreads()?.mayKnow) return
    const chosen = new ChosenModes(this.host.app)
    this.openTabs?.findUnsaid((id) => {
      const run = this.runOf(id)
      const { host } = run ?? {}
      return !!host && host !== 'shell' && run?.id === id && run.taskName === '' && !this.drafts.waiting(id).length && this.hasNothingSaid(run) &&
        run.events.some((event) => event.kind === 'init' && !!event.sessionId && event.sessionId === run.sessionId &&
          chosen.modeAfter(host, event.sessionId, undefined, '') === undefined)
    })
  }

  /** As a new chat in the same place. False when that could not be saved, and everything is as it was. */
  private openUnsaid(id: string, { id: runId, host }: AiRunRecord): boolean {
    if (host === 'shell') return false
    // The same in every pane, and however often it is opened.
    const after = `new:${host}:${runId}`
    try {
      // First: without room on the device nothing else is touched.
      this.openTabs?.replace(id, after, true)
    } catch {
      return false
    }
    this.replaceInput(id, after, { host, runId })
    if (this.home?.id !== id) return true
    this.openTabs?.replace(after, id, true)
    return false
  }

  /**
   * Until something is said, what this chat would start with is kept. Its permission only changes as the person chose. When
   * the AI is in another one, or it is not known, nothing is kept until the person chooses again.
   */
  private keepUnsaid(tab: PaneChat, chat: ChatConversation): void {
    if (!this.openTabs || (!tab.runId && !tab.local) || tab.unsaid === 'over' || chat.phase.kind === 'ended') return
    if (hasMessages(chat) || chat.undelivered) return this.forgetUnsaid(tab)
    const unsaid = this.openTabs.unsaid(tab.id)
    if (unsaid) tab.unsaid = 'kept'
    const known = chat.knownMode
    if (!tab.unsaid || (!unsaid && known?.by !== 'person')) return
    let mode = unsaid?.mode
    if (known && (known.by === 'person' || !mode || known.value !== mode.value)) {
      if (known.by === 'nobody' || (known.by === 'agent' && mode)) {
        tab.unsaid = 'lost'
        this.openTabs.forgetUnsaid(tab.id)
        return
      }
      const { value } = known
      const name = chat.options.filter(({ category }) => category === 'mode').flatMap(choicesOf).find((choice) => choice.value === value)?.name ??
        (chat.promisedMode?.value === value ? chat.promisedMode?.name : undefined)
      // Full access is given by the person each time.
      mode = value === undefined || value === getAcpAgent(chat.host).modes?.['skip-permissions'] ? undefined : { value, name: name ?? value }
    }
    const current = (category: string) => chat.options.find((option) => option.category === category)?.currentValue
    const model = chat.pendingSettings?.model ?? current('model')
    const effort = chat.pendingSettings?.thought_level ?? current('thought_level')
    const next: BlankChat = {
      unsaid: true,
      mode,
      selection: !chat.hasPickedSettings ? unsaid?.selection : {
        ...(typeof model === 'string' && { model, modelSource: 'saved' }),
        ...(typeof effort === 'string' && { thought_level: effort, effortSource: 'saved' }),
      },
    }
    if (JSON.stringify(next) === JSON.stringify(unsaid)) return
    // One that is not true any more is worse than none.
    if (!this.openTabs.keepUnsaid(tab.id, next)) this.openTabs.forgetUnsaid(tab.id)
  }

  /** Also when it was begun in another pane. */
  private forgetUnsaid(tab: PaneChat): void {
    if (!this.openTabs || tab.unsaid === 'over') return
    tab.unsaid = 'over'
    this.openTabs.forgetUnsaid(tab.id)
  }

  private async openPastTab(id: string, replay: boolean): Promise<void> {
    const isWanted = (): boolean => openViews.has(this) && this.openTabs?.active === id && !this.shown && !this.terminal
    try {
      const past = await this.pastOf(id)
      if (!isWanted()) return
      if (past) await this.openPast(past, isWanted, undefined, replay)
      else if (id !== this.home?.id && this.manager?.getChatThreads()?.list().some(thread => thread.id === id)) notifyGone()
    } catch {
      if (!isWanted()) return
      new Notice(t('aiChat.unsent.readFailed'))
    }
    // Its file is gone, or nothing was ever sent in it. Without AI there is nothing to say about it.
    if (!isWanted() || !this.manager) return
    if (id === this.home?.id) {
      const launch = homeLaunch.get(this.drafts)
      const threads = this.manager.getChatThreads()?.list()
      if (launch?.id === id && threads && !threads.some(thread => thread.id === id)) {
        this.replaceInput(id, `new:${launch.host}:${window.crypto.randomUUID()}`, launch)
        return
      }
      this.unreadableHome = id
      this.chatEl.empty()
      this.chatEl.createDiv({ text: t('bot.homeChat.missing', 'The previous chat could not be read.') })
      this.renderBotTabs()
      return
    }
    this.missingChats.add(id)
    this.openTabs?.close(id)
    // The next new chat takes it.
    if (this.drafts.has(id)) notifyNotSent({ title: t('aiChat.newChat', 'New chat') })
    this.openTab(this.openTabs?.active ?? NEW_CHAT)
  }

  private botMatches(room?: string, continuing = false): boolean {
    const bot = this.onlyBot
    if (!bot?.currentBot) return true
    const current = bot.currentBot()
    return !!current && current.id === bot.id && current.createdAt === bot.createdAt &&
      current.room === bot.room && (room === bot.room ||
        (continuing && !!room && this.host.bots?.()?.name(room) === undefined))
  }

  private showBotInput(id: string, host: AiTaskHost, selection?: ChatModelSelection): void {
    if (!this.onlyBot) return
    const existing = this.paneTabs.find(tab => tab.id === id)
    const tab = existing?.kind === 'chat' ? existing : this.blankTab(id, host, { bot: this.onlyBot.room }, selection)
    if (!tab.local) return
    const unsaid = existing ? undefined : this.openTabs?.unsaid(id)
    if (unsaid?.mode) tab.local.takePick({ ...unsaid.mode, name: agentText(unsaid.mode.name) })
    if (unsaid?.selection) {
      const { model, thought_level } = unsaid.selection
      tab.local.setWantedSettings(model === undefined && thought_level === undefined ? tab.local.pendingSettings ?? {} : unsaid.selection, true)
    }
    // A parked input can predate a rename. Its draft belongs to the Bot, never the old path.
    if (tab.origin) tab.origin.bot = this.onlyBot.room
    tab.independent = true
    if (!existing) this.paneTabs.push(tab)
    this.show({ kind: 'new', tab }, tab.local)
    this.screen?.composer.focus()
  }

  private addBotInput(host: AiTaskHost, selection?: ChatModelSelection, replace?: PaneChat): void {
    const tabs = this.openTabs
    if (!tabs || !this.onlyBot || !openViews.has(this) || !this.manager) return
    const id = `new:${host}:${window.crypto.randomUUID()}`
    this.opening = null
    if (replace) {
      const started = replace.local ? replace.local.starting : !!replace.runId
      this.replaceInput(tabs.active, id, { host, selection, runId: replace.runId })
      if (started && this.chatTab?.id === id && this.chatTab.local) this.startInput(this.chatTab)
      return
    }
    if (tabs.ids.includes(NEW_CHAT)) {
      tabs.replace(NEW_CHAT, `new:${this.defaultBotHost()}:${window.crypto.randomUUID()}`)
    }
    this.moveReturnedDraft(id, host)
    this.showBotInput(id, host, selection)
  }

  /** Starting a run keeps this composer. Changing AI replaces it along with the other panes. */
  private replaceInput(before: string, after: string, blank?: {
    host: AiTaskHost; selection?: ChatModelSelection; runId?: string
  }): void {
    const isHome = this.home?.id === before
    // As Home, a chat that was opened again is in every pane.
    const wasHome = isHome || [before, after].some(id => this.openTabs?.unsaid(id))
    if (isHome && !this.home.replace(before, after)) {
      new Notice(t('aiChat.unsent.readFailed'))
      return
    }
    if (isHome && blank) {
      const launch = homeLaunch.get(this.drafts)
      const picked = !!blank.selection || (launch?.id === before && launch.picked)
      homeLaunch.set(this.drafts, { id: after, host: blank.host, picked })
    }
    this.drafts.move(before, { id: after, host: blank?.host })
    const views = wasHome ? this.botViews() : [this]
    const left = new Set<ChatView>()
    for (const view of views) {
      if (view !== this || blank) {
        if (view.openTabs?.active === before && !view.terminal) {
          view.keepsInput = true
          view.leaveChat()
          left.add(view)
        }
        view.paneTabs = view.paneTabs.filter(tab => tab.id !== before)
      }
      view.openTabs?.replace(before, after)
    }
    if (blank?.runId) {
      const run = this.manager?.getRun(blank.runId)
      if (run && LIVE.has(run.status)) this.manager?.stopRun(run.id)
      else if (run) this.manager?.releaseRun?.(run.id)
    }
    for (const view of left) {
      if (view === this) continue
      view.isFollowing = true
      view.openTab(after)
      view.isFollowing = false
      view.inputMoved()
    }
    if (blank) this.showBotInput(after, blank.host, blank.selection)
    this.inputMoved()
    for (const view of views) view.renderBotTabs()
  }

  /** The chat of a schedule that did not start leaves no tab. What the user wrote in it waits in the home chat, in one pane. */
  private takeUnstarted(): void {
    const { home, onlyBot } = this
    if (!home || !onlyBot || !openViews.has(this)) return
    for (const { runId, words } of takeUnstarted(onlyBot.id)) {
      const views = this.botViews()
      const shown = views.filter((view) => view.openTabs?.active === runId && !view.terminal)
      // The pane that opens now has drawn nothing yet.
      for (const view of shown) if (view.tabs) view.leaveChat()
      const written = combineBotDrafts([words, ...this.drafts.waiting(runId).map(({ draft }) => draft), this.drafts.get(runId)])
      for (const view of views) {
        view.paneTabs = view.paneTabs.filter((tab) => tab.kind !== 'chat' || tab.runId !== runId)
        view.openTabs?.close(runId)
      }
      // Who closed it was asked about what they wrote.
      const isWanted = !views.some((view) => view.closedRun === runId)
      this.drafts.gather(runId, { id: home.id, host: this.drafts.hostOf(runId) ?? this.defaultBotHost() }, isWanted ? written : undefined, true)
      views.find((view) => view.openTabs?.active === home.id && !view.terminal && view.screen)?.takeLeftDraft()
      for (const view of shown) {
        if (view.tabs) view.openTab(home.id)
        else view.openTabs?.show(home.id)
      }
      this.renderBotTabs()
    }
  }

  /** Only an explicit new chat may take a message from a session the AI never kept. */
  private moveReturnedDraft(id: string, host: AiTaskHost): void {
    const threads = this.manager?.getChatThreads()?.list() ?? []
    const views = this.botViews()
    this.drafts.takeClosed({ id, host }, (chat) => chat.id !== this.home?.id && !this.runOf(chat.id) && !views.some(({ openTabs }) => openTabs?.ids.includes(chat.id)) &&
      (!chat.sessionId || views.some(({ missingChats }) => missingChats.has(chat.id)) || !threads.some((thread) => thread.id === chat.id)))
  }

  private unconfirmedPictures(record?: AiRunRecord) {
    const chat = record && this.manager?.getConversation(record.id)
    const rows = chat?.queue.filter(d => d.deliveryWarning && (d.hadImages || attachedTo(d, 'image')))
    if (!chat || !rows?.length || this.originOf(record, chat).bot === undefined) return
    return async () => {
      if (!await this.confirmLoss(rows.map(d => d.text))) return false
      // A second pane may still be showing the same queue.
      for (const row of rows) chat.unqueue(row.id)
      return true
    }
  }

  private async closeTab(tab: ChatTab): Promise<void> {
    if (this.paneTabs.some(each => each.kind === 'terminal' && each.id === tab.id)) return this.closePaneTab(tab.id)
    await this.closeBotChat(tab.id)
  }

  private homeHasConversation(id: string): boolean {
    if (!id || !this.onlyBot || this.home?.id !== id) return false
    if (this.unreadableHome === id) return true
    if (this.manager?.getChatThreads()?.list().some(thread => thread.id === id)) return true
    const record = this.runOf(id)
    const chats = new Set<ChatConversation>()
    const live = record && this.manager?.getConversation(record.id)
    if (live) chats.add(live)
    for (const view of this.botViews()) {
      if (view.unreadableHome === id) return true
      if (view.openTabs?.active === id && !view.terminal && view.conversation) chats.add(view.conversation)
      for (const tab of view.paneTabs) {
        if (tab.kind !== 'chat') continue
        if (tab.id !== id && (!record || tab.runId !== record.id) && this.chatIdOf(undefined, tab) !== id) continue
        if (tab.local?.submitted.length || tab.resuming) return true
        if (tab.conversation) chats.add(tab.conversation)
      }
    }
    for (const chat of chats) {
      if (hasMessages(chat) || chat.undelivered || chat.phase.kind === 'working' ||
          chat.items.some(({ kind }) => kind === 'reply' || kind === 'tool') ||
          chat.waitingForSave(true).length > 0) return true
    }
    return false
  }

  /** Each pane owns its input. A run and its waiting messages can be drawn in several panes. */
  private botCloseState(id: string, restart = false) {
    const record = this.runOf(id)
    const chat = record && this.manager?.getConversation(record.id)
    const chats = new Set<ChatConversation>()
    if (chat) chats.add(chat)
    const carried: (ChatDraft | undefined)[] = restart ? [this.drafts.get(id)] : []
    const drafts: (ChatDraft | undefined)[] = restart ? [] : [this.drafts.get(id)]
    let working = !!record && !!chat && stateOf(record, chat) !== 'interrupted' && chatActivity(chat) !== 'idle'
    for (const view of this.botViews()) {
      // Starting fresh also changes the Home under a terminal.
      const visible = view.openTabs?.active === id && (restart || !view.terminal)
      if (visible) {
        if (restart) carried.push(view.screen?.composer.draft)
        else drafts.push(view.screen?.composer.draft)
        if (view.conversation) chats.add(view.conversation)
      }
      for (const tab of view.paneTabs) {
        if (tab.kind !== 'chat') continue
        if (tab.id !== id && (!record || tab.runId !== record.id) && this.chatIdOf(undefined, tab) !== id) continue
        // A replay may show a shared transcript while the stopped queue stays on its own tab.
        if (tab.conversation) chats.add(tab.conversation)
        if (tab.local?.starting || tab.resuming) working = true
        drafts.push(startingDraft(tab), ...tab.local?.submitted ?? [])
      }
    }
    const carryDraft = restart ? combineBotDrafts(carried) : undefined
    const inputs = drafts.filter((draft): draft is ChatDraft => isWritten(draft))
    for (const each of chats) each.showWaiting(this.drafts.waiting(id))
    // One that its AI was given is in the chat as well, and closing it loses nothing.
    const rows = new Map([...chats].flatMap(c => c.waitingForSave(true).filter(row => !row.isUnknown || !row.shown || row.hadImages || attachedTo(row, 'image')).map(row => [row.id, row] as const)))
    const unknown = [...rows.values()].filter(row => row.isUnknown)
    const pictures = unknown.filter(row => row.hadImages || attachedTo(row, 'image'))
    const total = inputs.length + rows.size
    const revision = JSON.stringify([record?.id, working, inputs, [...rows.values()]])
    return { record, total, working, revision, unknown, pictures, carryDraft }
  }

  closeBotChat(id: string): Promise<void> {
    return this.finishBotChat(id, false)
  }

  private async finishBotChat(id: string, restart: boolean): Promise<void> {
    const valid = () => this.onlyBot && openViews.has(this) && this.botMatches(this.onlyBot.room) &&
      (this.home?.id === id) === restart && this.openBotIds().has(id)
    if (!valid()) return
    if (this.botViews().some(view => view.closing.has(id))) return
    this.closing.add(id)
    try {
      let state = this.botCloseState(id, restart)
      while (state.working || state.total) {
        const { total, working, pictures, unknown } = state
        const message = [
          working && t(restart ? 'bot.homeChat.restartStop' : 'bot.homeChat.stop'),
          total > 0 && t(restart
            ? (total === 1 ? 'bot.homeChat.restartOne' : 'bot.homeChat.restartMany')
            : (total === 1 ? 'bot.homeChat.unsentOne' : 'bot.homeChat.unsent'), undefined, { total }),
          unknown.length > 0 && deliveryWarning(),
        ].filter(Boolean).join('\n')
        if (!await showConfirmModal(this.host.app, {
          title: this.botChats().find(row => row.id === id)?.title ?? t('aiChat.newChat'),
          message,
          description: pictures.map(row => row.text).join('\n'),
          confirmText: restart ? t('bot.homeChat.restart') : working ? t('aiChat.close', 'Stop and close') : pictures.length
            ? t('aiChat.unsent.closeAnyway', 'Close without saving') : t('aiChat.closeTab', 'Close'),
          cancelText: t('bot.homeChat.cancel', 'Cancel'),
          destructive: true,
        })) return
        if (!valid()) return
        const latest = this.botCloseState(id, restart)
        if (latest.revision === state.revision) {
          state = latest
          break
        }
        state = latest
      }
      const views = this.botViews()
      const wasUnreadable = views.some(view => view.unreadableHome === id)
      const { record, pictures } = state
      // Closing the tab here also removes it in other panes. Their drafts still belong to this thread.
      const elsewhere = restart ? undefined : joinDrafts(views.filter(view => view !== this && view.openTabs?.active === id && !view.terminal)
        .map(view => view.screen?.composer.draft))
      if (restart && !this.moveHome(id, record, state.carryDraft)) {
        new Notice(t('aiChat.unsent.tabsNotSaved'))
        return
      }
      const chat = record && this.manager?.getConversation(record.id)
      if (chat && pictures.length) {
        for (const row of chat.queue) if (row.deliveryWarning && (row.hadImages || attachedTo(row, 'image'))) chat.unqueue(row.id)
      }
      if (restart) {
        if (!this.terminal) this.screen?.composer.focus()
        if (record) await this.endRun(record.id).catch(error => console.error('[ChatView] Could not stop the previous home chat', error))
      } else {
        for (const view of views) {
          const wasShown = view.openTabs?.active === id && !view.terminal
          if (wasShown) view.leaveChat()
          view.paneTabs = view.paneTabs.filter(each => each.kind !== 'chat' || each.id !== id || !each.local)
          view.openTabs?.close(id)
          if (wasShown) view.openTab(view.openTabs.active)
        }
        if (elsewhere && !id.startsWith('new:')) this.drafts.set(id, elsewhere, this.defaultBotHost())
        if (record) await this.endRun(record.id)
      }
      if (pictures.length) for (const view of openViews) if (view.manager === this.manager) view.list?.render()
      for (const view of views) view.renderBotTabs()
      if (restart && !wasUnreadable) void this.announceRestart(id)
    } finally {
      this.closing.delete(id)
    }
  }

  /**
   * Every pane leaves the chat of Home for a new one, which gets what was written in all of them.
   * False when that could not be saved: then each pane still has its chat and its own text.
   */
  private moveHome(id: string, record: AiRunRecord | undefined, carried: ChatDraft | undefined): boolean {
    const next = this.newHomeId()
    const views = [this, ...this.botViews().filter(view => view !== this)]
    const panes = views.filter(view => view.openTabs?.active === id)
    const inputs = panes.flatMap(({ screen }) => screen ? [{ composer: screen.composer, draft: screen.composer.draft }] : [])
    const renamed: ChatView[] = []
    let isMoved = false
    try {
      // No box keeps a text that is about to be in the new one: a later step can fail.
      for (const { composer } of inputs) composer.replaceDraft({ text: '', attachments: [] })
      isMoved = !!this.home?.replace(id, next)
      if (isMoved) for (const view of views) {
        view.openTabs?.replace(id, next)
        renamed.push(view)
      }
    } catch (error) {
      console.error('[ChatView] Could not save the new home chat', error)
      for (const view of renamed) attempt(() => view.openTabs?.replace(next, id))
      if (isMoved) isMoved = !this.home?.replace(next, id)
    }
    if (!isMoved) {
      for (const { composer, draft } of inputs) attempt(() => composer.replaceDraft(draft))
      return false
    }
    // In one write, and before the panes leave: what was in their boxes is not theirs any more.
    this.drafts.gather(id, { id: next, host: this.defaultBotHost() }, carried)
    for (const pane of panes) pane.endInput()
    for (const pane of panes) attempt(() => pane.leaveChat())
    for (const view of views) {
      for (const tab of view.paneTabs) {
        if (tab.kind === 'chat' && (tab.id === id || (record && tab.runId === record.id) || this.chatIdOf(undefined, tab) === id)) tab.draft = undefined
      }
      view.paneTabs = view.paneTabs.filter(tab => tab.kind !== 'chat' || tab.id !== id || !tab.local)
    }
    // The first pane to open the new Home takes the text. Under a terminal it opens when that closes.
    for (const pane of panes) {
      if (pane.terminal) continue
      pane.isFollowing = pane !== this
      attempt(() => pane.openTab(next))
      pane.isFollowing = false
    }
    return true
  }

  /** Says where the previous chat went, once it is known to be there. */
  private async announceRestart(id: string): Promise<void> {
    const { manager, onlyBot } = this
    lastRestarted.set(this.drafts, id)
    const isKept = () => this.botThreads().some(thread => thread.id === id)
    if (!isKept()) {
      const sessionId = manager?.getChatThreads()?.list().find(thread => thread.id === id)?.sessionId
      const check = sessionId === undefined ? undefined : this.cursorChecks.get(sessionId)
      if (sessionId === undefined || !check) return
      let timer: number | undefined
      const late = new Promise<void>(resolve => { timer = window.setTimeout(resolve, HISTORY_WAIT_MS) })
      await Promise.race([check, late])
      window.clearTimeout(timer)
      if (!openViews.has(this) || this.manager !== manager || !this.botMatches(onlyBot?.room) ||
          lastRestarted.get(this.drafts) !== id || !this.cursorRows.get(sessionId) || !isKept()) return
    }
    new Notice(t('bot.homeChat.restarted', 'Started a new chat. The previous chat is in history.'))
  }

  private unreadableHome?: string
  private readonly missingChats = new Set<string>()
  private readonly cursorRows = new Map<string, boolean>()
  /** Those whose files are being looked for now. */
  private readonly cursorChecks = new Map<string, Promise<void>>()
  private lastRows = ''

  private renderBotTabs(): void {
    this.tabs?.render()
    if (this.onlyBot) {
      for (const view of this.botViews()) {
        if (view !== this) view.tabs?.render()
        view.renderBotRows()
      }
    }
  }

  private renderBotRows(): void {
    if (!this.onlyBot?.chatsChanged) return
    const rows = JSON.stringify([this.botChats(), this.botHistoryCount()])
    if (rows === this.lastRows) return
    this.lastRows = rows
    this.onlyBot.chatsChanged()
  }

  private botThreads(includeMissing = false) {
    const bot = this.onlyBot
    if (!bot || !this.botMatches(bot.room)) return []
    const history = this.manager?.getSessionHistory()?.history
    const since = Date.parse(bot.createdAt ?? '')
    for (const id of this.missingChats) if (this.runOf(id)) this.missingChats.delete(id)
    const threads = (this.manager?.getChatThreads()?.list() ?? []).filter(thread =>
      thread.role !== 'coordinator' && (includeMissing || !this.missingChats.has(thread.id)) && (thread.id === this.home?.id || !history?.isArchived?.(thread.host, thread.sessionId)) &&
      thread.bot === bot.room && !(thread.startedAt !== undefined && thread.startedAt < since))
    if (includeMissing) return threads
    // A thread has no working folder. Check closed Cursor chats before showing their titles.
    const unchecked = threads.filter(t => t.host === 'cursor' && !this.cursorRows.has(t.sessionId) && !this.runOf(t.id))
    if (unchecked.length) {
      for (const thread of unchecked) this.cursorRows.set(thread.sessionId, false)
      const check = this.botHistory(unchecked).then(() => {
        if (openViews.has(this)) this.renderBotTabs()
      }, () => {
        // Retry on the next redraw, never in a loop while the disk is unavailable.
        if (this.manager?.getSessionHistory()?.history !== history) return
        for (const thread of unchecked) this.cursorRows.delete(thread.sessionId)
      }).finally(() => {
        for (const { sessionId } of unchecked) if (this.cursorChecks.get(sessionId) === check) this.cursorChecks.delete(sessionId)
      })
      for (const { sessionId } of unchecked) this.cursorChecks.set(sessionId, check)
    }
    return threads.filter(t => t.host !== 'cursor' || this.cursorRows.get(t.sessionId) || this.runOf(t.id))
  }

  private async botHistory(threads: ChatThread[]): Promise<AgentSessionListItem[]> {
    const manager = this.manager
    const found = manager?.getSessionHistory()
    if (!found || !threads.length) return []
    const { history, folder } = found
    await history.refresh()
    const cursor = threads.filter(t => t.host === 'cursor').map(t => t.sessionId)
    const only = new Set(threads.filter(t => t.host !== 'cursor').map(t => threadKey(t.host, t.sessionId)))
    const items = only.size ? (await history.page({ folder, only, limit: Infinity })).items : []
    if (cursor.length) {
      const chats = await history.cursorChats(folder, cursor)
      if (this.manager !== manager || !openViews.has(this)) return []
      const ids = new Set(chats.map(chat => chat.id))
      for (const id of cursor) this.cursorRows.set(id, ids.has(id))
      items.push(...chats)
      items.sort((a, b) => b.updatedAt - a.updatedAt)
    }
    return items
  }

  private openBotIds(): Set<string> {
    const ids = new Set(this.openTabs?.ids)
    if (!this.onlyBot) return ids
    for (const view of this.botViews()) for (const id of view.openTabs?.ids ?? []) ids.add(id)
    for (const run of this.manager?.getRuns() ?? []) {
      if (run.mode !== 'chat' || !LIVE.has(run.status) || run.origin?.bot !== this.onlyBot.room || run.origin.role === 'coordinator') continue
      const chat = this.manager?.getConversation(run.id)
      if (chat && chatActivity(chat) !== 'idle') ids.add(this.chatIdOf(run, chat))
    }
    return ids
  }

  botHistoryCount(): number {
    const open = this.openBotIds()
    return new Set(this.botThreads().filter(thread => !open.has(thread.id)).map(thread => thread.id)).size
  }

  botChats() {
    const threads = new Map(this.botThreads().map(thread => [thread.id, thread]))
    const shared = new Map(this.host.sharedChats?.()?.list().map(chat => [chat.id, chat]))
    const latest = new Map<string, number>()
    for (const run of this.manager?.getRuns() ?? []) {
      if (run.mode !== 'chat' || run.origin?.bot !== this.onlyBot?.room) continue
      const id = this.manager?.getChatThreads()?.find(run.host, run.sessionId)?.id ?? run.id
      latest.set(id, Math.max(latest.get(id) ?? 0, run.usedAt ?? run.startedAt))
    }
    return [...this.openBotIds()].filter(Boolean).map(id => {
      const home = id === this.home?.id
      const thread = threads.get(id)
      const run = this.runOf(id)
      const chat = run && this.manager?.getConversation(run.id)
      const state = run && chat ? stateOf(run, chat) : 'idle'
      return {
        id, home, working: state === 'working', waiting: state === 'waiting',
        title: home ? t('bot.homeChat.title', 'Home chat') : thread?.name || shared.get(id)?.name ||
          (this.isOfSchedule(run) && run?.taskName) || t('aiChat.newChat', 'New chat'),
        at: Math.max(thread?.startedAt ?? 0, latest.get(id) ?? 0, shared.get(id)?.updatedAt ?? 0),
        selected: !this.terminal && id === this.openTabs?.active,
      }
    }).sort((a, b) => Number(b.home) - Number(a.home) || b.at - a.at)
  }

  openBotChat(id: string): void {
    if (!openViews.has(this) || (!this.openBotIds().has(id) && !this.botThreads().some(thread => thread.id === id))) return
    this.openTab(id, true)
  }

  async pastBotChats() {
    const { manager, onlyBot } = this
    const found = manager?.getSessionHistory()
    if (!found || !onlyBot) return
    const open = this.openBotIds()
    const own = this.botThreads(true).filter(thread => !open.has(thread.id))
    const threads = new Map(own.map(thread => [threadKey(thread.host, thread.sessionId), thread]))
    const items = await this.botHistory(own)
    if (manager !== this.manager || !openViews.has(this)) return
    const readable = new Set(items.map(item => threadKey(item.host, item.id)))
    for (const [key, thread] of threads) {
      if (readable.has(key)) this.missingChats.delete(thread.id)
      else this.missingChats.add(thread.id)
    }
    this.renderBotTabs()
    const current = this.openBotIds()
    return items.flatMap(item => {
      const thread = threads.get(threadKey(item.host, item.id))
      if (!thread || current.has(thread.id)) return []
      return [{ id: thread.id, item, title: thread.name || item.title, when: dayAndTime(item.updatedAt) }]
    }).sort((a, b) => b.item.updatedAt - a.item.updatedAt)
  }

  async choosePast(): Promise<void> {
    const choices = await this.pastBotChats().catch(() => { new Notice(t('aiChat.unsent.readFailed')) })
    if (!choices) return
    new PastChatsModal(this.host.app, choices, item => {
      const picked = choices.find(choice => choice.item === item)
      if (picked) this.openBotChat(picked.id)
    }).open()
  }

  /** The chat a run of a schedule had. False when there is none to open here: gone, archived, or of another computer. */
  openBotRun(id: string): boolean {
    if (!openViews.has(this) || !(this.runOf(id) || this.botThreads().some((thread) => thread.id === id))) return false
    this.openTab(id, true)
    return true
  }

  /** What is being written stays with its tab, unless the input goes along: called while that is the active one. */
  private keepDraft(draft: ChatDraft | undefined): void {
    if (this.writing === undefined || !this.screen) return
    this.drafts.type(this.writing, this.writtenChat(), draft ?? { text: '', attachments: [] })
    if (!this.keepsInput) this.endInput()
  }

  private writtenChat(): BotWordChat {
    const { conversation } = this
    return { id: this.openTabs?.active ?? NEW_CHAT, host: this.chatTab?.host ?? this.defaultBotHost(), sessionId: conversation?.isBlank ? undefined : conversation?.sessionId }
  }

  private endInput(): void {
    if (this.writing !== undefined) this.drafts.leave(this.writing)
    this.writing = undefined
  }

  /** When the other chat did not open, its text waits there. */
  private inputMoved(): void {
    this.keepsInput = false
    if (!this.screen) this.endInput()
  }

  /** What was left in the chat on screen comes into the input, behind what is there. The person stays where they are. */
  private takeLeftDraft(): void {
    const draft = this.writing === undefined ? undefined : this.drafts.show(this.writing, this.writtenChat())
    if (draft) this.screen?.composer.replaceDraft(draft)
  }

  /** Of the chat on screen, when it is with a Bot. */
  private waiting(): { id: string; words: WaitingWord[] } | undefined {
    const { conversation } = this
    if (this.openTabs) return { id: this.openTabs.active, words: this.drafts.waiting(this.openTabs.active) }
    if (!conversation || this.thread || this.shownOrigin().bot === undefined) return undefined
    const id = this.chatIdOf(this.shownRecord(), conversation)
    return { id, words: botWordsWaiting(this.host.app, id) }
  }

  private isElsewhere(id: string): boolean {
    return id !== NEW_CHAT && [...openViews].some((view) => view !== this && view.host.app === this.host.app && view.screen && view.waitingOf === id)
  }

  /** The only one that did not get away: it goes back to the box, and more than one stay in their rows. */
  private get onlyWaiting(): string | undefined {
    if (this.writing === undefined || !this.openTabs || this.isElsewhere(this.openTabs.active)) return undefined
    const [only, ...others] = this.drafts.waiting(this.openTabs.active).filter(({ isUnknown }) => !isUnknown)
    return others.length || only?.draft.hadImages ? undefined : only?.id
  }

  /** It goes on in the box, before what is written there. */
  private editWaiting(id: string | undefined): void {
    const { composer } = this.screen ?? {}
    if (id === undefined || !composer || this.writing === undefined) return
    const attachments = [...this.drafts.find(id)?.attachments ?? [], ...composer.draft.attachments]
    const all = this.drafts.edit(id, this.writing)
    if (all) composer.replaceDraft({ ...all, attachments })
  }

  private bringDraftBack(): void {
    this.unreadableHome = undefined
    this.writing ??= this.drafts.enter()
    const draft = this.drafts.show(this.writing, this.writtenChat())
    const { conversation, shown } = this
    // In a run it is beside what was said, and its AI may still be there.
    const isApart = shown?.kind === 'run' && !(conversation?.phase.kind === 'ended' && conversation.items.every(({ kind }) => kind === 'notice') && this.drafts.waiting(this.writtenChat().id).length === 1)
    // Beside other rows it has its own, and what is half written stays as it was.
    const isInRow = isApart || (isWritten(draft) && this.drafts.waiting(this.writtenChat().id).length > 1)
    const only = isInRow ? undefined : this.onlyWaiting
    if (!this.screen || (!draft && only === undefined)) return
    if (draft) this.screen.composer.restore(draft)
    this.editWaiting(only)
    if (!this.isFollowing) this.screen.composer.focus()
  }

  /** The user's own: that of a schedule is opened only where it is chosen. */
  private lastChatWith(room: string, isShown: (status: AiRunRecord['status']) => boolean): AiRunRecord | undefined {
    return (this.manager?.getRuns() ?? [])
      .filter((record) => {
        const conversation = record.mode === 'chat' && isShown(record.status) ? this.manager?.getConversation(record.id) : undefined
        // Of a run from before a restart only the store of the chats knows the Bot.
        return conversation !== undefined && !this.manager?.isScheduledChat?.(record.id) &&
          !(this.onlyBot && this.host.bots?.()?.isOfSchedule?.(this.onlyBot.id, this.chatIdOf(record, conversation))) &&
          !this.isCoordinator(record, conversation.sessionId) && this.originOf(record, conversation).bot === room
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
    const local = localChat(host, selection ?? chatModelDefaults(this.host.settings(), host, this.manager?.getModelCatalog?.()), undefined, undefined,
      this.onlyBot && botChatWords(this.host.app, () => ({ id, host })))
    return {
      kind: 'chat', id, host, title: t('aiChat.newChat', 'New chat'), origin, local, listIdentity: Symbol(),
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
      if (draft && previous.returnedFrom) tab.returnedFrom = from ? previous.returnedFrom : { id: tab.id }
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
    if (!local || this.chatTab !== tab || !this.botMatches(tab.origin?.bot)) return
    if (!local.starting && !getEnabledAiHosts(this.host.settings()).includes(tab.host)) {
      // Submit already cleared the composer. Keep the draft here until the person chooses an AI.
      if (draft) this.takeBack(tab, draft)
      if (draft || !tab.warnedDisabled) {
        tab.warnedDisabled = true
        this.screen?.composer.setOptions(this.composerOptions(local))
        new Notice(t('aiChat.chooseEnabledAgent', 'This AI is turned off. Choose an enabled AI.'))
      }
      return
    }
    tab.warnedDisabled = false
    if (draft) {
      local.submitted.push(draft)
      if (tab.origin?.bot) this.scheduleDraw()
    }
    if (local.starting || (local.attempted && !draft)) return
    local.attempted = true
    local.starting = true
    tab.initial = false
    this.rememberChoice(tab, local)
    this.screen?.composer.setOptions(this.composerOptions(local))
    this.openNew({ host: tab.host, ...tab.origin, starting: tab })
  }

  private finishInput(tab: PaneChat, manager: AiTaskManager, record?: AiRunRecord): boolean {
    const local = tab.local
    if (!local) return false
    local.starting = false
    const pane = this.paneOf(tab)
    const chat = record && manager.getConversation(record.id)
    if (!record || !chat || chat.phase.kind === 'ended' || pane.manager !== manager || !pane.paneTabs.includes(tab) ||
      !pane.botMatches(record.origin?.bot) || (pane.onlyBot && (chat.host !== tab.host || record.host !== tab.host))) {
      if (record && !pane.chatTabOf(record.id)) manager.stopRun(record.id)
      const submitted = local.submitted.splice(0)
      if (pane.onlyBot) pane.putBack(tab, submitted)
      else pane.giveBack(tab, joinDrafts(submitted))
      if (pane.chatTab === tab) pane.draw()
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
    if (local.pendingSettings) chat.setWantedSettings(local.pendingSettings, local.hasPickedSettings)
    if (pane.onlyBot) {
      if (tab.id === pane.home?.id) {
        const launch = homeLaunch.get(pane.drafts)
        homeLaunch.set(pane.drafts, { id: record.id, host: tab.host, picked: local.hasPickedSettings || (launch?.id === tab.id && launch.picked) })
      }
      pane.replaceInput(tab.id, record.id)
    }
    tab.local = undefined
    tab.unsaid = undefined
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
    promiseMode(this.host.app, local, chat)
    if (pane.onlyBot && !local.submitted.length) {
      // Until the AI says so, the one on screen, unless that is where every new chat starts. Obsidian may end right after this:
      // one the person chose is in it from the start. Full access is given by the person each time.
      const { value, name = '', isPicked } = local.promisedMode ?? {}
      const first = chatLaunchSettings(tab.host, defaultChatSessionArgs(tab.host)).mode
      const isOwn = value && value !== getAcpAgent(tab.host).modes?.['skip-permissions'] && (isPicked || value !== first)
      pane.openTabs?.keepUnsaid(tab.id, { mode: isOwn ? { value, name } : undefined })
      pane.keepUnsaid(tab, chat)
    }
    // With nothing waiting, what is written next is written under the permission now shown.
    if (!local.submitted.length && chat.phase.kind === 'idle') chat.promisedMode = undefined
    for (const sent of local.submitted) pane.submitRight(tab, chat, sent)
    tab.title = titleOf(record.taskName, chat)
    pane.draw()
    pane.drawTabs()
    return true
  }

  /** A new chat of no task. One that nothing was sent to yet is opened again. */
  openNew({ host, draft, project, bot, send, from, pick, starting }: NewChat): void {
    const { manager } = this
    if (!manager || !this.botMatches(bot)) return
    const settings = this.host.settings()
    const ofBot = bot === undefined ? undefined : this.host.bots?.()?.host(bot)
    const wanted = host ?? ofBot ?? resolveDefaultAiHost(settings)
    // Keep the shortcut back to an empty sidebar chat, but never take another pane's input.
    const available = (id: string) => {
      if (id === this.home?.id) return false
      if (!this.openTabs || id === this.openTabs.active) return true
      if (this.drafts.has(id)) return false
      for (const view of openViews) {
        if (view === this || !view.isShowing(id)) continue
        if (view.onlyBot || view.chatTab?.runId !== id || isWritten(view.writtenIn(view.chatTab))) return false
      }
      return true
    }
    const unsent = pick?.newTab || starting?.independent ? [] : this.unsentRuns().filter(({ id }) => available(id))
    const waiting = !starting && !from && !pick?.newTab && this.paneTabs.find((tab): tab is PaneChat =>
      tab.kind === 'chat' && tab.id !== this.home?.id && !!tab.local?.starting && tab.host === wanted && tab.origin?.project === project && tab.origin?.bot === bot)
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
      if (selection) manager.getConversation(runId)?.setWantedSettings(selection, false)
      const occupied = !this.onlyBot && !!pick && !!this.chatTabOf(runId)?.draft
      if (this.onlyBot && !pick && !from) this.moveReturnedDraft(runId, wanted)
      this.openRun(runId)
      // It may have ended meanwhile: what was written stays where it is.
      if (this.shown?.kind !== 'run' || this.shown.runId !== runId) return false
      if (occupied) return true
      const isMoved = !!this.onlyBot && leaves && shownId !== undefined
      if (isMoved) {
        this.drafts.move(shownId, this.writtenChat())
        this.takeLeftDraft()
      }
      const written = isMoved ? undefined : leaves ? left?.draft : draft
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
        if (isLast()) {
          // The sidebar can receive input while the instructions are loading.
          if (this.onlyBot && pick && (!available(same.id) || !this.unsentRuns().some(run => run.id === same.id))) {
            this.openNew({ host, draft, project, bot, pick })
          } else open(same.id)
        }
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
          if ([...openViews].some(view => view.home?.id === id)) continue
          if (panes.some((pane) => pane.paneTabs.some((tab) => tab.kind === 'chat' && tab.local?.starting && tab.host === host &&
            tab.origin?.project === origin?.project && tab.origin?.bot === origin?.bot))) continue
          const tab = this.chatTabOf(id)
          if ((starting && tab === this.chatTab) || tab?.draft || !empty.has(id) || isShownElsewhere(id, this) || isHalfWritten(this.host.app, id)) continue
          manager.stopRun(id)
          this.openTabs?.close(id)
          if (tab) this.dropTab(tab)
        }
        this.renderBotTabs()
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

  // A sidebar prompt must not overtake a thread prompt still waiting for the same startup.
  private waitsForThread(chat: ChatConversation): boolean {
    if (this.onlyBot) return false
    return !!this.thread || (chat.phase.kind === 'opening' && [...openViews].some(view =>
      view.thread && view.chatTab?.conversation === chat && view.chatTab.sendingThreadDraft))
  }

  private submitRight(tab: PaneChat, chat: ChatConversation, input: ChatDraft, source?: 'user', under?: NextMode): void {
    const initial = tab.initialQueue
    const submit = () => under ? chat.send(input, source, under) : source ? chat.send(input, source) : chat.send(input)
    const saved = tab.saved
    // The user can already be writing again while resumeTask is starting the run.
    const thread = this.waitsForThread(chat)
    const edited = thread ? this.boxOf(tab)?.text ?? '' : ''
    const joined = edited && saved?.text === input.text + '\n' + edited
    if (thread && source && saved?.text && !tab.sendingThreadDraft &&
        (joined || saved.text.trim() === input.text) && saved.id === this.rememberedId(tab)) {
      const sending: NonNullable<PaneChat['sendingThreadDraft']> = { original: joined ? input.text : saved.text, saved, edited }
      tab.sendingThreadDraft = sending
      const submitThread = () => {
        tab.sendingThreadDraft = undefined
        const before = new Set(chat.deliveries.map(row => row.message))
        submit()
        // send saves the waiting row synchronously, before it prepares the prompt.
        const row = chat.deliveries.find(each => !before.has(each.message))
        if (!row) return this.paneOf(tab).giveBack(tab, input)
        if (tab.saved !== sending.saved) return
        const stored = new AiRunSessionStateStore(this.host.app).load()
          .find(({ record }) => this.manager?.getConversation(record.id) === chat)?.record
        const remaining = { id: saved.id, text: sending.edited }
        if (stored?.waiting?.some(each => each.id === row.id && each.text === input.text)) this.keepDraftOf(tab, remaining)
        // A failed write leaves the original on disk. The empty composer must not erase it.
        else {
          tab.saved = remaining
          const off = chat.onChange(() => {
            const current = chat.deliveries.find(each => each.message === row.message)
            if (current && current.evidence !== 'received' && chat.phase.kind !== 'ended') return
            off()
            if (current?.evidence !== 'received' || tab.saved !== remaining) return
            const writing = this.paneOf(tab).boxOf(tab)
            tab.saved = sending.saved
            this.keepDraftOf(tab, { id: saved.id, text: writing?.text ?? remaining.text })
          })
        }
      }
      if (chat.phase.kind === 'idle' || chat.phase.kind === 'working') return submitThread()
      const cancel = () => {
        tab.sendingThreadDraft = undefined
        this.paneOf(tab).giveBack(tab, input)
      }
      if (chat.phase.kind !== 'opening') return cancel()
      const off = chat.onChange(() => {
        // Sending in another pane can synchronously notify this listener again.
        if (tab.sendingThreadDraft !== sending || chat.phase.kind === 'opening') return
        off()
        if ((chat.phase.kind === 'idle' || chat.phase.kind === 'working') &&
            !tab.isEnded && tab.conversation === chat && this.matchesThread(chat) && this.threadEnabled(chat)) return submitThread()
        cancel()
      })
      sending.cancel = () => {
        off()
        tab.sendingThreadDraft = undefined
        return input
      }
      return
    }
    if (!initial) return submit()
    const previous = new Set(chat.queue)
    const ids = new Set(chat.deliveries.map(r => r.id))
    submit()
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

  private addInitialRows(rows: ActiveChat[]): boolean {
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
        rows.push({ ...this.placeOf({ project }), runId, host, title, snippet: '', state: item.count ? 'interrupted' : 'idle', startedAt: 0,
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
            if (this.heldFirst?.runId === runId) body.createDiv({ cls: 'ai-chat__notice', text: this.heldFirst.reason })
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

  /** The first message that was last held for its permission. To send it again is to go on in the one that its line names. */
  private heldFirst?: { runId: string; reason: string; started: ChatChoice }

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
    const shown = this.heldFirst?.runId === value.owner.runId ? this.heldFirst.started : startingMode(this.host.app, this.blankTab('', tab.host).local)
    try { choice = surface.prepareFirst(value, tab, row, shown) } catch { choice = undefined }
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
      let held: Awaited<ReturnType<typeof choice.send>>
      try {
        held = await choice.send()
      } finally {
        if (!closing) {
          tab.sendingFirst = false
          tab.closeFirst = undefined
        }
      }
      if (!closing && valid()) {
        this.showList()
        this.heldFirst = held && { ...held, runId: value.owner.runId }
        if (held) this.activeChats().find(({ runId }) => runId === value.owner.runId)?.recover?.()
      }
    } catch {
      new Notice(t('aiChat.unsent.deliveryUnknownSaved', 'Could not verify delivery. Check your saved messages.'))
    } finally {
      cancel()
    }
  }

  private activeChats(): ActiveChat[] {
    const { manager } = this
    if (!manager) return []
    const recovered: ActiveChat[] = []
    // The copies whose chat has something of its own to be read: its row is shown as well.
    const besideChat = new Set<string>()
    for (const tab of this.paneTabs) {
      if (tab.kind !== 'chat' || !tab.unsaved || tab.origin?.bot || this.onlyBot) continue
      const copy = tab.unsaved
      recovered.push({ ...this.placeOf(tab.origin ?? {}), runId: 'unsaved:' + tab.id,
        host: tab.host, title: t('aiChat.unsent.notSavedTitle', 'Not saved · {title}', { title: tab.title }),
        state: copy.waiting.length || copy.rows.length ? 'interrupted' : 'idle', startedAt: tab.record?.startedAt ?? 0, snippet: '',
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
      const excluded = entries.length ? this.coordinators() : undefined
      for (const item of entries) {
        const { owner, revision } = item
        const { runId, sessionId, project, taskPath } = owner
        if (excluded?.ids.has(runId) || (sessionId && excluded?.sessions.has(threadKey(owner.host, sessionId)))) continue
        const host = AI_TASK_HOSTS.find(name => name === owner.host)
        if (!host || owner.surface !== 'right' || owner.bot || recovered.some(r => r.runId === runId && r.sessionId === sessionId) ||
          this.paneTabs.some(tab => tab.kind === 'chat' && tab.unsaved && ((tab.runId === runId && (tab.unsaved.retry?.owner.sessionId ?? sessionId) === sessionId) ||
            (sessionId && tab.host === host && tab.unsaved.retry?.owner.sessionId === sessionId)))) continue
        if (entries.find(each => each.owner.runId === runId && each.owner.sessionId === sessionId) !== item) continue
        const personal = personalRows(item)
        if (!personal.length && !item.draft) continue
        const record = manager.getRun(runId)
        const cutOff = record?.mode === 'chat' && record.host === host && record.sessionId === sessionId && wasCutOff(record)
        const live = sessionId ? manager.liveRunOf(runId, sessionId) : undefined
        const conversation = live?.host === host ? manager.getConversation(live.id) : undefined
        const activity = live && conversation ? stateOf(live, conversation) : 'idle'
        const title = personal.some(r => r.evidence === 'unknown') ? t('aiChat.unsent.unconfirmed', 'Delivery unconfirmed') : personal.length ? t('aiChat.held', 'Not sent') : t('aiChat.unsent.draft', 'Draft')
        // A picture is not kept, so what waits with one goes out from the box of the chat alone.
        if (personal.some(row => row.hasImage && row.evidence !== 'unknown') || (sessionId && this.draftOf(threadKey(host, sessionId)).trim())) besideChat.add(runId + sessionId)
        recovered.push({
          ...this.placeOf({ project, task: taskPath }), runId, sessionId, host, title, snippet: '',
          state: activity !== 'idle' ? activity : personal.length || cutOff ? 'interrupted' : 'idle',
          startedAt: record?.startedAt ?? 0,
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
              this.addInitialRows(again)
              again.find(r => r.runId === id)?.recover?.()
            }).catch(notifyFailure)
          },
        })
      }
    }
    if (!this.addInitialRows(recovered) || unreadable) this.warnUnreadable()
    else this.readFailed = false
    const shared = new Map(this.host.sharedChats?.()?.list().map(chat => [chat.id, chat]))
    return manager
      .getRuns()
      .filter((record) => record.mode === 'chat' && !closedHere.has(record) && !recovered.some(item => item.runId === record.id && (record.sessionId ?? item.sessionId) === item.sessionId) && (LIVE.has(record.status) || record.status === 'interrupted'))
      .flatMap((record): ActiveChat[] => {
        const conversation = manager.getConversation(record.id)
        if (!conversation || record.host === 'shell' || !hasMessages(conversation)) return []
        const origin = this.originOf(record, conversation)
        if (this.isCoordinator(record, conversation.sessionId)) return []
        const thread = manager.getChatThreads()?.find(conversation.host, conversation.sessionId)
        if (thread && recovered.some(item => item.runId === thread.id && item.sessionId === thread.sessionId) && manager.liveRunOf(thread.id, thread.sessionId) === record) return []
        const chat = shared.get(thread?.id ?? record.id)
        // A task can be listed before the agent assigns its first session.
        const starting = !thread && !record.sessionId && !conversation.sessionId && conversation.phase.kind === 'opening' &&
          record.taskPath && record.taskPath === origin.task
          ? { ...origin, host: record.host, taskId: record.taskId } : undefined
        return [
          {
            ...this.placeOf(origin),
            runId: record.id,
            host: record.host,
            title: this.titleInList(origin, titleOf(record.taskName, conversation)),
            snippet: lastText(conversation),
            startedAt: record.startedAt,
            updatedAt: Math.max(chat?.host === record.host ? chat.updatedAt : 0, record.startedAt,
              record.turns?.startedAt ?? 0, record.replyEndedAt ?? 0, record.resumedAt ?? 0, record.usedAt ?? 0),
            sessionId: conversation.sessionId,
            state: stateOf(record, conversation),
            select: () => {
              if (manager !== this.manager || manager !== this.host.manager() ||
                  manager.getRun(record.id) !== record || manager.getConversation(record.id) !== conversation) return
              const current = manager.getChatThreads()?.find(conversation.host, conversation.sessionId)
              if (current !== thread && !(starting && current && record.status === 'running' &&
                  current.id === record.id && current.startedAt === record.startedAt &&
                  current.host === starting.host && current.host === record.host && current.host === conversation.host &&
                  current.sessionId === record.sessionId && current.sessionId === conversation.sessionId &&
                  current.task === starting.task && current.task === record.taskPath && record.taskId === starting.taskId &&
                  current.project === starting.project && current.goal === starting.goal &&
                  current.bot === starting.bot && current.role === starting.role)) return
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
    const threads = this.manager?.getChatThreads()?.list() ?? []
    // Most of them are of the same few projects.
    const present = new Map<string, boolean>()
    const exists = (path: string): boolean => {
      const known = present.get(path) ?? this.host.projectName(path) !== undefined
      present.set(path, known)
      return known
    }
    const known = new Map<string, (ChatPlace & { name: string }) | undefined>(
      threads.map((thread) => [threadKey(thread.host, thread.sessionId), { ...this.placeOf(thread, exists), name: this.titleInList(thread, thread.name) }]),
    )
    for (const key of this.coordinators(threads).sessions) known.set(key, undefined)
    return known
  }

  private elsewhereChats(): ElsewhereChat[] {
    const shared = this.manager ? (this.host.sharedChats?.()?.list() ?? []) : []
    const own = new Set(this.manager?.getChatThreads()?.list().map(({ id }) => id))
    return shared
      // Those with a Bot are listed on the device they are on.
      .filter(({ id, bot, role }) => role !== 'coordinator' && bot === undefined && !own.has(id))
      .map((chat) => ({ ...this.placeOf(chat), id: chat.id, host: chat.host, title: chat.name, updatedAt: chat.updatedAt }))
  }

  /** What the run on screen, or in the list, was started from. */
  private originOf(record: AiRunRecord | undefined, { host, sessionId }: ChatConversation): ChatOrigin {
    return this.manager?.getChatThreads()?.find(host, sessionId) ?? record?.origin ?? {}
  }

  private placeOf(
    origin: ChatOrigin,
    exists = (path: string): boolean => this.host.projectName(path) !== undefined,
  ): ChatPlace {
    const { project, goal, task } = origin
    return {
      ...(project !== undefined && exists(project) ? { project } : {}),
      ...(goal !== undefined && exists(goal) ? { goal } : {}),
      ...(task === undefined ? {} : { isTask: true }),
    }
  }

  private selected(): ReturnType<ConstructorParameters<typeof ChatList>[1]['selected']> {
    if (this.elsewhere) return { elsewhereId: this.elsewhere.id }
    if (this.shown?.kind === 'new') return { tab: this.shown.tab.listIdentity }
    if (this.shown?.kind === 'run') return { tab: this.chatTab?.listIdentity, runId: this.shown.runId, sessionId: this.conversation?.sessionId }
    return { sessionId: this.shown?.kind === 'past' ? this.shown.chat.sessionId : undefined }
  }

  private isOfSchedule(record: AiRunRecord | undefined): boolean {
    return record !== undefined && !!this.manager?.isScheduledChat?.(record.id)
  }

  /** The empty chats, to be used again or let go of. That of a schedule only looks like one until its message is sent. */
  private unsentRuns(): AiRunRecord[] {
    const { manager } = this
    return (manager?.getRuns() ?? []).filter((record) => {
      if (record.mode !== 'chat' || record.taskPath !== '' || !LIVE.has(record.status) || manager?.isScheduledChat?.(record.id)) return false
      const conversation = manager?.getConversation(record.id)
      return conversation !== undefined && !this.isCoordinator(record, conversation.sessionId) && !hasMessages(conversation)
    })
  }

  /** False when it is gone; it is not opened either when something else was pressed meanwhile. */
  private async openPast(item: AgentSessionListItem, isLast = this.press(), tab?: PaneChat, replay = !tab && !this.thread): Promise<boolean> {
    const { manager } = this
    const excluded = () => this.coordinators().sessions.has(threadKey(item.host, item.id))
    if (excluded()) {
      isLast()
      return false
    }
    const retained = this.paneTabs.find((t): t is PaneChat => t.kind === 'chat' && !!t.unsaved &&
      t.host === item.host && t.sessionId === item.id)
    if (retained && isLast()) {
      this.showCopy(retained)
      return true
    }
    const found = manager?.getSessionHistory()
    const isThere = manager && found && (await found.history.canResume(item))
    const read = isThere ? await manager.readPastChat(item) : null
    // Looked at again, no AI is started for it: what one said before the file changed stays on screen.
    const past = read?.before && !replay && !tab?.conversation?.items.length ? { ...read, items: read.before, isPartial: true as const } : read
    const isShown = isLast()
    if (!manager || !found || excluded()) return false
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
    if (!past?.items && !replay) {
      const shared = !tab && [...openViews].find(view =>
        view.manager === manager && view.shown?.kind === 'past' && view.shown.chat.cwd === item.cwd &&
        view.viewed?.host === item.host && view.viewed.sessionId === item.id && view.conversation === view.viewed)
      if (shared && shared.viewed) {
        this.viewed = shared.viewed
        this.show({ kind: 'past', chat }, shared.viewed)
        return true
      }
      const context = { cwd: item.cwd, commandStore: new ChatCommandStore(this.host.app), chosenModes: new ChosenModes(this.host.app), mode: read?.mode }
      let local = tab?.conversation ?? localChat(item.host, undefined, item.id, context)
      const opening = openingMessages.get(local)
      if (!this.onlyBot && opening?.returned && local.items.includes(opening.item)) {
        // Keep the stopped run's queue on the tab. Only its provisional line went back to the input.
        const history = local.items.filter((line) => line !== opening.item)
        local = localChat(item.host, undefined, item.id, context)
        local.showItems(history)
      }
      if (!local.items.length) unread.set(local, { isPart: false })
      lookedFor.set(local, { item, file: read?.file })
      this.show({ kind: 'past', chat }, local)
      return true
    }
    const conversation = manager.viewConversation(chat, past)
    this.viewed = conversation
    if (past?.isPartial) {
      unread.set(conversation, { isPart: true })
      lookedFor.set(conversation, { item, file: past.file })
    }
    this.show({ kind: 'past', chat }, conversation)
    return true
  }

  /** From its file, and else from its AI: the same connection as anywhere, with nothing sent. */
  private async readAgain(conversation: ChatConversation): Promise<void> {
    const { manager, shown } = this
    const known = unread.get(conversation)
    if (!manager || known?.isReading) return
    unread.set(conversation, { isPart: false, ...known, isReading: true })
    this.draw()
    const isPast = shown?.kind === 'past'
    const item = isPast ? shown.chat.item : lookedFor.get(conversation)?.item
    const past = item ? await manager.readPastChat(item).catch(() => null) : null
    if (item) lookedFor.set(conversation, { item, file: isPast ? past?.file : goneOnly(past?.file) })
    // One that has its AI already is only unread until that says something.
    if (known) unread.set(conversation, known)
    else unread.delete(conversation)
    if (this.conversation !== conversation || this.manager !== manager) return
    const connection = this.connection(conversation)
    if (isPast && past?.items && !past.isPartial) {
      unread.delete(conversation)
      conversation.showItems(past.items)
    } else if ('connect' in connection) connection.connect()
    else new Notice(t('aiChat.unsent.readFailed'))
    this.draw()
  }

  private liveRun(host: AiTaskHost, sessionId: string, cwd?: string): AiRunRecord | undefined {
    return this.manager?.getRuns().find((run) => {
      const conversation = run.mode === 'chat' && LIVE.has(run.status) && run.host === host ? this.manager?.getConversation(run.id) : undefined
      return conversation?.sessionId === sessionId && conversation.phase.kind !== 'ended' && (cwd === undefined || (run.cwd !== undefined && normalizeFolder(run.cwd) === normalizeFolder(cwd)))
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
      // What was on screen as the words were written: chosen in the chat of a task, or else the one the chat was in.
      const last = prior && ((taskPath ? manager.taskModeOf?.(host, sessionId) : undefined) ?? await manager.nextModeOf?.(prior))
      const mode = taskPath ? withoutFullAccess(host, last) : last
      if (!prior || !current() || this.liveRun(tab.host, sessionId)) {
        if (this.returning !== pending && this.currentDraftTab() === tab && tab.recovery !== item) new Notice(t('aiChat.unsent.resumeFailed', 'Could not resume this conversation. No message was sent.'))
        return
      }
      const chat = { host: tab.host, sessionId, taskPath, record: { id: runId, taskId },
        title: thread.name, cwd: prior.cwd, item: prior }
      // Starting the same session is separate from handing over any draft.
      const task = taskPath ? await this.host.resumeTask(chat) : undefined
      const started = task === undefined && (!taskPath || thread.checkedCard) && current() ? await this.resumeAlone(chat, mode) : task
      if (started && manager === this.host.manager() && this.liveRun(tab.host, sessionId)?.id === started) {
        const target = manager.getConversation(started)
        // Full access is left to the task, which has the consent for it.
        if (task && target && mode && mode === last) await goOnIn(target, mode)
        // A task may be on screen itself by now. What waits stays in the copy, to be chosen.
        if (ask) target?.send({ text: ask, attachments: [] })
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
      if (personal.length && this.heldFirst?.runId === item.owner.runId) body.createDiv({ cls: 'ai-chat__notice', text: this.heldFirst.reason })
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
      let isHeld = false
      try {
        const confirm = item.draftHadAttachments !== false
        if (confirm && !await showConfirmModal(this.host.app, {
          title: t('aiChat.unsent.textOnlyTitle', 'Send text only?'), message: text,
          description: t('aiChat.unsent.textOnlyBody', 'Saved drafts cannot restore attachments. Only the text above will be sent.'),
          confirmText: t('aiChat.unsent.textOnly', 'Send text only'), cancelText: t('aiChat.cancel', 'Cancel'),
        })) return
        if (!valid() || !await this.copyTarget(tab, item) || !valid()) return
        const reason = chat.holdCopy()
        if (reason) {
          isHeld = true
          // The button to press is another one here.
          return void new Notice(reason.replace(t('aiChat.sendNow', 'Send now'), t('aiChat.unsent.sendDraft', 'Send draft')))
        }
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
      } finally {
        // The person was told why it waits, and presses it again to go on.
        if (isHeld && valid()) {
          this.cancelResend = undefined
          send.disabled = false
        } else stop()
      }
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
      const live = item.owner.sessionId && this.liveRun(tab.host, item.owner.sessionId)
      const target = live ? this.manager?.getConversation(live.id) : undefined
      const reason = target?.holdCopy()
      this.heldFirst = reason ? { runId: item.owner.runId, reason, started: target?.modeNow ?? { value: '', name: '' } } : undefined
      if (reason) return this.showCopy(tab, false, true)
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
    tab?.resuming?.cancelSettings?.()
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
    const discard = this.unconfirmedPictures(record)
    const keepPictures = discard && pressed && record?.status === 'interrupted' && !isAtWork
    if (discard && !keepPictures && !await discard()) return
    const sessionId = original?.sessionId
    if (!isAtWork && tab === this.chatTab) this.releaseDraft()
    // It may have started again meanwhile.
    if (pendingStart?.cancel && tab?.resuming === pendingStart) await pendingStart.cancel()
    const last = tab?.resuming ? undefined : run()
    const conversation = last && this.manager?.getConversation(last.id)
    // Its row leads back to what was written, beside the copy of the run before it. Close only its tab.
    if (tab && record && record === last && record.status === 'interrupted' &&
        ((!discard && resumed && tab.record === record && tab.id === record.id && tab.saved?.text) || keepPictures)) {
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
        (held.queue.length || pendingStart?.cancel) && (!record || !LIVE.has(record.status)) && (pendingStart || isUnsaved || (held.sessionId !== undefined && hasMoreThanPictures(typed)) || held.queue.some(d => d.deliveryWarning))) {
      if (pendingStart !== tab.resuming || manager !== this.host.manager() || !this.paneTabs.includes(tab)) return
      const rows = held.queue.map(d => ({ text: d.text, unknown: !!d.deliveryWarning }))
      if (isUnsaved) rows.unshift(...held.deliveries.filter(d => d.handed && d.evidence !== 'received' && !held.isTaskPrompt?.(d.message) &&
        !held.queue.some(q => bound(held, q) === d)).map(d => ({ text: d.text, unknown: true })))
      const unissued = startingDraft(tab)
      if (pendingStart) {
        if (unissued) rows.push({ text: unissued.text, unknown: false })
        tab.isEnded = !pendingStart.cancel
        tab.resuming = undefined
      }
      tab.unsaved = { rows, waiting: held.queue, draft: writing,
        images: [unissued, writing, ...held.queue].some(d => attachedTo(d, 'image')) }
      const port = this.closePort()
      if (port && tab.runId) {
        tab.unsaved.unissued = unissued
        tab.unsaved.retry = { port, chat: held, owner: { runId: tab.runId, tabId: tab.id, surface: 'right', host: tab.host, project,
          taskPath: (record ?? tab.record)?.taskPath || undefined, taskId: (record ?? tab.record)?.taskId, sessionId: held.sessionId } }
        if (this.saveCopy(port, tab.unsaved.retry.owner, tab.unsaved, held) === 'saved') {
          if (pendingStart?.cancel && record) closedHere.add(record)
          if (hasMoreThanPictures(unissued) || held.queue.some(d => !d.deliveryWarning && hasMoreThanPictures(d))) notifyNotSent(tab)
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
    const each = isStopped ? [...chat.undeliveredEach, this.boxOf(tab)].filter((one): one is ChatDraft => isWritten(one)) : [draft]
    const outcome = this.manager?.keepWithoutNumber?.({ runId: tab.runId, host: tab.host, project: tab.origin?.project, taskPath: record?.taskPath || undefined, taskId: record?.taskId, cwd: record?.cwd, isStopped }, ...each) ?? 'unavailable'
    if (outcome === 'saved') this.forgetWritten(tab)
    return outcome
  }

  private writtenIn(tab: PaneChat): ChatDraft | undefined {
    const chat = tab.conversation ?? (tab === this.chatTab ? this.conversation : undefined)
    return joinDrafts([startingDraft(tab), chat && this.isCopied(chat) ? undefined : chat?.undelivered, this.boxOf(tab)])
  }

  private boxOf(tab: PaneChat): ChatDraft | undefined {
    return (tab === this.chatTab ? this.screen?.composer.draft : tab.draft) ?? this.savedDraftOf(tab)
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
    let permission = shownPermission(conversation)
    const changed = () => {
      if (this.home?.id === tab.id && conversation.hasPickedSettings) {
        homeLaunch.set(this.drafts, { id: tab.id, host: tab.host, picked: true })
      }
      if (!this.onlyBot && conversation.sessionId && tab.initialQueue?.task) {
        tab.initialQueue.ticket.cancel()
        tab.initialQueue = undefined
      }
      // A live pick can finish before the next scheduled draw.
      if (tab.blank) this.rememberChoice(tab, conversation)
      this.keepUnsaid(tab, conversation)
      const now = shownPermission(conversation)
      if (conversation.isTellingRefusal && this.conversation === conversation && this.contentEl.hasClass('is-chat') && this.contentEl.isShown()) {
        // That it was refused is on screen, with the permission it stayed in, before anything can be sent.
        permission = now
        this.draw()
        conversation.sawRefusal()
      } else if (permission !== now) {
        permission = now
        // Nothing may be sent under the name of another one while the draw waits for its time.
        if (now && this.conversation === conversation) this.screen?.composer.setOptions(this.composerOptions(conversation))
      }
      this.scheduleDraw()
    }
    if (this.chatTab === tab && (this.shown?.kind === 'new' || tab.checking === 'pending') && shown.kind === 'run' && this.screen) {
      // Keep the textarea, IME composition, pending file reads and selection intact.
      this.unwatchConversation?.()
      this.unwatchQueue?.()
      this.unwatchQueue = undefined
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
      const unsent = !this.thread && shown.kind === 'past' && !held ? this.unsentOf(conversation) : undefined
      if (!held && tab.conversation && !checkedTasks.get(tab.conversation)?.starting) conversation.takeQueue(tab.conversation, null)
      const modelSource = tab.modelSource ?? tab.conversation
      if (modelSource && conversation.phase.kind === 'ended') conversation.takeResumePick(modelSource)
      tab.modelSource = undefined
      if (!held) tab.conversation = conversation
      this.unwatchConversation = conversation.onChange(changed)
      this.unwatchQueue = held?.onChange(() => this.scheduleDraw())
      this.shown = shown
      this.openTabs?.show(shown.kind === 'new' ? tab.id : this.chatIdOf(this.shownRecord(), conversation))
      this.buildChat(conversation)
      if (this.openTabs) this.bringDraftBack()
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
    void this.learnMode(conversation)
    // The history on screen is of a chat that ended: its agent is not needed.
    if (shown.kind !== 'past') this.closeViewed()
  }

  /** The task a chat belongs to, which starts again with its own settings. */
  private taskOf({ host, sessionId }: ChatConversation): string | undefined {
    const origin = this.shownOrigin()
    if (origin.bot) return undefined
    return this.shownRecord()?.taskPath || origin.task ||
      this.manager?.getRuns().find(run => run.host === host && run.sessionId === sessionId && run.taskPath)?.taskPath
  }

  private taskState(conversation: ChatConversation): { isOfTask: boolean; taskMode?: ChatChoice } {
    const { host, sessionId } = conversation
    const isOfTask = !!sessionId && !!this.taskOf(conversation)
    return { isOfTask, taskMode: isOfTask ? this.manager?.taskModeOf?.(host, sessionId) : undefined }
  }

  /** A chat that is back after a restart is shown from its run, which has no permission: its agent's record has. */
  private learnMode(conversation: ChatConversation): Promise<void> {
    const { manager } = this
    const { host, sessionId, phase } = conversation
    const isUnknown = () => phase.kind === 'ended' && !conversation.nextMode
    const known = learning.get(conversation)
    if (known || !manager?.nextModeOf || !sessionId || !isUnknown()) return known ?? Promise.resolve()
    const learn = async () => {
      const item = await this.findPast(new Set([threadKey(host, sessionId)])).catch(() => undefined)
      const mode = await manager.nextModeOf(item ?? { host, id: sessionId })
      if (isUnknown()) conversation.goOnIn(mode)
    }
    const learnt = learn()
    learning.set(conversation, learnt)
    return learnt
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

  private keepsQueue(chat: ChatConversation, record?: AiRunRecord): boolean {
    return chat.sessionId !== undefined || !!record?.taskPath ||
      (!this.onlyBot && record?.status === 'stopped' && !record.origin?.bot && !record.origin?.project &&
        !record.sessionId && !chat['automatic'] && chat.queue.length > 0)
  }

  /**
   * On the right only the tab leads to a chat with a Bot that its AI has nothing of. What waits in it is in the box of that tab from now on.
   * What was written in the chat of a schedule goes to the home chat.
   */
  private takeFromBot(conversation: ChatConversation, runId?: string): ChatDraft | undefined {
    if (this.openTabs || runId === undefined || !isUnnumbered(conversation) || this.manager?.isScheduledChat?.(runId)) return undefined
    const { app } = this.host
    const left = botWordsWaiting(app, this.manager?.getChatThreads()?.find(conversation.host, conversation.sessionId)?.id ?? runId)
    for (const { id } of left) botWords(app).remove(id)
    return joinDrafts(left.map(({ draft }) => draft))
  }

  private takeDraft(conversation: ChatConversation, keepQueue: boolean, runId?: string): ChatDraft | undefined {
    // In the box as well, it could be sent from both. When AI is turned off, the tab is what is left on screen.
    const isInCopy = runId !== undefined && (conversation.isBlank || this.manager === this.host.manager()) && this.isCopied(conversation, keepQueue, runId)
    const draft = this.takeFromBot(conversation, runId) ?? conversation.takeUndelivered(keepQueue)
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
    const keepQueue = !closed && !!this.conversation && this.keepsQueue(this.conversation, this.chatTab?.record)
    const { unsentId } = this.conversation ?? {}
    // Another stop can replace the tab's queue while the first unsent message is still on screen.
    const returned = isGone && this.chatTab?.conversation && this.conversation ? this.takeDraft(this.conversation, keepQueue, goneRun) : null
    if (returned && !keepQueue && this.chatTab?.record?.status === 'stopped') this.chatTab.returnedFrom = this.chatTab.record
    const draft = joinDrafts([returned, this.screen?.composer.draft])
    this.keepDraft(draft)
    if (this.chatTab && !this.keepsInput && draft && (draft.text.trim() !== '' || draft.attachments.length > 0)) this.chatTab.draft = draft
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
    const { waitingOf } = this
    this.waitingOf = undefined
    if (waitingOf !== undefined) for (const view of openViews) if (view !== this && view.screen && view.waiting()?.id === waitingOf) view.scheduleDraw()
    this.shownQueue = []
    if (this.chatTab && this.conversation?.phase.kind === 'ended' && this.conversation.pendingSettings) {
      this.chatTab.modelSource = this.conversation
    }
    this.conversation = null
    this.shown = null
    const last = this.chatTab?.conversation
    if (this.chatTab && last?.phase.kind === 'ended' && last.queue.length === 0 && last.sessionId !== undefined) this.chatTab.conversation = undefined
    this.chatTab = null
    this.elsewhere = null
    this.stopClearance?.()
    this.stopClearance = undefined
    this.chatEl.empty()
    this.containerEl.removeClass('has-quota')
  }

  private makeMessages(conversation: ChatConversation): ChatMessages {
    const drawBlock = this.shownOrigin().bot === undefined ? undefined : this.blockDrawer(conversation)
    const toTerminal = !this.thread && this.manager?.supportsShellSessions() ? (command: string) => void this.toTerminal(command) : undefined
    const messages = this.addChild(new ChatMessages(this.chatEl, this.host.app, conversation, drawBlock, toTerminal, this.thread?.permission))
    if (this.thread?.questions) messages.endEl.before(this.thread.questions)
    return messages
  }

  private buildChat(conversation: ChatConversation): void {
    const messages = this.makeMessages(conversation)
    const bottom = this.chatEl.createDiv({ cls: 'ai-chat__bottom' })
    const queueEl = bottom.createDiv({ cls: 'ai-chat__queue' })
    const quota = new ChatQuota(bottom, getAiQuotas(this.host.app))
    const composer = new ChatComposer(bottom, this.composerOptions(conversation), () => this.screen?.messages.follow())
    this.screen = { messages, composer, queueEl, quota, drawnStart: null, drawnEnd: '' }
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
  private drawStart(el: HTMLElement, conversation: ChatConversation, botName?: string): void {
    const record = this.shownRecord()
    const { passed = [] } = this.originOf(record, conversation)
    const project = this.projectToInstruct(conversation)
    el.empty()
    const startedAt = record ? undefined : this.manager?.getChatThreads()?.find(conversation.host, conversation.sessionId)?.startedAt
    if (startedAt !== undefined) el.createDiv({ cls: 'ai-chat__started', text: dayAndTime(startedAt) })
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
    if (botName !== undefined) drawChatGreeting(el, botName, t('aiChat.botGreeting', 'Where shall we start?'))
  }

  /** A chat about a project has no name until something is sent. */
  private nameOf(conversation: ChatConversation, fallback: string): string {
    const bot = this.shownBot()
    if (bot) return bot.name
    const record = this.shownRecord()
    const project = record?.origin?.project
    const projectName = project !== undefined && !hasMessages(conversation) && isBlank(conversation) ? this.host.projectName(project) : undefined
    return projectName === undefined ? titleOf(record?.taskName ?? fallback, conversation) : `${projectName} › ${chatAgentName(conversation.host)}`
  }

  private threadEnabled(chat: ChatConversation): boolean {
    return !this.thread || getEnabledAiHosts(this.host.settings()).includes(chat.host)
  }

  private matchesThread(chat: ChatConversation, opening = false): boolean {
    if (!this.thread) return true
    const thread = this.manager?.getChatThreads()?.find(chat.host, chat.sessionId)
    // After session assignment, only opening the view can use the live run until registration.
    if (!chat.sessionId || (opening && !thread)) {
      const run = this.manager?.getRun(this.thread.id)
      const origin = run?.origin
      return !!run && run.id === this.thread.id && run.mode === 'chat' && LIVE.has(run.status) &&
        run.sessionId === chat.sessionId && run.host === chat.host && this.manager?.getConversation(run.id) === chat &&
        origin?.project === this.thread.project && origin.bot === undefined && origin.goal === undefined &&
        origin.role !== 'coordinator' && openViews.has(this)
    }
    return !!thread && thread.id === this.thread.id && thread.project === this.thread.project &&
      thread.sessionId === chat.sessionId && thread.host === chat.host &&
      !thread.bot && !thread.goal && thread.role !== 'coordinator' && openViews.has(this)
  }

  private connection(conversation: ChatConversation): ChatConnectionState {
    const tab = this.chatTab
    const phase = conversation.phase
    if ((tab?.resuming && !tab.resuming.cancelSettings) || tab?.checking === 'pending' || tab?.local?.starting) return { kind: 'connecting' }
    if (tab?.local !== conversation) {
      if (phase.kind === 'opening' || (phase.kind === 'setup' && phase.checking)) return { kind: 'connecting' }
      if (phase.kind === 'signIn') return { kind: 'signIn' }
      if (phase.kind === 'idle' || phase.kind === 'working') return { kind: 'connected' }
    }
    if (!getEnabledAiHosts(this.host.settings()).includes(conversation.host)) {
      return { kind: 'disconnected', reason: 'aiOff' }
    }
    if (tab?.local !== conversation && phase.kind === 'ended' && !conversation.sessionId) {
      const record = this.shownOrigin().bot ? undefined : this.shownRecord()
      const { app } = this.host
      const manager = this.manager
      return {
        kind: 'disconnected',
        get reason(): 'startsTask' | 'noSession' {
          if (!record?.taskPath || !manager || manager.getActiveRunForTask(record.taskPath)) return 'noSession'
          const file = app.vault.getFileByPath(record.taskPath)
          const data = file && app.metadataCache.getFileCache(file)?.frontmatter
          if (!data || !readAiTaskConfig(data)) return 'noSession'
          if (record.taskId !== undefined && record.taskId !== extractTaskIdFromFrontmatter(data)) return 'noSession'
          return 'startsTask'
        },
      }
    }
    const failed = tab?.checking === 'failed' || tab?.local?.attempted || phase.kind === 'interrupted' || phase.kind === 'setup'
    return {
      kind: failed ? 'failed' : 'disconnected',
      ...this.taskState(conversation),
      connect: () => {
        if (!tab || tab !== this.chatTab || this.conversation !== conversation || !this.manager ||
            this.manager !== this.host.manager() || tab.resuming || tab.checking === 'pending' || tab.isEnded || !this.matchesThread(conversation) ||
            !this.botMatches(this.shownOrigin().bot, !!conversation.sessionId)) return
        if (tab.local === conversation) {
          if (tab.local.starting) return
          tab.local.attempted = false
          this.startInput(tab)
        } else if (conversation.phase.kind === 'ended') {
          void this.connectPast(tab, conversation, this.manager)
        } else conversation.retryConnection()
      },
    }
  }

  private async connectPast(tab: PaneChat, previous: ChatConversation, manager: AiTaskManager): Promise<void> {
    const { sessionId, host } = previous
    if (!sessionId || !getEnabledAiHosts(this.host.settings()).includes(host)) return
    const record = this.shownRecord()
    const origin = this.shownOrigin()
    const taskPath = !origin.bot && (record?.taskPath || origin.task ||
      manager.getRuns().find(run => run.host === host && run.sessionId === sessionId && run.taskPath)?.taskPath)
    const item = this.shown?.kind === 'past' ? this.shown.chat.item : undefined
    const cwd = this.shown?.kind === 'past' ? this.shown.chat.cwd : record?.cwd ?? manager.getSessionHistory()?.folder
    if (!cwd) return
    // The title of a tab with a Bot is the name of the Bot.
    const name = (this.shown?.kind === 'past' ? this.shown.chat.title : record?.taskName) || tab.title
    tab.checking = 'pending'
    const waited = record?.status === 'interrupted' ? this.onlyWaiting : undefined
    this.draw()
    try {
      const rememberTask = (run: AiRunRecord, chat: ChatConversation | undefined) => {
        if (!taskPath || run.taskPath || !chat || checkedTasks.has(chat) || chat.phase.kind === 'ended' ||
            chat.sessionId !== sessionId || chat.host !== host || normalizeFolder(run.cwd ?? '') !== normalizeFolder(cwd)) return
        const firstMessage = previous.items.find(line => line.kind === 'user')?.text
        const task = { taskPath, record, host, sessionId, cwd, title: tab.title, firstMessage, item }
        checkedTasks.set(chat, { task, starting: false })
      }
      const live = this.liveRun(host, sessionId, cwd)
      const launch = !live && shareLaunch(manager, tab, host, sessionId, cwd, async () => {
        await this.learnMode(previous)
        const started = await manager.resumeAgentSession({ host, sessionId, cwd, name, ...(taskPath ? { before: previous.nextMode } : { mode: previous.nextMode }) })
        // A sender may be the only pane left when the shared connection resolves.
        rememberTask(started, manager.getConversation(started.id))
        return started
      })
      const run = live ?? (launch && await launch.result)
      if (!run) return
      const pane = this.paneOf(tab)
      const chat = manager.getConversation(run.id)
      if (pane.manager !== manager || !pane.paneTabs.includes(tab) || tab.isEnded || !chat || chat.phase.kind === 'ended' ||
          chat.sessionId !== sessionId || chat.host !== host || normalizeFolder(run.cwd ?? '') !== normalizeFolder(cwd) ||
          !pane.matchesThread(chat) ||
          !pane.botMatches(pane.originOf(run, chat).bot, true)) {
        if (launch && !run.taskPath && ![...openViews].some(view => view.manager === manager &&
          view.paneTabs.some(other => other.kind === 'chat' && !other.isEnded &&
            (other.runId === run.id || (other !== tab && launch.users.has(other)))))) manager.stopRun(run.id)
        return
      }
      rememberTask(run, chat)
      chat.takeQueue(tab.conversation ?? previous, previous)
      const looked = lookedFor.get(previous)
      if (looked) lookedFor.set(chat, { ...looked, file: goneOnly(looked.file) })
      if (taskPath) manager.rememberCheckedQueue?.(chat)
      const left = pane.takeDraft(previous, true, tab.runId)
      if (record?.status === 'interrupted') manager.releaseRun(record.id)
      Object.assign(tab, { runId: run.id, record: run, sessionId, item: undefined, conversation: chat })
      if (pane.chatTab === tab) pane.fill(tab, { kind: 'run', runId: run.id, record: run }, chat)
      tab.checking = undefined
      pane.giveBack(tab, left)
      if (pane.chatTab === tab && pane.onlyWaiting === waited) pane.editWaiting(waited)
      pane.followInOtherPane(run.id, chat)
      if (tab.resuming?.manager === manager) {
        const { draft, under } = tab.resuming
        const checked = checkedTasks.get(chat)
        if (checked) await pane.resumeCheckedTask(tab, chat, checked, tab.resuming, 'user')
        else {
          tab.resuming = undefined
          pane.submitRight(tab, chat, draft, 'user', under)
        }
      }
    } catch (error) {
      notifyFailure(error)
    } finally {
      const pane = this.paneOf(tab)
      if (tab.checking) {
        tab.checking = 'failed'
        if (tab.resuming?.manager === manager) pane.giveBack(tab, tab.resuming.draft)
      }
      if (pane.chatTab === tab) pane.draw()
    }
  }

  private async resumeCheckedTask(tab: PaneChat, preview: ChatConversation, checked: CheckedTask,
    request: NonNullable<PaneChat['resuming']>, source?: 'user'): Promise<void> {
    const { manager, draft, held } = request
    const { runId } = tab
    const { task } = checked
    // Starting the timer may already have opened the new run in this tab.
    const current = (next = runId) => !tab.isEnded && tab.resuming === request && this.host.manager() === manager &&
      (tab.runId === runId || tab.runId === next) && !!runId && manager.getConversation(runId) === preview
    if (checked.starting || !runId) return this.giveBack(tab, draft)
    checked.starting = true
    const previous = new Set(manager.getRuns())
    let created: AiRunRecord | undefined
    let failure = t('aiChat.notStartedAnew', 'The task could not be started again, so your message was not sent.')
    const cancelStart = async () => {
      if (!created || this.host.manager() !== manager) return
      const run = created
      created = undefined
      await (this.host.cancelStart?.(run) ?? this.host.stop(run)).catch(notifyFailure)
    }
    request.cancel = async () => {
      tab.isEnded = true
      manager.stopRun(runId)
      await cancelStart()
    }
    // One that is picked meanwhile is meant for this message too, also when the AI then refuses it.
    let { under } = request
    const picks = preview.modePicks
    const followPick = () => {
      if (request.under && preview.modePicks === picks) return
      const change = preview.phase.kind === 'idle' ? preview.permissionChange : undefined
      if (change?.kind === 'pending') {
        const mode = preview.options.find(({ category }) => category === 'mode')
        under = (mode && choicesOf(mode).find(({ value }) => value === change.value)) ?? { value: change.value, name: change.value }
      } else if (preview.modePicks !== picks && under === request.under) under = undefined
    }
    const unfollow = preview.onChange(followPick)
    followPick()
    try {
      await preview.whenOpened()
      if (!current() || preview.phase.kind !== 'idle') return
      if (!preview.settled) {
        const modeOnly = preview.permissionChange && !preview.pendingSettings
        const controller = new AbortController()
        request.cancelSettings = () => {
          if (tab.resuming !== request || !request.cancelSettings) return
          controller.abort()
          preview.cancelTaskMode()
          this.giveBack(tab, draft)
          this.scheduleDraw()
        }
        this.draw()
        const confirmed = await preview.waitForSettings(controller.signal)
        request.cancelSettings = undefined
        if (!confirmed || !preview.settled || !current()) {
          failure = modeOnly
            ? t('aiChat.permissions.unconfirmed', 'Permissions: Unconfirmed — select again')
            : t('aiChat.settings', 'Settings') + ' · ' + t('threadPanel.failed', 'Could not confirm the result. Check the latest status before trying again.')
          return
        }
        this.draw()
      }
      const id = await this.host.resumeTask(task)
      if (id === undefined && current() && preview.phase.kind === 'idle') {
        const { app } = this.host
        const file = app.vault.getFileByPath(task.taskPath)
        const data = file ? app.metadataCache.getFileCache(file)?.frontmatter : undefined
        const noteId = extractTaskIdFromFrontmatter(data)
        const otherTask = task.record?.taskId !== undefined && noteId !== undefined && task.record.taskId !== noteId
        if (!otherTask && readAiTaskConfig(data)) return
        checkedTasks.delete(preview)
        tab.resuming = undefined
        const pane = this.paneOf(tab)
        if (held) holdForMode(preview, { nextMode: under })
        if (held && tab.record) await pane.sendHeld(tab, tab.record, preview, held)
        else if (!held) pane.submitRight(tab, preview, draft, source, under)
        return
      }
      if (!id) return
      const record = manager.getRun(id)
      const started = manager.getConversation(id)
      if (!record?.taskPath || record.host !== task.host || record.sessionId !== task.sessionId) return
      if (!previous.has(record)) created = record
      if (!current(id) || !started || record.cwd !== task.cwd) return
      const match = await started.matchCheckedSettings(preview)
      if (match === 'mode') failure = t('aiChat.permissions.unconfirmed', 'Permissions: Unconfirmed — select again')
      if (match !== 'matched' || !current(id) || manager.getConversation(id) !== started) return
      if (!held) created = undefined
      tab.resuming = undefined
      manager.stopRun(runId)
      started.takeQueue(preview)
      Object.assign(tab, { runId: id, record, conversation: started })
      if (!held && this.waitsForThread(started)) this.submitRight(tab, started, draft, source, under)
      else if (!held) started.send(draft, source, under)
      const pane = this.paneOf(tab)
      if (pane.chatTab === tab) pane.fill(tab, { kind: 'run', runId: id, record }, started)
      pane.oneTabOf(tab, id)
      if (held) {
        holdForMode(started, { nextMode: under })
        // Said before it is sent: it waits in the chat that was started, which then stays.
        if (started.holdKept()) created = undefined
        else await pane.sendHeld(tab, record, started, held)
        if (started.phase.kind !== 'idle' || !started.queue.some(row => bound(started, row)?.message === held)) created = undefined
      }
    } catch (error) {
      notifyFailure(error)
    } finally {
      unfollow()
      checked.starting = false
      const pane = this.paneOf(tab)
      if (tab.resuming === request && !tab.isEnded) {
        preview.cancelTaskMode()
        if (created && tab.runId === created.id && current(created.id)) {
          const record = manager.getRun(runId)
          Object.assign(tab, { runId, record, conversation: preview })
          if (pane.chatTab === tab) pane.fill(tab, { kind: 'run', runId, record }, preview)
        }
        pane.giveBack(tab, draft)
        new Notice(failure)
      }
      pane.draw()
      pane.drawTabs()
      await cancelStart()
    }
  }

  private composerOptions(conversation: ChatConversation): ConstructorParameters<typeof ChatComposer>[1] {
    const record = this.shownRecord()
    const bot = this.shownBot()
    const fresh = record?.taskPath === '' && !hasMessages(conversation)
    const tab = this.chatTab
    return {
      app: this.host.app,
      recordsFolder: () => this.host.recordsFolder(),
      conversation,
      connection: this.connection(conversation),
      cancelSettings: this.chatTab?.resuming?.cancelSettings,
      onNamed: (mode) => { if (tab) tab.named = mode },
      isOver: conversation.phase.kind === 'ended' && conversation.sessionId === undefined && !record?.taskPath,
      hosts: this.thread ? [conversation.host] : getEnabledAiHosts(this.host.settings()),
      settings: this.host.settings(),
      catalog: this.manager?.getModelCatalog?.(),
      ...(this.thread ? {
        placeholder: t('threadPanel.reply'),
        workingPlaceholder: () => this.thread?.questionCount === 1 ? t('threadPanel.reply') : undefined,
        readOnly: !this.threadEnabled(conversation) || !this.matchesThread(conversation),
        canStopWithDraft: () => !!record && conversation.canStop && this.conversation === conversation &&
          this.manager === this.host.manager() && this.manager?.getConversation(record.id) === conversation &&
          this.manager.getRun(record.id) === record && this.matchesThread(conversation),
      } : {}),
      ...(bot ? { placeholder: t('aiChat.messageBot', 'Talk to the bot') } : {}),
      onInput: this.shown?.kind === 'new' ? () => {
        if (this.chatTab?.local === conversation) this.startInput(this.chatTab)
      } : undefined,
      onDraft: () => {
        if (!this.chatTab || !this.screen) return
        const draft = this.screen.composer.draft
        if (!isWritten(draft)) this.chatTab.returnedFrom = undefined
        if (this.writing !== undefined) this.drafts.type(this.writing, this.writtenChat(), draft)
        this.saveDraft(this.chatTab, draft)
      },
      onSend: (draft) => {
        if (conversation !== this.conversation) return
        const cancel = draft.text && this.thread?.pendingQuestion?.()
        if (cancel) this.stageAnswer(draft, cancel)
        else if (this.writing === undefined) void this.send(draft, 'user')
        else {
          // On this device first: what it does not take is not sent.
          const sent = this.drafts.send(this.writing, this.writtenChat(), draft, this.sender)
          if (sent) void this.send(sent, 'user')
          else this.screen?.composer.restore(draft)
        }
      },
      onOpenNewTab: (host, settings) => {
        if (this.thread) return
        if (this.conversation !== conversation || !getEnabledAiHosts(this.host.settings()).includes(host)) return
        const newTab = !fresh || hasMessages(conversation) || this.isOfSchedule(this.shownRecord())
        const home = this.onlyBot && this.openTabs?.active === this.home?.id
        const origin = this.shownOrigin()
        if (this.onlyBot && (newTab || this.chatTab?.local || home)) {
          const keep = newTab || conversation.undelivered || conversation.queue.length || this.chatTab?.local?.submitted.length ||
            conversation.phase.kind === 'working' || this.chatTab?.resuming
          this.keepsInput = !!home && !!keep
          this.addBotInput(host, settings, keep ? undefined : this.chatTab ?? undefined)
          this.inputMoved()
          return
        }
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

  refreshThreadQuestions(added: boolean): void {
    this.screen?.messages.render(!!this.thread?.questionCount)
    if (this.conversation) this.drawEnd(this.conversation)
    this.screen?.composer.refreshPlaceholder()
    if (added) this.screen?.messages.follow()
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
    const origin = this.shownOrigin()
    const botName = origin.bot !== undefined && this.shown?.kind !== 'past' && !chatTab?.local?.submitted.length &&
      (conversation.sessionId === undefined || conversation.isBlank) && !hasMessages(conversation)
      ? this.botOf(origin)?.name : undefined
    const start = JSON.stringify([origin.passed, this.projectToInstruct(conversation), botName])
    if (screen.drawnStart !== start) {
      screen.drawnStart = start
      screen.messages.el.toggleClass('ai-chat__start-screen', botName !== undefined)
      this.drawStart(screen.messages.startEl, conversation, botName)
    }
    // A replay may show a shared transcript, and the run that goes on takes what is on its tab.
    const waiting = this.waiting()
    if (waiting) for (const each of new Set([conversation, chatTab?.conversation])) each?.showWaiting?.(waiting.words)
    screen.messages.render(!!this.thread?.questionCount)
    // Two panes with a run have one queue.
    const isShared = this.shown?.kind === 'run' && !!this.manager?.getRun(this.shown.runId)
    this.waitingOf = !waiting || this.isElsewhere(waiting.id) ? undefined : waiting.id
    if (waiting && (isShared || this.waitingOf !== undefined)) this.drawQueue(conversation, screen.queueEl)
    else if (!waiting && chatTab?.conversation) this.drawQueue(chatTab.conversation, screen.queueEl)
    else {
      screen.queueEl.empty()
      delete screen.queueEl.dataset['drawn']
    }
    this.drawEnd(conversation)
    this.containerEl.toggleClass('has-quota', screen.quota.draw(conversation))
    screen.composer.setOptions(this.composerOptions(conversation))
    screen.messages.follow()
  }

  /** Where a schedule ended as nobody was signed in, the chat shows the way to sign in. Nothing is started for it. */
  private endPhase(conversation: ChatConversation, connection: ChatConnectionState): ChatPhase {
    const { phase } = conversation
    const isConnected = phase.kind === 'idle' || phase.kind === 'working'
    const canConnect = phase.kind === 'ended' && ('connect' in connection || connection.kind === 'connecting')
    return (isConnected || canConnect) &&
      this.host.bots?.()?.needsSignIn?.(this.chatIdOf(this.shownRecord(), conversation), conversation.host, isConnected)
      ? { kind: 'signIn', methods: [], state: 'connect' in connection ? 'choosing' : 'checking' } : phase
  }

  /** The card or the dots under the messages; left alone while they stay the same, so that a button can be pressed. */
  private drawEnd(conversation: ChatConversation): void {
    const { screen } = this
    if (!screen) return
    const connection = this.connection(conversation)
    const phase = this.endPhase(conversation, connection)
    const connect = phase !== conversation.phase && 'connect' in connection ? connection.connect : undefined
    const record = this.shownRecord()
    const cutOff = record !== undefined && wasCutOff(record) && phase.kind === 'ended'
    const waiting = !!this.chatTab?.resuming?.cancelSettings
    const asking = !!this.thread?.questionCount
    // One whose AI did not get to say it either has nothing on screen to go on from.
    const isUnsaid = phase.kind === 'interrupted' && conversation.sessionId !== undefined && !conversation.isBlank && !hasMessages(conversation)
    const missing = phase.kind === 'ended' || isUnsaid ? (unread.get(conversation) ?? (isUnsaid ? { isPart: false } : undefined)) : undefined
    const isReading = !!missing && (!!missing.isReading || this.connection(conversation).kind === 'connecting')
    const state = JSON.stringify([phase, cutOff, this.chatTab?.resuming !== undefined, waiting, asking, screen.messages.activeWork, missing, isReading, lookedFor.get(conversation)?.file])
    if (state === screen.drawnEnd) return
    screen.drawnEnd = state
    const { endEl } = screen.messages
    endEl.empty()
    const cards: ChatCardHost = {
      openSetup: () => this.openSetup(conversation, connect),
      connect,
      openList:
        this.onlyBot !== undefined || this.thread
          ? undefined
          : () => {
              this.leaveChat()
              this.showList()
            },
    }
    const ask = t('aiChat.interrupted.ask', 'Continue')
    const starting = this.chatTab && startingDraft(this.chatTab)
    if (starting) screen.messages.drawSent(endEl, starting)
    if (waiting) {
      endEl.createDiv({
        cls: 'ai-chat__working', attr: { role: 'status' },
        text: t('aiChat.permissions.waitingFor', 'Pending: {name}', { name: t('aiChat.settings', 'Settings') }),
      })
    } else if (this.chatTab?.resuming || phase.kind === 'working' || (phase.kind === 'opening' && (this.shown?.kind === 'past' || hasMessages(conversation)))) {
      if (!asking && !screen.messages.activeWork) workingRow(endEl, conversation)
    } else if (phase.kind === 'setup') setupCard(endEl, conversation, phase, cards)
    else if (phase.kind === 'signIn') signInCard(endEl, conversation, phase, cards)
    else if (missing) {
      const cause = phase.kind === 'interrupted' ? phase.message : ''
      const isNotFound = phase.kind === 'interrupted' && phase.isNotFound
      unreadCard(endEl, conversation, { ...missing, file: lookedFor.get(conversation)?.file, cause, isNotFound }, isReading ? undefined : () => void this.readAgain(conversation), cards)
    }
    else if (phase.kind === 'interrupted') interruptedCard(endEl, phase.message, () => conversation.goOn(ask), cards)
    else if (cutOff) interruptedCard(endEl, '', () => void this.send({ text: conversation.sessionId === undefined ? '' : ask, attachments: [] }), cards)
  }

  private answer?: { saved: SavedDraft; draft: ChatDraft; busy?: boolean; edit?: boolean }

  /** The agent may be blocked in ask --wait. Keep the answer outside its automatic queue until the note is canceled. */
  private stageAnswer(draft: ChatDraft, cancel: CancelQuestion): void {
    const { chatTab: tab, conversation, thread } = this
    if (!thread || !tab || !conversation || !this.matchesThread(conversation) || this.answer || tab.resuming) {
      this.screen?.composer.restore(draft)
      return
    }
    const saved = { id: threadAnswerKey(thread.id), text: JSON.stringify([draft.text, draft.attachments.length, Date.now()]) }
    try {
      const { app } = this.host
      if (readDraft(app, saved.id).text) throw Error()
      writeDraft(app, saved, tab.saved)
      if (readDraft(app, saved.id).text !== saved.text) throw Error()
      tab.saved = undefined
      this.answer = { saved, draft }
      void this.releaseAnswer(this.answer, cancel)
    } catch {
      this.screen?.composer.restore(draft)
      new Notice(t('aiChat.unsent.draftNotSaved'))
    }
  }

  private async releaseAnswer(answer: NonNullable<ChatView['answer']>, cancel?: CancelQuestion): Promise<void> {
    const { conversation, chatTab: tab, screen } = this
    if (this.answer !== answer || !conversation || !tab || !screen || answer.busy || tab.resuming) return
    const { app } = this.host
    const { saved, draft } = answer
    const active = new Set(conversation.deliveries.filter(row => row.intent === 'active').map(row => row.message))
    const owns = () => this.answer === answer && tab === this.chatTab && conversation === this.conversation &&
      !conversation.deliveries.some(row => active.has(row.message) && row.intent !== 'active') &&
      this.manager === this.host.manager() && this.matchesThread(conversation) && readDraft(app, saved.id).text === saved.text
    answer.busy = true
    this.draw()
    try {
      if (!owns() || (cancel && !await cancel(owns)) || !owns() || tab.resuming) return
      // Give the text back to the regular draft/startup path in the same storage write.
      const next = { id: this.rememberedId(tab), text: draft.text }
      writeDraft(app, next, saved)
      if (readDraft(app, saved.id).text || !readDraft(app, next.id).text.includes(next.text)) throw Error()
      this.answer = undefined
      tab.saved = { ...next, text: [tab.saved?.text, next.text].filter(Boolean).join('\n') }
      if (answer.edit) screen.composer.restore(draft)
      else {
        void this.send(draft, 'user')
        this.saveDraft(tab)
      }
    } catch {
      new Notice(t('threadPanel.failed'))
    } finally {
      answer.busy = false
      if (openViews.has(this)) this.draw()
    }
  }

  private shownQueue: readonly ChatDraft[] = []

  private drawQueue(conversation: ChatConversation, el: HTMLElement): void {
    // A past chat has no run to send them in: they go along when it goes on.
    const waits = conversation.queue.length > 0 && conversation.phase.kind === 'idle' && this.shown?.kind === 'run'
    // Left alone while it stays the same, so that its buttons can be pressed.
    const { isOver, readOnly } = this.composerOptions(conversation)
    const queue = conversation.queue
    const state = JSON.stringify([readOnly, this.answer?.saved.text, this.answer?.busy, queue.map((draft) => [draft.id, draft.isHeld, !!draft.deliveryWarning, conversation.canSendNow(draft)]), waits, isOver])
    if (state === el.dataset['drawn'] && queue.every((draft, i) => draft === this.shownQueue[i])) return
    this.shownQueue = queue
    el.dataset['drawn'] = state
    el.empty()
    const tab = this.chatTab
    const run = tab?.record
    const checked = checkedTasks.get(conversation)
    const answer = this.answer
    if (answer) {
      const row = el.createDiv('ai-chat__queued')
      row.createSpan({ cls: 'ai-chat__queued-label', text: t('aiChat.held', 'Not sent') })
      row.createSpan({ cls: 'ai-chat__queued-text', text: answer.draft.text })
      if (answer.edit) row.createSpan({ text: t('threadPanel.reattach', 'Attach your files again before sending.') })
      textButton(row, answer.edit ? t('aiChat.edit', 'Edit') : t('aiChat.sendNow', 'Send now'), () => {
        if (el.contains(row)) void this.releaseAnswer(answer, answer.edit ? undefined : this.thread?.pendingQuestion?.())
      }, 'ai-chat__queued-send').disabled = !!answer.busy
    }
    const individual = waits && tab?.runId && run && tab.conversation === conversation
    // Obsidian was closed on it: the one that is chosen starts its AI again, and the others go on waiting.
    const isCutOff = !isOver && conversation.phase.kind === 'ended' && this.shown?.kind === 'run' && tab?.record?.status === 'interrupted'
    // Of a Bot each that waits can be chosen, also where no AI is connected.
    const isApart = !isOver && !!this.waiting() && (conversation.phase.kind === 'ended' || this.shown?.kind === 'new')
    for (const draft of queue) {
      const row = el.createDiv({ cls: 'ai-chat__queued' })
      const tracked = draft.isHeld && typeof conversation.transferredFrom === 'function'
      const delivery = tracked ? bound(conversation, draft) : undefined
      const moved = delivery && conversation.transferredFrom(delivery)
      const reserved = moved && delivery && unverifiedTransfers.get(moved)?.has(delivery.message)
      if (draft.deliveryWarning || reserved) {
        row.addClass('has-warning')
        row.createSpan({ cls: 'ai-chat__queued-label', text: t('aiChat.unsent.unconfirmed', 'Delivery unconfirmed') })
        row.createSpan({ cls: 'ai-chat__queued-text', text: draft.text })
        row.createDiv({ text: reserved ? t('aiChat.unsent.lastUnknown', 'The last attempt could not be verified. Resend is unavailable.') : draft.deliveryWarning })
        if (draft.hadImages) row.createDiv({ text: t('aiChat.unsent.imagesLost', 'Images were not saved. Attach them again before sending.') })
        else if (!reserved && !checked && individual && tab && run && conversation.sessionId && delivery?.evidence === 'unknown') {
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
      const stopped = individual && draft.isHeld && (!!checked || ('stopped' in draft && draft.stopped))
      const word = conversation.wordOf?.(draft)
      if (stopped || isCutOff || isApart || conversation.canSendNow(draft)) {
        const send = textButton(row, t('aiChat.sendNow', 'Send now'), () => {
          if (word !== undefined && (isCutOff || isApart)) {
            if (this.conversation !== conversation || tab?.resuming || !conversation.queue.includes(draft)) return
            if (this.openTabs && !this.drafts.sendWaiting(word, this.sender)) return this.draw()
            void this.send({ text: draft.text, attachments: draft.attachments, word }, 'user')
            return
          }
          if (isCutOff || checked) {
            if (checked?.starting || this.conversation !== conversation || tab?.resuming || !conversation.queue.includes(draft)) return
            if (checked && moved && delivery && tab && this.manager) {
              if (this.currentDraftTab() !== tab || !this.chatEl.contains(row)) return
              tab.resuming = { draft, manager: this.manager, held: delivery.message }
              this.draw()
              void this.resumeCheckedTask(tab, conversation, checked, tab.resuming)
              return
            }
            // It is with the tab before it leaves the chat: it is never in neither.
            const id = bound(conversation, draft)?.id
            void this.send({ text: draft.text, attachments: draft.attachments }, conversation.isUserDraft?.(draft) ? 'user' : undefined)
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
      }
      if (!isOver) iconButton(row, 'pencil', t('aiChat.edit', 'Edit'), () => {
        if (!conversation.queue.includes(draft)) return
        if (word !== undefined && this.writing !== undefined) {
          this.editWaiting(word)
          this.draw()
          this.screen?.composer.focus()
          return
        }
        if (!this.forget(conversation, draft)) return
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
    if (waits && !checked && (!individual || queue.some(draft => !draft.deliveryWarning && !('stopped' in draft && draft.stopped)))) {
      textButton(el.createDiv({ cls: 'ai-chat__queue-send' }), t('aiChat.sendNow', 'Send now'), () => conversation.sendQueued())
    }
    if (readOnly) el.querySelectorAll('button').forEach(button => { button.disabled = true })
  }

  /** Takes what waits out of its copy on this device first: it would come back otherwise. */
  private forget(chat: ChatConversation, draft: ChatConversation['queue'][number]): boolean {
    const thread = this.manager?.getChatThreads()?.find(chat.host, chat.sessionId)
    const id = bound(chat, draft)?.id ?? draft.copyId
    const gone = !draft.isHeld || (!this.cancelResend && (!thread || !id || this.closePort()?.removeUnconfirmed?.(thread.id, id) === true))
    if (!gone) this.warnDiscard()
    return gone
  }

  private async sendHeld(tab: PaneChat, run: AiRunRecord, chat: ChatConversation, message: symbol): Promise<void> {
    const row = chat.queue.find(draft => bound(chat, draft)?.message === message)
    const delivery = row && bound(chat, row)
    if (!delivery || this.sendingHeld || this.cancelResend) return
    if (this.currentDraftTab() === tab) return this.resendLive(tab, run, chat, delivery, undefined, row)
    this.sendingHeld = { tab, message }
    try { await this.resendLive(tab, run, chat, delivery, undefined, row) }
    finally {
      this.sendingHeld = undefined
      this.surface?.release()
      this.selectedGrant = undefined
    }
  }

  private async resendLive(tab: PaneChat, run: AiRunRecord, chat: ChatConversation,
    delivery: ChatConversation['deliveries'][number], button?: HTMLButtonElement,
    held?: ChatConversation['queue'][number]): Promise<void> {
    const manager = this.manager
    const session = chat.sessionId
    const current = () => !!manager && this.manager === manager &&
      ((held && !button && this.sendingHeld?.message === delivery.message && this.selectedForSend() === tab) ||
        (this.conversation === chat && (this.currentDraftTab() === tab ||
          (!!tab.origin?.bot && this.chatTab === tab && this.contentEl.hasClass('is-chat'))))) &&
      tab.record === run && tab.runId === run.id && tab.host === chat.host && tab.conversation === chat &&
      manager.getConversation(run.id) === chat && manager.getRun(run.id) === run &&
      run.status === 'running' && !!session && chat.sessionId === session && run.sessionId === session &&
      this.liveRun(chat.host, session) === run && !closedHere.has(run) && this.matchesThread(chat) &&
      (!!held || !isShownElsewhere(run.id, this))
    if (!manager || (button && (button.disabled || !this.chatEl.contains(button))) || this.cancelResend || !current() ||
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
      if (button) button.disabled = false
    }
    if (button) button.disabled = true
    this.cancelResend = cancel
    try {
      if (!held && !(await showConfirmModal(this.host.app, {
        title: t('aiChat.unsent.unconfirmed', 'Delivery unconfirmed'), message: choice.warning!, description: delivery.text,
        confirmText: t('aiChat.unsent.resend', 'Resend'), cancelText: t('aiChat.cancel', 'Cancel'),
      }))) return
      if (this.cancelResend !== cancel || !owns() || (button && !this.chatEl.contains(button))) return
      if (chat.holdKept()) return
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

  private async send(draft: ChatDraft, source?: 'user', under = this.chatTab?.named): Promise<void> {
    const { conversation, shown, manager, chatTab: tab } = this
    if (!conversation || !shown || !manager || !tab) {
      if (draft.word !== undefined) this.drafts.stay(draft.word)
      return
    }
    if (!this.threadEnabled(conversation) || !this.matchesThread(conversation) ||
        !this.botMatches(this.shownOrigin().bot, !conversation.isBlank && !!conversation.sessionId)) {
      this.takeBack(tab, draft)
      notifyGone()
      return
    }
    if (shown.kind === 'new') return this.startInput(tab, draft)
    // Before the AI gets it: Obsidian may end at any time after that.
    this.forgetUnsaid(tab)
    this.screen?.messages.showEnd()
    // The one before is not with the AI yet, though it may run already.
    if (tab.resuming || tab.sendingThreadDraft) {
      this.takeBack(tab, draft)
      return
    }
    if (tab.checking === 'pending') {
      tab.resuming = { draft, manager, under }
      this.draw()
      return
    }
    if (shown.kind === 'run' && conversation.phase.kind !== 'ended') {
      const checked = checkedTasks.get(conversation)
      if (checked) {
        tab.resuming = { draft, manager, under }
        this.draw()
        return this.resumeCheckedTask(tab, conversation, checked, tab.resuming, source)
      }
      this.submitRight(tab, conversation, draft, source, under)
      return
    }
    const { sessionId } = conversation
    const record = this.shownRecord()
    if (sessionId === undefined && !record?.taskPath) {
      this.takeBack(tab, draft)
      return
    }
    // Another pane may have gone on with it meanwhile.
    const live = sessionId === undefined ? undefined : this.liveRun(conversation.host, sessionId)
    if (live) {
      const chat = manager.getConversation(live.id)
      if (conversation.pendingSettings) chat?.takeResumePick(conversation)
      this.openRun(live.id)
      return this.shown === shown ? this.takeBack(tab, draft) : this.send(draft, source, under)
    }
    const first = conversation.items.find((item) => item.kind === 'user')
    const firstMessage = first?.kind === 'user' ? first.text : ''
    const chat: ChatToResume =
      shown.kind === 'past'
        ? { ...shown.chat, firstMessage }
        : { firstMessage, record, holdsRequest: conversation.holdsRequest, host: conversation.host, sessionId, cwd: record?.cwd ?? manager.getSessionHistory()?.folder ?? '', title: titleOf(record?.taskName ?? '', conversation), ...(record?.taskPath ? { taskPath: record.taskPath } : {}) }
    const thread = sessionId && manager.getChatThreads()?.find(tab.host, sessionId)
    if (thread && thread.task && !chat.taskPath && [...openViews].some(view => view.manager === manager &&
        view.thread?.id === thread.id && view.thread.project === thread.project)) chat.taskPath = thread.task
    const isTask = !!this.taskOf(conversation)
    const shownMode = under ?? this.taskState(conversation).taskMode
    const { runId } = tab
    const resuming = { draft, manager, under }
    tab.resuming = resuming
    this.draw()
    // What is on screen by the time it has started may be another tab, or another pane; AI may be off.
    const isOn = (): boolean => this.host.manager() === manager
    let next: string | null | undefined
    try {
      // The task it was of runs again, with its timer; otherwise it goes on by itself.
      const bot = this.shownOrigin().bot
      const previous = this.thread && new Set(manager.getRuns())
      const nextMode = async () => {
        await this.learnMode(conversation)
        return isTask ? shownMode ?? withoutFullAccess(conversation.host, conversation.nextMode) : conversation.nextMode
      }
      const resume = async () => {
        const ofTask = bot === undefined ? await this.host.resumeTask(chat) : undefined
        return ofTask === undefined && isOn() && this.matchesThread(conversation) ? this.resumeAlone(chat, await nextMode()) : ofTask
      }
      const launch = sessionId && !bot ? shareLaunch(manager, tab, chat.host, sessionId, chat.cwd, async () => {
        const id = await resume()
        return id ? manager.getRun(id) : undefined
      }) : undefined
      next = launch ? (await launch.result)?.id : await resume()
      const current = this.matchesThread(conversation)
      if (!current && previous && next && isOn()) {
        const run = manager.getRun(next)
        if (run && !previous.has(run) && ![...openViews].some(view => view !== this && view.manager === manager &&
            view.paneTabs.some(other => other.kind === 'chat' && (other.runId === next || launch?.users.has(other))))) {
          if (run.taskPath && this.host.cancelStart) await this.host.cancelStart(run)
          else await this.host.stop(run)
        }
      }
      const started = next && !tab.isEnded && isOn() && current ? manager.getConversation(next) : undefined
      if (next && started && started.phase.kind !== 'ended' && this.botMatches(this.originOf(manager.getRun(next), started).bot, true)) {
        // It turned out to be of a task, which starts with its own settings.
        if (manager.getRun(next)?.taskPath) {
          if (!isTask) holdForMode(started, conversation)
          // Written under that name, as in any other chat.
          else if (shownMode) started.promisedMode ??= shownMode
        }
        started.takeQueue(tab.conversation ?? conversation, conversation)
        const checked = checkedTasks.get(started)
        if (checked) {
          Object.assign(tab, { runId: next, record: manager.getRun(next), sessionId, item: undefined, conversation: started })
          if (this.chatTab === tab) this.fill(tab, { kind: 'run', runId: next, record: tab.record }, started)
          return this.resumeCheckedTask(tab, started, checked, resuming, source)
        }
        tab.resuming = undefined
        const before = !this.onlyBot && sessionId !== undefined && started.phase.kind === 'opening' ? started.items.length : undefined
        if (this.waitsForThread(started)) this.submitRight(tab, started, draft, source, under)
        else started.send(draft, source, under)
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
        pane.followInOtherPane(next, started)
      }
    } catch (error) {
      notifyFailure(error)
    }
    const pane = this.paneOf(tab)
    if (tab.resuming === resuming) pane.giveBack(tab, draft)
    pane.draw()
    pane.drawTabs()
    if (tab.isEnded && isOn()) for (const id of [next, record?.id]) if (id && !isShownElsewhere(id, this)) await this.endRun(id)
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

  /** It is not sent from here: back in the box, where it was written. */
  private takeBack(tab: PaneChat, draft: ChatDraft): void {
    if (draft.word === undefined) this.screen?.composer.restore(draft)
    else this.putBack(tab, [draft])
  }

  /** What was sent to a Bot did not get away. It waits in its chat, each in a row of its own. The only one there is in the box again. */
  private putBack(tab: PaneChat, drafts: readonly ChatDraft[]): void {
    const words = drafts.flatMap(({ word }) => word ?? [])
    for (const word of words) this.drafts.stay(word)
    if (tab === this.chatTab && this.screen) {
      const { onlyWaiting } = this
      if (words[0] === onlyWaiting && !isWritten(this.screen.composer.draft)) this.editWaiting(onlyWaiting)
      this.scheduleDraw()
      if (this.selectedTab() === tab.id) this.screen.composer.focus()
    } else if (words.length && !this.openTabs?.ids.includes(this.writtenIdOf(tab))) notifyNotSent(tab)
  }

  private writtenIdOf(tab: PaneChat): string {
    // One that nothing was sent in is only known by its run.
    const run = tab.sessionId === undefined ? undefined : this.manager?.getRun(tab.runId ?? '')
    return tab.local || tab.id === this.home?.id ? tab.id : this.chatIdOf(run, tab)
  }

  /** The message that was not sent is in its own chat again. */
  private giveBack(tab: PaneChat, draft: ChatDraft | undefined): void {
    if (tab.resuming && tab.resuming.draft === draft) {
      draft = startingDraft(tab)
      tab.resuming = undefined
    }
    if (!draft) return
    if (draft.word !== undefined) return this.putBack(tab, [draft])
    const id = this.openTabs ? this.writtenIdOf(tab) : undefined
    if (tab === this.chatTab) {
      this.screen?.composer.restore(draft)
      this.drafts.flush()
    } else {
      // A tab that was not shown yet may have a text on the device.
      tab.draft = joinDrafts([draft, id === undefined ? tab.draft : this.drafts.get(id), this.savedDraftOf(tab)])
      if (id !== undefined && tab.draft) this.drafts.set(id, tab.draft, tab.host)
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
    const views = [...openViews]
    const conversation = this.manager?.getConversation(record.id)
    if (this.isCoordinator(record, conversation?.sessionId)) return
    const bot = conversation && this.originOf(record, conversation).bot
    const id = conversation && this.chatIdOf(record, conversation)
    const home = views.find(view => id && view.manager === this.manager && view.home?.id === id && homeLaunch.get(view.drafts)?.id === id)
    // An unseen Home still owns its first prompt when the sidebar stops the run.
    const pane =
      views.find(({ chatTab }) => chatTab?.runId === record.id) ??
      home ??
      views.find(({ closedRun }) => closedRun === record.id) ??
      views.find((view) => (view.openTabs ? id && view.openTabs.ids.includes(id) : view.chatTabOf(record.id))) ??
      views.find(view => !view.onlyBot && !view.thread) ??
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
    if (bot !== undefined && (this.openTabs || !isUnnumbered(conversation))) {
      // It waits on this device, by the number of its chat.
      if (!id || toldOfWaiting.has(record) || this.openTabs?.ids.includes(id) || !botWordsWaiting(this.host.app, id).some(({ isUnknown }) => !isUnknown)) return
      toldOfWaiting.add(record)
      notifyNotSent({ title: this.botOf({ bot })?.name ?? titleOf(record.taskName, conversation) })
      return
    }
    const keepQueue = !views.some((view) => view.closedRun === record.id) && this.keepsQueue(conversation, record)
    const isUnsent = !!conversation.undelivered
    const draft = this.takeDraft(conversation, keepQueue, record.id)
    if (!draft && !conversation.queue.length) {
      if (isUnsent) notifyNotSent({ title: titleOf(record.taskName, conversation) })
      return
    }
    if (!draft && this.isKeptApart(conversation)) return
    const tab = this.tabOf({ kind: 'run', runId: record.id, record }, conversation)
    if (draft && !keepQueue && record.status === 'stopped') tab.returnedFrom = record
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

  private async resumeAlone({ host, sessionId, cwd, title }: ChatToResume, mode: NextMode | undefined): Promise<string | null> {
    if (sessionId === undefined) {
      new Notice(t('aiChat.notStartedAnew', 'The task could not be started again, so your message was not sent.'))
      return null
    }
    const record = await this.manager?.resumeAgentSession({ host, sessionId, cwd, name: title, mode })
    return record?.id ?? null
  }

  private openSetup(conversation: ChatConversation, connect?: () => void): void {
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
        else connect?.()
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
    this.cursorRows.clear()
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
        return this.selectedForSend()
      })
    }
    // AI was turned off: what was on its way is not sent any more.
    for (const tab of this.closed) if (tab.resuming && tab.resuming.manager !== this.manager) this.giveBack(tab, tab.resuming.draft)
    // No list has a chat that was stopped before its AI kept it: only its tab leads to what was written.
    for (const tab of this.manager ? this.closed : []) {
      if (tab.sessionId !== undefined || this.manager?.getRun(tab.runId ?? '')) continue
      this.closed.delete(tab)
      this.paneTabs.push(tab)
    }
    this.followTerminals()
    this.unwatchManager =
      this.manager?.onChange((record, change) => {
        const tab = this.chatTabOf(record.id)
        if (record.status === 'stopped' && !this.onlyBot && !record.origin?.bot && tab?.conversation?.isBlank && !tab.origin?.bot &&
            !hasMessages(tab.conversation) && !tab.conversation.undelivered) {
          tab.blank ??= { project: tab.origin?.project }
          this.rememberRightTabs()
        }
        if (tab?.recovery && !tab.beforeFirst) this.refreshCopy(tab)
        // The chats from before a restart are read after the screen is there.
        this.followRuns()
        if (change === 'persisted' && record.status === 'stopped') this.keepUndelivered(record, true)
        this.scheduleList(change === 'persisted')
        this.scheduleDraw()
      }) ?? null
    if (!this.thread) void this.settleTerminals()
  }

  /** Windows is asked whether terminals work, which takes a moment. */
  private async settleTerminals(): Promise<void> {
    const { manager } = this
    if (!manager || manager.supportsShellSessions()) return
    await manager.settleShellSessionSupport()
    if (manager !== this.manager || !manager.supportsShellSessions()) return
    this.screen?.messages.offerTerminal((command) => void this.toTerminal(command))
  }

  /** A project detail and an already open sidebar share the run, never the text boxes. */
  private followInOtherPane(runId: string, chat: ChatConversation): void {
    if (!chat.sessionId || this.onlyBot) return
    for (const view of openViews) {
      if (view === this || view.manager !== this.manager || view.onlyBot || !(this.thread || view.thread) ||
          view.shown?.kind !== 'past' || view.chatTab?.checking === 'pending' || view.chatTab?.resuming ||
          view.conversation?.sessionId !== chat.sessionId || view.conversation.host !== chat.host ||
          !view.matchesThread(chat) || view.terminal || view.opening) continue
      const run = this.manager?.getRun(runId)
      if (run?.cwd && normalizeFolder(run.cwd) === normalizeFolder(view.shown.chat.cwd)) view.openRun(runId)
    }
  }

  private followRuns(): void {
    if (!this.onlyBot || !this.openTabs || this.terminal || this.chatTab?.resuming || this.shown?.kind === 'run') return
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

function stateOf(record: AiRunRecord, conversation: ChatConversation): ActiveChat['state'] {
  return wasCutOff(record) || conversation.phase.kind === 'interrupted' ? 'interrupted' : chatActivity(conversation)
}

function hasMessages(conversation: ChatConversation): boolean {
  return conversation.items.some(({ kind }) => kind === 'user') || conversation.queue.length > 0
}

/** It did not begin before; one that did keeps its name when its AI cannot show it. */
function isBlank(conversation: ChatConversation): boolean {
  return conversation.sessionId === undefined || conversation.isBlank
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

/** An AI that is asked may not know a chat whose file is there: then nothing is said of the file. */
const goneOnly = (file: PastRecord['file']): PastRecord['file'] => (file === 'gone' ? file : undefined)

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
