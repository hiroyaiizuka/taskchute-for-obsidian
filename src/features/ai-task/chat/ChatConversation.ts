/**
 * One conversation with an agent: its process, what was said, what waits for
 * the user, and the messages to be sent when the agent is free. It goes on
 * whether or not a pane shows it.
 */

import type { ChosenModes } from './ChosenModes'
import type { ChatCommandList, ChatCommandStore, ChatConnectionState } from './ChatCommandStore'
import type {
  AvailableCommand,
  ContentBlock,
  RequestPermissionOutcome,
  RequestPermissionRequest,
  SessionConfigOption,
  SessionUpdate,
  StopReason,
} from '@agentclientprotocol/sdk'
import type { QuotaStatusResponse } from '@agentclientprotocol/sdk/unstable'
import {
  AcpAuthRequiredError,
  AcpClient,
  AcpExitError,
  AcpSignInCancelledError,
  type AcpClientEvents,
  type AcpSignInMethod,
} from '../acp/AcpClient'
import { AcpRequestError } from '../acp/AcpConnection'
import { isAcpReady, type AcpSetupItem } from '../acp/acpSetup'
import { getAcpAgent, MANUAL_MODE_OPTION, type AcpLaunch } from '../acp/acpAgents'
import { getAvailableReasoningModes } from '../config/AiTaskAdvancedOptions'
import type { AiStreamEvent, AiTaskHost, Waiting } from '../types'
import { RUN_ID_ENV } from '../services/AiRunEnv'
import type { AiRunExitOutcome, AiRunProcessHandle } from '../services/dispatchers/Dispatcher'
import { ChatTranscript, addEvents, type ChatAttachment, type ChatItem } from './ChatTranscript'
import { choicesOf, missingSettings, nextSetting, type ChatChoice, type ChatLaunchSettings, type ChatSettingCategory, type NextMode } from './chatLaunchSettings'
import { agentText, heldForPermission, modeWithoutRecord, notFoundText } from './chatWording'
import { reopenedItems, type KeptItems } from './reopenedItems'
import { actualMode, isWithin, unlistedModeName } from './startPermission'
import { unseen } from './unseen'
import { getCurrentLocale, t } from '@/i18n'

/** A refused setting has no effect (undefined). A success without a mode leaves it unknown (null). */
type ModeReport = Promise<string | null | undefined>

interface OpeningMode {
  value: string
  /** A later Plan can still refer to this one when its refusal arrives. */
  refusedPlan?: { previous?: OpeningMode }
  explicit?: boolean
  requested?: boolean
  result?: Promise<void | { error: unknown }>
  reports?: ModeReport[]
}

type ModeSource = 'menu' | 'picker' | 'handoff' | 'recheck'

interface ModeChange extends OpeningMode {
  source: ModeSource
  outcome?: 'confirmed' | 'refused'
  /** The exact Manual restriction still in force while confirming a notified Plan. */
  replacesManual?: OpeningMode
  /** A later choice can arrive before a refused Plan has finished checking earlier writes. */
  beforePlan?: ModeChange[]
  previous: string | boolean
  sendFrom?: number
  reports: ModeReport[]
  conflict: boolean
  restriction?: string
  recheck?: () => void
}

type SettingSource = 'explicit' | 'current' | 'saved' | 'task'

export type ChatModelSelection = Pick<ChatLaunchSettings, 'model' | 'thought_level'> & {
  modelSource?: SettingSource
  effortSource?: SettingSource
  /** A blank tab can reload untouched defaults from preferences. */
  fromDefaults?: true
}

export interface ChatDraft {
  text: string
  attachments: readonly ChatAttachment[]
  /** They were not saved. */
  hadImages?: boolean
  /** Its number on this device, which keeps it until its AI has it. */
  word?: string
}

type WordNow = 'queued' | 'waiting' | 'unconfirmed'

/** What a person wrote, kept on this device from before its AI gets it until it is known to have it. */
export interface WrittenWords {
  /** It is in this chat now. `isTask`: a schedule asks it. Returns its number. */
  take(draft: ChatDraft, isTask: boolean): string
  /** When false it is not sent. `isAgain`: the person was told that it may arrive twice. */
  prepare(id: string, isAgain: boolean): boolean
  /** Called right before its AI is given it, and only when true. */
  hand(id: string): boolean
  /** Its AI is at work on it, or is not after all. */
  answered(id: string, isAnswered: boolean): void
  /** `queued` goes out in its turn, `waiting` when the person says so. */
  settle(id: string, now: WordNow | 'received' | 'removed'): void
  /** Nobody sent it, wrote on it or removed it from another place. */
  waits(id: string): boolean
  /** The chat is over: nothing goes out by itself any more. */
  leave(): void
}

/** One that waits for the person, as this device has it. */
export interface WaitingWord {
  id: string
  attempt: number
  /** It may have arrived. */
  isUnknown: boolean
  /** A schedule asked it. */
  isTask: boolean
  draft: ChatDraft
}

export interface QueuedDraft extends ChatDraft {
  id: number
  /** It waited when the AI was stopped: it goes out only when the user says so. */
  isHeld: boolean
  /** Already shown and logged before sending was deferred. */
  shown?: true
  /** Handed over, but no evidence of receipt. */
  deliveryWarning?: string
  /** The previous run logged this draft, not the run that took over its queue. */
  transferred?: true
  /** What the previous run called it, where its record stayed there. */
  copyId?: string
  /** Obsidian ended while it waited. */
  isLeft?: true
}

/** A settings hold can be lifted as a group. A stopped request needs its own action. */
type PendingDraft = QueuedDraft & { stopped?: boolean }

// Local to one live handover. Neither a session id nor the text identifies a message.
const messageKey = Symbol('message')
type Tracked = ChatDraft & { [messageKey]?: symbol }
type Delivery = Readonly<{
  id: string
  message: symbol
  attempt: number
  text: string
  images: number
  handed: boolean
  evidence: 'queued' | 'notDelivered' | 'authRefused' | 'unknown' | 'received'
  intent: 'active' | 'stopped' | 'closed' | 'cancelled'
}>
type Entry = { draft: Tracked; view: Delivery; choice?: symbol; origin?: ChatConversation; source?: 'user'; isWord?: boolean; isTask?: boolean }
type RestoredRow = {
  source?: 'user'
  id: string
  attempt: number
  text: string
  evidence: Exclude<Delivery['evidence'], 'received'>
  hasImage?: boolean
  notes?: readonly ChatAttachment[]
}
type Prepared = { prompt: ContentBlock[]; instructions?: string; check(): boolean; uncertain: boolean; restored?: Entry }
type Resend = { cancel: () => void; warning?: string; confirmDuplicate?: () => Promise<void>; send?: () => Promise<void> }

/** The messages as one, in their order; undefined when there is nothing in them. */
export function joinDrafts(drafts: readonly (ChatDraft | null | undefined)[]): ChatDraft | undefined {
  const text = drafts.map((draft) => draft?.text).filter(Boolean).join('\n')
  const attachments = drafts.flatMap((draft) => draft?.attachments ?? [])
  return text || attachments.length > 0 ? { text, attachments, hadImages: drafts.some((draft) => draft?.hadImages) || undefined } : undefined
}

/** What the conversation is doing. */
export type ChatPhase =
  /** The agent is starting, or the conversation is being opened. */
  | { kind: 'opening' }
  /** Something the agent needs is not there; `items` says what. */
  | { kind: 'setup'; items: readonly AcpSetupItem[]; checking: boolean }
  | { kind: 'signIn'; methods: readonly AcpSignInMethod[]; state: 'choosing' | 'inBrowser' | 'checking'; problem?: SignInProblem }
  | { kind: 'idle' }
  | { kind: 'working' }
  /** The agent's process ended by itself; without a message, the user stopped it while it started. */
  /** `isNotFound`: its agent has no such conversation. */
  | { kind: 'interrupted'; message?: string; isNotFound?: true }
  /** The conversation is over; nothing can be sent to it. */
  | { kind: 'ended' }

export type SignInProblem = { kind: 'cancelled' } | { kind: 'stillSignedOut' } | { kind: 'failed'; message: string }

/** Lines the conversation adds itself; the pane words them. */
export type ChatNotice =
  | 'stopped'
  | 'refused'
  | 'limit'
  | 'notReplayed'
  | 'noImages'
  | 'modelUnchanged'
  | 'effortUnavailable'
  | { missing: ChatSettingCategory }
  /** It is in a narrower permission than the chosen one, and goes on. */
  | { startedIn: string; wanted: string }

export interface ChatConversationDeps {
  commandStore?: ChatCommandStore
  /** Where the permission the person chooses is kept for when the chat is opened again. */
  chosenModes?: ChosenModes
  host: AiTaskHost
  cwd: string
  clientVersion: string
  gateway: ConstructorParameters<typeof AcpClient>[0]['gateway']
  resolveLaunch(): Promise<AcpLaunch>
  /** Looks at everything the agent needs. */
  checkSetup(onChange: (items: readonly AcpSetupItem[]) => void): Promise<readonly AcpSetupItem[]>
  /** A note of the vault as the agent opens it, and its text. */
  noteUri(path: string): string
  readNote(path: string): Promise<string>
  noticeText(notice: ChatNotice): string
  /** Environment of the agent's process on top of its own. */
  env?: Readonly<Record<string, string>>
  settings?: ChatLaunchSettings
  /** Permissions are given without asking: the user chose so, and the agent has no mode for it. */
  allowsEverything?: boolean
  /** It may only answer: whatever it asks to be allowed is refused. */
  isReplyOnly?: boolean
  /** Nobody goes on with it after its one answer. */
  isOnce?: boolean
  /** Goes along with the first message, for the agent only; read when it is sent. */
  instructions?(): Promise<string | undefined>
  /** The conversation to go on with, by the agent's own id. */
  sessionId?: string
  /** The permission that conversation goes on in, as it was shown. */
  mode?: NextMode
  /** Finds that permission as the conversation is opened, where it was shown nowhere. */
  findMode?(): Promise<ChatChoice>
  /** What is on screen of it already, when it goes on from another process. */
  shown?: readonly ChatItem[]
  /**
   * Looks again at where `shown` was read, just before the agent goes on with
   * the conversation: undefined when it is still so, otherwise what is there
   * now, or null when only the agent can tell.
   */
  recheckShown?(): Promise<readonly ChatItem[] | null | undefined>
  /** What was said, for the log. */
  onEvent?(event: AiStreamEvent): void
  /** What waits is another now, or is just about to be handed over: it is kept before anything else happens. */
  onWaiting?(): boolean | void
  /** Of a chat with a Bot. */
  words?: WrittenWords
  /** Bind the thread at handoff. Only a receipt for this attempt can use it. */
  onUserPrompt?(): ((sentAt: number) => void) | undefined
  coordinatorCurrent?(step?: 'handoff' | 'refused'): boolean
  /** The user did something in it; not what it does by itself, nor that it is read. */
  onUsed?(): void
  /** What is left of the account's plan, each time the agent says so. */
  onQuota?(status: QuotaStatusResponse): void
  createClient?: (options: { launch: AcpLaunch; events: AcpClientEvents }) => AcpClient
}

const AUTH_REPLY = /please run \/login|not logged in|invalid api key|oauth token (?:has )?expired/iu
const AUTH_REPLY_LENGTH = 200
const isSignInNotice = (reply: string): boolean => reply.trim().length <= AUTH_REPLY_LENGTH && AUTH_REPLY.test(reply)
/** The whole of what an agent says when it did nothing with the message. Said along with anything else, it may have begun. */
const ONLY_NOTICE = /^(?:(?:not logged in|(?:session|login|oauth token)(?: has)? expired|invalid api key|failed to authenticate|(?:please )?run \/login(?: to sign in again)?)(?:[\s.:·]+|$))+$/iu
/** What an agent answers when it has no such conversation (ACP: resource not found). */
const NO_SUCH_SESSION = -32002
/** Its words for that say nothing to a person; any others stay. */
const NOT_FOUND = /^resource not found\b/iu
/** What an agent also says of a conversation in which it does nothing. All else counts as work, drawn in the chat or not. */
const IDLE_UPDATES: ReadonlySet<SessionUpdate['sessionUpdate']> = new Set([
  'user_message_chunk', 'available_commands_update', 'current_mode_update', 'config_option_update', 'session_info_update', 'usage_update', 'notice',
])
/** What only an AI that has the message does. What is said may be a word of its program instead. */
const WORK_UPDATES: ReadonlySet<SessionUpdate['sessionUpdate']> = new Set(['agent_thought_chunk', 'tool_call', 'tool_call_update', 'plan'])
/** In a few words a program says that it could not ask its AI. An answer with one of them in it is taken for that as well. */
const MAYBE_NOTICE = /error|fail|limit|quota|credit|billing|usage|overload|unavailable|timed? ?out|connect|network|offline|log(?:ged)?[ -]?in|sign(?:ed)?[ -]?in|auth|api key|token|try again|retry|abort|cancel|interrupt|too long|not (?:found|supported|available)/iu
const NOTICE_LENGTH = 1000
/** Less than this may go on as anything. */
const ANSWER_LENGTH = 20
// claude-agent-acp 0.119.0. Full access still requires the separate confirmation.
const PLAN_APPROVALS = new Map([
  ['exit-plan-auto', 'auto'],
  ['exit-plan-accept-edits', 'acceptEdits'],
  ['exit-plan-default', 'default'],
])

export function deliveryWarning(): string {
  return t('aiChat.unsent.warning', 'Delivery unconfirmed. Resending may create a duplicate.')
}

export class ChatConversation {
  private transcript: ChatTranscript
  private readonly listeners = new Set<() => void>()
  private client: AcpClient | null = null
  private phase_: ChatPhase = { kind: 'idle' }
  private queue_: readonly PendingDraft[] = []
  private readonly messages = new Map<symbol, Entry>()
  /** Those that a line of the chat says. */
  private readonly said = new Set<symbol>()
  private readonly lines = new Map<symbol, number>()
  /** Those that `deps.words` keeps which its AI was given: only they are in the log. */
  private readonly logged = new Set<symbol>()
  /** What `deps.words` was told last of each that waits here. */
  private readonly toldWords = new Map<symbol, WordNow>()
  /** Those not handed over because of the permission the agent was in. */
  private readonly heldBack = new Set<symbol>()
  /** The permission that was named on screen as a message was written, until it is kept or why it is not was said. Two panes can name two. */
  private readonly writtenUnder = new Map<symbol, NextMode>()
  private restoredChoice?: symbol
  /** Those of the queue that are being handed over in the middle of a reply. */
  private readonly handing = new Map<number, 'preparing' | 'pending'>()
  private nextDraftId = 1
  /** Sent, but the agent never got to see it: it goes first once the agent can. */
  private unsent: ChatDraft | null = null
  /** A task resumed without its chat on screen keeps the first message editable while it starts. */
  private queueFirst = false
  /** Handed to the transport. Receipt requires a response to this turn. */
  private given: ChatDraft | null = null
  /** Sent for the user, who did not write it. */
  private automatic: ChatDraft | null = null
  private taskPrompt?: symbol
  private continuation?: ChatDraft
  private signInHold?: { draft: ChatDraft; delivery?: true }
  /** On screen, but the agent never got it before the chat was over. */
  private left: ChatDraft | undefined
  private sessionId_: string | undefined
  private firstSessionGeneration?: number
  /** Opened here, and nothing was sent to the agent in it, which keeps no such conversation. */
  isBlank = false
  /** Its first turn was cut off by a sign-in, and its agent may not have kept it. */
  private mayStartAnew?: true
  /** Its agent does not know it, and it was never answered. */
  isUnknown = false
  /** It began here, and its agent may have ended before it put anything of it down. */
  get mayBeUnknown(): boolean {
    return this.isBlank || this.isUnknown || (this.deps.sessionId === undefined && !this.isAnswered)
  }
  private get isAnswered(): boolean {
    return this.items.some(({ kind }) => kind === 'reply' || kind === 'tool')
  }
  /** The instructions have not gone out yet. */
  private owesInstructions = false
  /** What happened beside the chat since the last message. */
  private mentions: string[] = []
  /** What was handed over in the middle of this turn: after a stop nobody knows whether the agent read it. */
  private turn: {
    approvedMode?: string
    /** Its message was taken back while it was prepared. */
    withdrawn?: true
    /** What its agent did with it before a sign-in that ran out: anything but words, and its words. */
    hasActed?: true
    reply?: string
    /** What its agent said and did since it was given the message, without what it still had to say of an earlier one. */
    said?: string
    isWorking?: true
    /** The one before was broken off: what comes now may be of that one. */
    isAfterStop?: boolean
    /** As this device was told. */
    isAnswered?: boolean
    injected: QueuedDraft[]; stopped?: true; failed?: true; isHeld?: true; noContinuation?: true
    received?: () => void
    userReceipt?: (attempt: Delivery) => void
  } = { injected: [] }
  /** Of what its agent said and did, in this turn and before it. */
  private readonly turnIds = new Set<string>()
  private earlierIds: ReadonlySet<string> = new Set()
  private commands_: readonly AvailableCommand[] | null = null
  private commandSession?: string
  private options_: readonly SessionConfigOption[] = []
  private restoringMode?: Promise<void>
  private openingMode?: OpeningMode
  /** Only a Plan notification after this refusal can make a checked Plan a new choice. */
  private manualRefusal?: 'refused' | SessionConfigOption | 'checking'
  /** Only the latest live mode request can release a send deferred by this choice. */
  private changingMode?: ModeChange
  private readonly pendingModeWrites = new Set<ModeChange>()
  private readonly settingReports = new Set<ModeReport>()
  // A rejected replacement cannot settle an earlier conflict on this connection.
  private needsModeCheck = false
  private modeUnconfirmed = false
  /** The permission shown before there was an agent to ask. What was written under it is not handed over in another. */
  promisedMode?: NextMode
  /** A past chat of an agent that has no other permission, and tells of none. */
  private asksAlways = false
  /** Whether a message for it waits with a project, which keeps its own and says why it is held. */
  waitsElsewhere?: () => boolean
  /** The permission that was chosen, or the one the person was told of since. '' when the agent did not say; undefined when it is left to the agent. */
  private chosenMode?: string
  /** It was looked up, not chosen or shown. */
  private hasFoundMode = false
  /** Something was handed over on this connection, or is about to be written with its permission in sight. */
  private modeChecked = false
  private heldNotice?: number
  /** Why a message waits, as the screen of this chat said it, until that of a kept copy beside it did too. */
  private saidHere?: { reason: string; mode?: string; modeSelection: number }
  /** What the person asked for and the agent did not do, until a screen has shown it. */
  private unseenRefusal?: ChatChoice
  private tellsRefusal = false
  /** Answers of the questions that are open, by the item that shows them. */
  private readonly questions = new Map<number, (outcome: RequestPermissionOutcome) => void>()
  /** The history is on screen already while a conversation is opened again. */
  private muted = false
  /** The history as the agent is saying it. It takes the place of what is on screen once it is whole. */
  private replay: ChatTranscript | null = null
  /** Only the agent can tell what was said: what is on screen is of before. */
  private isOutdated = false
  private historyKnown = false
  /** What `deps.shown` was read from has not been looked at again. */
  private owesRecheck = true
  /** Bumped when the agent is started or left, so that what an earlier one still does is dropped. */
  private generation = 0
  /** What was kept of a run whose process is gone, and what is on screen of it. */
  private kept?: KeptItems & { shown: readonly ChatItem[] }
  private reopeningGeneration?: number
  private modeSelection = 0
  private modeForTask?: string
  private modeMenu = 0
  /** The reply that is being written, for the log. */
  private replyText = ''
  private wantedSettings: ChatLaunchSettings
  private launchSettingsApplied = false
  /** Separate from the settings to restore: an agent can refuse a pick. */
  private modelPending?: ChatModelSelection
  /** A model picked while the permission picker is unavailable. Null requires another pick. */
  private recoveryModel?: string | null
  /** Resume only a send deferred by this change. An earlier error may have left other drafts waiting. */
  private changingModel: false | { sendFrom?: number } = false
  /** The process ended while it was answering. */
  private wasCutOff = false
  private ended = false

  constructor(private readonly deps: ChatConversationDeps) {
    this.transcript = new ChatTranscript(deps.shown)
    this.sessionId_ = deps.sessionId
    const mode = deps.isReplyOnly ? getAcpAgent(deps.host).replyOnly?.mode : undefined
    this.wantedSettings = { ...deps.settings, ...(mode ? { mode } : {}) }
    if (!deps.isReplyOnly) this.chosenMode = deps.settings?.mode
    this.owesInstructions = deps.instructions !== undefined
    if (deps.mode) this.takeMode(deps.mode)
  }

  get host(): AiTaskHost {
    return this.deps.host
  }

  get items(): readonly ChatItem[] {
    return this.transcript.items
  }

  get phase(): ChatPhase {
    return this.phase_
  }

  get queue(): readonly QueuedDraft[] {
    return this.queue_.filter(({ id }) => !this.handing.has(id))
  }

  /** Ordered, non-destructive view for the owner before stop or close. */
  get deliveries(): readonly Delivery[] {
    return Array.from(this.messages.values(), entry => entry.view)
  }

  /** Only the first handoff of the actual prompt being answered, never a steer, transfer or retry. */
  promptForThreadClose(): Delivery | undefined {
    const draft = this.given
    if (this.phase.kind !== 'working' || !draft || draft !== this.unsent || this.turn.stopped) return
    const entry = this.entry(draft)
    if (!entry || entry.origin) return
    const { view } = entry
    if (view.handed && view.attempt === 1 && view.intent === 'active' && view.evidence === 'unknown' &&
        !view.images && view.text.trim()) return view
  }

  /** Only the current, exact revision of a moved message can identify its first owner. */
  transferredFrom(view: Delivery): ChatConversation | undefined {
    const entry = this.messages.get(view.message)
    const origin = entry?.origin
    if (origin && entry.view === view && origin.ended && this.sessionId && origin.sessionId === this.sessionId &&
        origin.host === this.host && origin.deps.cwd === this.deps.cwd) return origin
  }

  isTaskPrompt(message: symbol): boolean {
    return this.taskPrompt === message
  }

  /** ■ was pressed, or the sign-in cancelled, before the AI got the task's own request: a new run of this chat must not ask it by itself. */
  get holdsRequest(): boolean {
    const view = this.taskPrompt && this.messages.get(this.taskPrompt)?.view
    return !!view && !view.handed && (view.intent === 'stopped' || view.intent === 'cancelled')
  }

  /** ■ on the task itself, which ends the chat. */
  stopRequest(): void {
    if (this.taskPrompt && !this.messages.get(this.taskPrompt)?.view.handed) this.stopRequests()
  }

  private accept(input: ChatDraft, message = Symbol(), source?: 'user'): Tracked {
    const attachments = Object.freeze(input.attachments.map(a => Object.freeze({ ...a })))
    const draft = { text: input.text, attachments, [messageKey]: message }
    const view: Delivery = Object.freeze({
      id: input.word ?? window.crypto.randomUUID(), message, attempt: 1, text: input.text, images: attachments.filter(a => a.kind === 'image').length,
      handed: false, evidence: 'queued', intent: 'active',
    })
    this.messages.set(message, { draft, view, source, isWord: input.word !== undefined, isTask: source !== 'user' })
    return draft
  }

  private entry(draft: Tracked): Entry | undefined {
    const key = draft[messageKey]
    return key && this.messages.get(key)
  }

  private record(draft: ChatDraft, change: Partial<Delivery>): void {
    const entry = this.entry(draft)
    if (!entry || entry.view.evidence === 'received') return
    const before = entry.view
    entry.view = Object.freeze({ ...before, ...change })
    entry.choice = undefined
    if (change.evidence === 'received') {
      this.release(entry.view.message)
      if (entry.isWord) this.deps.words?.settle(before.id, 'received')
    } else if (change.evidence === 'authRefused' && entry.isWord) this.deps.words?.settle(before.id, 'queued')
    if (draft !== this.given || change.evidence !== 'received' || entry.view.intent !== 'active') return
    const userReceipt = this.turn.userReceipt
    delete this.turn.userReceipt
    userReceipt?.(before)
    if (this.turn.received) {
      const received = this.turn.received
      delete this.turn.received
      this.deps.onEvent?.({ kind: 'user-text', text: draft.text })
      received()
    }
  }

  private stopMessages(intent: Delivery['intent']): void {
    this.restoredChoice = undefined
    for (const { draft, view } of this.messages.values()) {
      if (intent === 'closed' && this.isOwnRequest(draft) && this.holdsRequest) continue
      this.record(draft, { intent, evidence: view.evidence === 'queued' ? 'notDelivered' : view.evidence })
    }
  }

  /** The caller must re-prove the originating tab, owner, run and current revision. */
  prepareResend(view: Delivery, target: ChatConversation, owns: () => boolean): Resend | undefined {
    const entry = this.messages.get(view.message)
    if (!entry || entry.view !== view) return
    return this.prepareEntry(entry, target, owns, false)
  }

  /** The manager proves the selected row, revision, resumed thread and absence of attachments.
   * A queued row is eligible only when it was never handed over. Do not import it as history. */
  prepareRestoredResend(row: RestoredRow, owns: () => boolean): Resend | undefined {
    this.restoredChoice = undefined
    if (!this.sessionId || (this.deps.sessionId ?? this.sessionId) !== this.sessionId || this.isBlank) return
    return this.prepareSavedRow(row, owns)
  }

  /** Only the manager can prove the original run never obtained a session and reserve the selected row. */
  prepareFirstDelivery(
    row: RestoredRow & { evidence: 'notDelivered'; hasImage: false },
    owns: () => boolean,
  ): { cancel(): void; send(): Promise<void> } | undefined {
    this.restoredChoice = undefined
    const eligible = () => row.evidence === 'notDelivered' && row.hasImage === false &&
      !('handed' in row && row.handed) && this.deps.sessionId === undefined && this.isBlank &&
      this.firstSessionGeneration === this.generation && !this.messages.size && !this.queue_.length &&
      !this.items.some(item => item.kind === 'user')
    if (!eligible()) return
    const choice = this.prepareSavedRow(row, () => owns() === true && eligible())
    if (choice?.send) return { cancel: choice.cancel, send: choice.send }
  }

  private prepareSavedRow(row: RestoredRow, owns: () => boolean): Resend | undefined {
    const { id, attempt, text, evidence, notes = [] } = row
    if (typeof id !== 'string' || !id.trim() || typeof text !== 'string' || !(text.trim() || notes.length) ||
        !Number.isSafeInteger(attempt) || attempt < 1 || attempt >= Number.MAX_SAFE_INTEGER ||
        !['queued', 'notDelivered', 'authRefused', 'unknown'].includes(evidence)) return
    const valid = () => owns() === true && row.id === id && row.attempt === attempt && row.text === text &&
      row.evidence === evidence && !row.hasImage && !('images' in row && row.images) &&
      !(evidence === 'queued' && 'handed' in row && row.handed) &&
      !this.deliveries.some(item => item.id === id)
    const message = Symbol()
    const draft = { text, attachments: notes, [messageKey]: message }
    const view: Delivery = Object.freeze({
      message, id, attempt, text, images: 0, handed: evidence === 'unknown',
      evidence: evidence === 'queued' ? 'notDelivered' : evidence, intent: 'closed',
    })
    return this.prepareEntry({ draft, view, source: row.source }, this, valid, true)
  }

  private prepareEntry(entry: Entry, target: ChatConversation, owns: () => boolean, restored: boolean): Resend | undefined {
    const { view } = entry
    const { client, sessionId, turn, generation } = target
    if (!client || !sessionId || view.evidence === 'received' ||
        view.evidence === 'queued' || (this !== target && !this.ended) || this.host !== target.host ||
        (this.sessionId && !this.isBlank && this.sessionId !== sessionId)) return
    const matches = () => {
      try {
        return owns() === true && target.client === client && client.isRunning && client.currentSessionId === sessionId &&
          target.sessionId === sessionId && target.generation === generation && !target.ended &&
          !target.modeUnconfirmed && !target.changingMode && !target.changingModel && target.recoveryModel === undefined
      } catch { return false }
    }
    const ready = () => matches() && target.phase.kind === 'idle' && target.turn === turn && !target.unsent &&
      (restored || this.messages.get(view.message) === entry) && entry.view === view &&
      (!entry.origin || (this === target && this.transferredFrom(view) === entry.origin)) &&
      (!view.images || client.promptCapabilities.image)
    if (!ready()) return
    for (const other of this.messages.values()) other.choice = undefined
    const choice = entry.choice = Symbol()
    this.restoredChoice = restored ? choice : undefined
    const current = () => entry.choice === choice && (!restored || this.restoredChoice === choice)
    const cancel = () => {
      if (entry.choice === choice) entry.choice = undefined
      if (this.restoredChoice === choice) this.restoredChoice = undefined
    }
    const uncertain = view.evidence === 'unknown'
    let used = false
    const send = async () => {
      if (used || !current()) return
      used = true
      if (!ready()) { cancel(); return }
      const { draft } = entry
      let prompt: ContentBlock[]
      let instructions: string | undefined
      try {
        prompt = await target.toPrompt(draft, client)
        if (target.owesInstructions && !target.isCommand(draft)) instructions = await target.deps.instructions?.()
      } catch { cancel(); return }
      if (!current() || !ready()) { cancel(); return }
      if (restored || entry.origin) {
        const queued = this.queue_.find(d => this.entry(d) === entry)
        // onUsed may synchronously replace the tab. No observer between the last proof and prompt.
        target.deps.onUsed?.()
        const check = () => ready() === true && current() && (restored || (!!queued && this.queue_.includes(queued)))
        void this.run(draft, undefined, { prompt, instructions, check, uncertain, restored: entry })
        cancel()
        if (this.messages.get(view.message) === entry && entry.view.attempt === view.attempt + 1 && entry.view.handed) {
          if (queued) this.showQueued(queued)
          else this.show(draft)
        }
        return
      }
      cancel()
      const queued = this.queue_.find(d => this.entry(d) === entry)
      this.queue_ = this.queue_.filter(d => this.entry(d) !== entry)
      if (this !== target) {
        if (this.unsent && this.entry(this.unsent) === entry) this.unsent = null
        if (this.given && this.entry(this.given) === entry) this.given = null
        this.messages.delete(view.message)
        target.messages.set(view.message, entry)
      }
      target.record(draft, { attempt: view.attempt + 1, handed: false, evidence: 'queued', intent: 'active' })
      const show = () => {
        target.deps.onUsed?.()
        if (this !== target || !queued?.shown) target.show(draft)
      }
      void target.run(draft, show, { prompt, instructions, check: matches, uncertain })
    }
    return uncertain ? { warning: deliveryWarning(), cancel, confirmDuplicate: send } : { cancel, send }
  }

  get sessionId(): string | undefined {
    return this.sessionId_
  }

  get commands(): readonly AvailableCommand[] {
    return this.commands_ ?? this.savedCommands() ?? []
  }

  private get commandScope() {
    return { host: this.host, cwd: this.deps.cwd, sessionId: this.sessionId }
  }

  private savedCommands(): readonly AvailableCommand[] | undefined {
    if (!this.deps.isReplyOnly) return this.deps.commandStore?.read(this.commandScope)
  }

  commandList(connection: ChatConnectionState): ChatCommandList {
    if (this.commands_ && connection.kind === 'connected') return { source: 'live', commands: this.commands_ }
    const saved = this.savedCommands()
    return { source: saved ? 'saved' : 'unknown', commands: saved ?? [], connection }
  }

  retryConnection(): void {
    if (this.phase_.kind !== 'interrupted' && !(this.phase_.kind === 'setup' && !this.phase_.checking)) return
    if (this.unsent) this.deferShown(this.unsent, true)
    this.holdQueue()
    this.turn = { injected: [] }
    this.wasCutOff = false
    void this.open()
  }

  /** Only shown so far: no agent was started for it since Obsidian was opened, and nobody ended it. */
  get isUntouched(): boolean {
    return this.generation === 0
  }

  /** The permission the agent says it is in. */
  get modeNow(): ChatChoice | undefined {
    const mode = this.options_.find(({ category }) => category === 'mode')
    if (!mode) return undefined
    const current = String(mode.currentValue)
    return choicesOf(mode).find(({ value }) => value === current) ?? { value: current, name: current }
  }

  /**
   * For an agent that is connected again: goes on in the permission `from` ran in, and hands nothing over in another.
   * A choice that is still to be applied wins.
   */
  private keepMode(from: ChatConversation = this): void {
    this.promisedMode ??= from.promisedMode
    if (this.promisedMode || this.deps.isReplyOnly || this.openingMode || this.modeUnconfirmed || !from.launchSettingsApplied) return
    const ran = from.modeNow
    this.promisedMode = ran
    // A task that asks for no permission leaves it to its agent.
    if (this.deps.env?.[RUN_ID_ENV] && this.deps.settings?.mode === undefined) return
    // Full access is given by the person each time.
    if (ran && !from.options_.includes(MANUAL_MODE_OPTION) && ran.value !== getAcpAgent(this.host).modes?.['skip-permissions']) {
      this.wantedSettings = { ...this.wantedSettings, mode: ran.value }
    }
  }

  /** The permission this chat goes on in when it is opened again; undefined when only its record can tell. */
  get nextMode(): NextMode | undefined {
    const { promisedMode, modeNow, host } = this
    if (this.deps.isReplyOnly) return undefined
    if (!getAcpAgent(host).modes) return modeWithoutRecord(host, false)
    if (promisedMode?.value) return { ...promisedMode, name: agentText(promisedMode.name) }
    return modeNow && !this.modeUnconfirmed ? { value: modeNow.value, name: agentText(modeNow.name) } : undefined
  }

  /** For a past chat that is not connected: goes on in `next`, and hands nothing over in another. */
  goOnIn(next: NextMode): void {
    this.takeMode(next)
    this.changed()
  }

  /** The person chose `next` for a chat that is not connected, or is only now being. */
  pickMode(next: ChatChoice): void {
    this.rememberChoice(next.value)
    this.takePick({ ...next, recheck: this.sessionId_ ? this.deps.chosenModes?.recheckOf(this.host, this.sessionId_) : undefined })
  }

  /** Goes on in what was chosen in the chat this one takes the place of. */
  takePick(next: NextMode): void {
    this.openingMode = undefined
    this.modeUnconfirmed = false
    this.chooseForCoordinator('mode', next.value)
    this.goOnIn({ ...next, isPicked: true })
  }

  private rememberChoice(mode: string): void {
    if (this.sessionId_) this.deps.chosenModes?.choose(this.host, this.sessionId_, mode)
  }

  private takeMode(next: NextMode): void {
    if (!getAcpAgent(this.host).modes) {
      this.asksAlways = true
      return
    }
    this.promisedMode = next
    this.chosenMode = next.value
    this.wantedSettings = { ...this.wantedSettings, mode: next.value }
    // It was given in this chat, and is on screen as such.
    if (next.value === getAcpAgent(this.host).modes?.['skip-permissions']) this.chooseForCoordinator('mode', next.value)
  }

  /** Another window can have changed the permission since it was shown: the agent is put in that one, which holds what was written. */
  private async recheckMode(): Promise<void> {
    const promised = this.promisedMode
    if (!promised) return this.findMode()
    const now = await promised.recheck?.().catch(() => undefined)
    if (!now?.value || this.promisedMode !== promised) return
    this.wantedSettings = { ...this.wantedSettings, mode: now.value }
    this.promisedMode = { ...promised, since: now }
  }

  /** Nobody was shown a permission for this past chat: it still goes on in its own, and in no wider one. */
  private async findMode(): Promise<void> {
    if (this.chosenMode !== undefined || this.deps.isReplyOnly || !getAcpAgent(this.host).modes) return
    const mode = this.openingSettings.mode ?? (await this.deps.findMode?.().catch(() => undefined))?.value
    // The person may have chosen one meanwhile.
    if (!mode || this.promisedMode || this.chosenMode !== undefined) return
    this.chosenMode = mode
    this.hasFoundMode = true
  }

  /** The agent is left in the permission it came back in, unless that is a wider one than the chat had. */
  private narrowToFound(): void {
    if (!this.hasFoundMode) return
    this.hasFoundMode = false
    const { chosenMode: mode } = this
    if (mode && !isWithin(this.host, mode, this.modeNow?.value)) this.wantedSettings = { mode, ...this.wantedSettings }
  }

  /** Why what was written under the promised permission waits: the agent is not in it. */
  get brokenPromise(): string | undefined {
    const promised = this.promisedMode
    if (!promised || this.changingMode || this.modeUnconfirmed) return undefined
    const { modeNow } = this
    const { since } = promised
    if (since && modeNow && !isWithin(this.host, since.value, modeNow.value)) return heldForPermission(agentText(since.name), agentText(modeNow.name), true)
    // Empty: the chat showed that the permission is not known.
    return (modeNow?.value ?? '') === promised.value ? undefined
      : heldForPermission(promised.value && agentText(promised.name), modeNow && agentText(modeNow.name))
  }

  /** For a message that is kept outside of this chat: says why it waits, once, before it is tied to this one. */
  holdKept(): string | undefined {
    const reason = this.holdOnce()
    if (!reason) return undefined
    this.sayHeld(reason)
    this.changed()
    return reason
  }

  /** `holdKept` for the screen of a copy: what was said inside this chat was not seen there. */
  holdCopy(): string | undefined {
    const said = this.saidHere
    const isSame = said?.mode === this.modeNow?.value && said?.modeSelection === this.modeSelection
    const reason = this.holdKept() ?? (isSame ? said?.reason : undefined)
    this.saidHere = undefined
    return reason
  }

  /** `heldReason` for whoever says it itself: the person who then sends it goes on in the permission the agent is in. */
  holdOnce(): string | undefined {
    const { heldReason } = this
    if (heldReason) {
      this.tookMode()
      this.promisedMode = undefined
      this.unseenRefusal = undefined
    }
    return heldReason
  }

  /** `holdOnce` for a message that may have been written in another pane, under another name than the promised one. */
  private holdWritten(draft: ChatDraft): string | undefined {
    const now = this.modeNow
    const { promisedMode } = this
    const isOther = this.isOtherName(draft)
    const under = this.nameOf(draft)
    const reason = !isOther ? this.holdOnce()
      : under && under.value !== now?.value ? heldForPermission(agentText(under.name), now && agentText(now.name)) : undefined
    // Each name is told of once, and one that was kept is not looked at again.
    const done = !reason ? now?.value : isOther ? under?.value : promisedMode?.value
    for (const [message, { value }] of this.writtenUnder) if (value === done) this.writtenUnder.delete(message)
    return reason
  }

  private nameOf(draft: Tracked): NextMode | undefined {
    const { [messageKey]: message } = draft
    return message && this.writtenUnder.get(message)
  }

  private isOtherName(draft: ChatDraft): boolean {
    const under = this.nameOf(draft)
    return !!under && under.value !== this.promisedMode?.value
  }

  /** Only a screen that is open right now may say it was seen. Without one, the next message waits. */
  private tellRefusal(): void {
    this.changingMode = undefined
    this.tellsRefusal = this.unseenRefusal !== undefined
    this.changed()
    this.tellsRefusal = false
  }

  /** A change has just been refused. */
  get isTellingRefusal(): boolean {
    return this.tellsRefusal
  }

  /** It is on screen, with the permission the agent is in: what is sent now is meant for that one. */
  sawRefusal(): void {
    if (!this.tellsRefusal) return
    this.saidInChat(this.heldReason)
    this.unseenRefusal = undefined
  }

  private saidInChat(reason: string | undefined): void {
    this.saidHere = reason === undefined ? undefined : { reason, mode: this.modeNow?.value, modeSelection: this.modeSelection }
  }

  private sayHeld(reason: string): void {
    this.saidInChat(reason)
    this.transcript.remove(this.heldNotice)
    this.heldNotice = this.transcript.add({ kind: 'notice', tone: 'info', text: reason })
  }

  private get isIdle(): boolean {
    return this.phase_.kind === 'idle'
  }

  /** Why nothing is handed over now. The one place that decides it, for whatever is sent in whatever way. */
  get heldReason(): string | undefined {
    const { chosenMode: chosen, modeNow, unseenRefusal: refused } = this
    if (refused && modeNow && !this.changingMode && !this.modeUnconfirmed && !isWithin(this.host, refused.value, modeNow.value)) {
      return heldForPermission(refused.name, agentText(modeNow.name), true)
    }
    // What was on screen as it was written is what the person agreed to, and takes no other, not even a narrower one.
    if (this.promisedMode) return this.brokenPromise
    if (this.modeChecked || chosen === undefined || this.changingMode || this.modeUnconfirmed) return undefined
    return isWithin(this.host, chosen, modeNow?.value) ? undefined
      : heldForPermission(chosen && this.modeName(chosen), modeNow && agentText(modeNow.name))
  }

  private modeName(value: string | undefined): string {
    const mode = this.options_.find(({ category }) => category === 'mode')
    const listed = mode && choicesOf(mode).find((choice) => choice.value === value)
    return listed ? agentText(listed.name) : unlistedModeName(this.host, value)
  }

  /** What was told or is on screen is what the person goes on with. */
  private tookMode(): void {
    if (this.chosenMode !== undefined) this.chosenMode = actualMode(this.host, this.modeNow?.value)
  }

  /**
   * What is known of the permission now: what the person chose, also while the AI is not in it yet, or else what an AI
   * that is there says. An AI that starts, ends or is gone says nothing: what it said before may not be what was chosen.
   */
  get knownMode(): { by: 'person' | 'agent' | 'nobody'; value?: string } | undefined {
    if (this.ended) return undefined
    const { kind } = this.phase
    const isThere = kind === 'idle' || kind === 'working'
    const chosen = this.changingMode?.value ?? (this.openingMode?.explicit ? this.openingMode.value
      : !isThere && this.promisedMode?.isPicked ? this.promisedMode.value : undefined)
    if (chosen !== undefined) return { by: 'person', value: chosen }
    if (this.modeUnconfirmed) return { by: 'nobody' }
    return isThere ? { by: 'agent', value: this.modeNow?.value } : undefined
  }

  get allowsEverything(): boolean {
    return !this.deps.isReplyOnly && this.deps.allowsEverything === true
  }

  get permissionChange() {
    if (this.deps.isReplyOnly) return { kind: 'hidden' } as const
    const opening = this.phase_.kind === 'opening' || (this.phase_.kind === 'signIn' && this.phase_.state === 'checking')
    const restoring = this.openingMode?.explicit || (opening && this.client?.currentSessionId)
    const value = this.changingMode?.value ?? (restoring ? this.openingSettings.mode : undefined)
    if (value) return { kind: 'pending', value } as const
    if (this.modeUnconfirmed || this.unapprovedCoordinatorAccess) return { kind: 'unconfirmed' } as const
  }

  /** How many times a person picked a permission in it. One that is taken over from elsewhere does not count. */
  modePicks = 0

  async whenOpened(): Promise<void> {
    if (this.phase.kind !== 'opening') return
    await new Promise<void>(resolve => {
      const off = this.onChange(() => {
        if (this.phase.kind === 'opening') return
        off()
        resolve()
      })
    })
  }

  private finishSettingsCheck?: (ok: boolean) => void

  private get applyingSettings(): boolean {
    return !!(this.changingMode || this.changingModel || this.modelPending || this.settingReports.size)
  }

  get settled(): boolean {
    return this.phase.kind === 'idle' && !!this.client?.isRunning && !this.modeUnconfirmed &&
      !this.applyingSettings && this.recoveryModel === undefined && !this.deps.allowsEverything
  }

  waitForSettings(signal: AbortSignal): Promise<boolean> {
    if (!this.applyingSettings || this.finishSettingsCheck) return Promise.resolve(this.settled)
    return new Promise(resolve => {
      const cancel = () => finish(false)
      const finish = (ok: boolean) => {
        this.finishSettingsCheck = undefined
        signal.removeEventListener('abort', cancel)
        off()
        resolve(ok)
      }
      const off = this.onChange(() => {
        if (this.phase.kind !== 'idle' || !this.applyingSettings) finish(this.settled)
      })
      this.finishSettingsCheck = finish
      signal.addEventListener('abort', cancel)
      this.changingMode?.recheck?.()
    })
  }

  cancelTaskMode(): void {
    const fullMode = getAcpAgent(this.host).modes?.['skip-permissions']
    if (!fullMode || (this.modeForTask !== fullMode && this.changingMode?.value !== fullMode)) return
    this.modeForTask = undefined
    if (this.changingMode?.value === fullMode) this.changingMode = undefined
    this.requireModeSelection()
  }

  /** The timer belongs to a fresh run. Confirm its settings before handing over the first message. */
  async matchCheckedSettings(checked: ChatConversation): Promise<'matched' | 'mode' | 'settings'> {
    if (checked.host !== this.host || checked.deps.cwd !== this.deps.cwd || !checked.sessionId) return 'settings'
    const { modeForTask, modeSelection, generation } = checked
    const full = modeForTask !== undefined && modeForTask === getAcpAgent(this.host).modes?.['skip-permissions']
    if (full) checked.modeForTask = undefined
    const fail = (reason: 'mode' | 'settings') => {
      if ((full || reason === 'mode') && checked.modeSelection === modeSelection && checked.generation === generation) {
        checked.requireModeSelection()
      }
      return reason
    }
    await this.whenOpened()
    if (!this.settled || !checked.settled || this.sessionId !== checked.sessionId) return fail('settings')
    const valueOf = (chat: ChatConversation, category: ChatSettingCategory) =>
      chat.options_.find(option => option.category === category && option.type === 'select')
    const categories = ['model', 'thought_level', 'mode'] as const
    const wanted = categories.map(category => ({ category, value: valueOf(checked, category)?.currentValue }))
    for (const { category, value } of wanted) {
      const option = valueOf(this, category)
      if (value === option?.currentValue) continue
      const failure = category === 'mode' ? 'mode' : 'settings'
      if (!option || typeof value !== 'string' || !choicesOf(option).some(choice => choice.value === value)) return fail(failure)
      if (category === 'mode' && !this.canRetryMode(value) &&
          (modeForTask !== value || checked.modeSelection !== modeSelection || checked.generation !== generation ||
           valueOf(checked, category)?.currentValue !== value)) return fail('mode')
      await this.setOption(option.id, value, 'handoff')
      if (!this.settled || !checked.settled || valueOf(this, category)?.currentValue !== value) return fail(failure)
    }
    const mismatch = wanted.find(({ category, value }) =>
      valueOf(this, category)?.currentValue !== value || valueOf(checked, category)?.currentValue !== value)
    return mismatch ? fail(mismatch.category === 'mode' ? 'mode' : 'settings') : 'matched'
  }

  /** What the user can choose: not the mode, where it may only answer. */
  get options(): readonly SessionConfigOption[] {
    if (this.deps.isReplyOnly || this.phase.kind === 'ended') return this.options_.filter(({ category }) => category !== 'mode')
    // Show the latest choice while the requested mode is being applied.
    const restoring = this.phase_.kind === 'opening' || this.phase_.kind === 'interrupted' ||
      this.phase_.kind === 'setup' || this.phase_.kind === 'signIn'
    const mode = this.changingMode?.value ?? (restoring ? this.openingSettings.mode : undefined)
    if (!mode && !this.modeUnconfirmed) return this.options_
    return this.options_.map((option) => {
      if (option.category !== 'mode' || option.type !== 'select' || option === MANUAL_MODE_OPTION) return option
      if (this.modeUnconfirmed) return { ...option, currentValue: this.unconfirmedModeLabel }
      return mode && choicesOf(option).some(({ value }) => value === mode) ? { ...option, currentValue: mode } : option
    })
  }

  /** The composer can still show the previous value until its next draw. */
  checkModeSelection(drawn: SessionConfigOption): (value: string) => boolean {
    const { generation, modeSelection } = this
    const menu = ++this.modeMenu
    const notified = this.notifiedPlan()
    return (value) => {
      if (this.ended || this.modeSelection !== modeSelection) return false
      const mode = this.options.find((entry) => entry.category === 'mode' && entry.id === drawn.id)
      if (mode?.type !== 'select' || mode === MANUAL_MODE_OPTION || !choicesOf(mode).some((choice) => choice.value === value)) return false
      const sameSnapshot = this.generation === generation && mode.currentValue === drawn.currentValue
      const offline = !this.client?.currentSessionId && this.phase_.kind !== 'idle' && this.phase_.kind !== 'working'
      const signIn = this.phase_.kind === 'signIn' && this.phase_.state !== 'checking' && value === getAcpAgent(this.host).modes?.['skip-permissions']
      if (sameSnapshot && (offline || signIn) && !this.openingMode?.explicit) return true
      const choice = this.coordinatorChoices?.get('mode')
      if (sameSnapshot && !this.changingMode && !offline && mode.currentValue === value &&
          (this.unapprovedCoordinatorAccess || (choice && (choice.refused || choice.value !== value)))) return true
      if (value === 'plan' && drawn.currentValue === value) {
        return menu === this.modeMenu && mode.currentValue === value && notified !== undefined && notified === this.notifiedPlan()
      }
      if (mode.currentValue === value) return false
      if (sameSnapshot) return true
      // A reconnect or refusal changes the snapshot, not the user's last choice.
      return this.canRetryMode(value)
    }
  }

  private notifiedPlan(): SessionConfigOption | undefined {
    if (this.changingMode || this.changingModel || this.settingReports.size || this.modeUnconfirmed ||
        (this.phase_.kind !== 'idle' && this.phase_.kind !== 'working')) return
    const plan = this.manualRefusal
    return typeof plan === 'object' && this.options_.includes(plan) ? plan : undefined
  }

  /** Whether it waits for the user: a question, a sign-in, or something to install. */
  get needsUser(): boolean {
    return this.questions.size > 0 || this.phase_.kind === 'signIn' || this.phase_.kind === 'setup' || this.phase_.kind === 'interrupted'
  }

  /** Whether it answers something the user sent, or starts to. */
  get canStop(): boolean {
    if (this.phase_.kind === 'opening') {
      // Continue starts a new connection even when every message still needs an individual choice.
      return !!this.deps.coordinatorCurrent || this.reopeningGeneration === this.generation || this.unsent !== null || this.queue_.some(({ isHeld }) => !isHeld)
    }
    return this.phase_.kind === 'working'
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Shows what a run whose process is gone left behind. */
  showEvents(events: readonly AiStreamEvent[], left?: ChatDraft, holdsRequest = false, waiting: readonly Waiting[] = []): void {
    this.left = left
    // What the AI did not get comes last, one event for each message of `left`.
    const said = events.filter(({ kind }) => kind !== 'init')
    let waits = left?.text ?? ''
    let sent = said.length
    for (let last = said[sent - 1]; waits && last?.kind === 'user-text' && waits.endsWith(last.text); last = said[--sent - 1]) waits = waits.slice(0, -last.text.length).trimEnd()
    // What its AI answered it got. Of a message with nothing behind it that is not known.
    let answered = sent
    while (answered > 0 && (said[answered - 1].kind === 'user-text' || said[answered - 1].kind === 'stderr')) answered -= 1
    addEvents(this.transcript, said.slice(0, answered))
    const uncertain = this.items.length
    addEvents(this.transcript, said.slice(answered, sent))
    const request = holdsRequest ? said.find((event) => event.kind === 'user-text' && event.request) : undefined
    if (holdsRequest) {
      // Taken away, it has no line, and is still not asked by itself.
      const draft = this.accept({ text: request?.kind === 'user-text' ? request.text : '', attachments: [] })
      this.taskPrompt = draft[messageKey]
      this.record(draft, { evidence: 'notDelivered', intent: 'stopped' })
      if (request) this.queue_ = [{ ...draft, id: this.nextDraftId++, isHeld: true, stopped: true, shown: true }]
    }
    // A turn that ended left a result behind its message.
    const last = said[sent - 1]
    if (last?.kind === 'user-text' && last !== request && !waiting.some(({ shown, text }) => shown && text === last.text)) this.transcript.add({ kind: 'notice', tone: 'error', text: deliveryWarning() })
    const unsent = this.items.length
    addEvents(this.transcript, said.slice(sent))
    if (sent < said.length) this.transcript.add({ kind: 'notice', tone: 'info', text: t('aiChat.held', 'Not sent') })
    for (const { id, attempt, text, notes = [], evidence, shown, hasImage } of waiting) {
      const draft = this.accept({ text, attachments: notes })
      this.record(draft, { id, attempt, evidence, handed: evidence === 'unknown', intent: 'stopped' })
      this.queue_ = [...this.queue_, { ...draft, id: this.nextDraftId++, isHeld: true, stopped: true, shown, isLeft: true, ...(hasImage ? { hadImages: true } : {}), ...(evidence === 'unknown' ? { deliveryWarning: deliveryWarning() } : {}) }]
    }
    this.kept = { items: this.items, uncertain, unsent, shown: this.items }
    this.phase_ = { kind: 'ended' }
    this.changed()
  }

  /**
   * What waits in it on this device and is on its way nowhere. Without an agent that is all of its queue: another chat may
   * have taken one of them meanwhile. With one, what it does not know of yet is added, and what it holds may be gone.
   */
  showWaiting(waiting: readonly WaitingWord[]): void {
    const isLive = this.generation > 0 && !this.ended
    const entries = new Map(Array.from(this.messages.values(), (entry) => [entry.view.id, entry]))
    const rows = waiting.filter(({ id }) => !isLive || !this.hasWord(id)).map(({ id, attempt, isUnknown, isTask, draft: words }): PendingDraft & Tracked => {
      const there = this.queue_.find((queued) => this.wordOf(queued) === id)
      const warning = isUnknown ? { deliveryWarning: deliveryWarning() } : {}
      if (there && !there.deliveryWarning === !isUnknown) {
        if (isUnknown) this.findLine(there)
        return there
      }
      const draft = entries.get(id)?.draft ?? this.accept({ ...words, word: id })
      if (!entries.has(id)) this.record(draft, { attempt, evidence: isUnknown ? 'unknown' : 'notDelivered', handed: isUnknown, intent: 'stopped' })
      const entry = this.entry(draft)
      if (entry) entry.isTask = isTask
      if (isUnknown) this.findLine(draft)
      const { [messageKey]: message } = draft
      if (this.unsent && this.wordOf(this.unsent) === id) this.unsent = null
      return { ...draft, hadImages: words.hadImages, id: this.nextDraftId++, isHeld: true, stopped: true, isLeft: true, ...warning, ...(message && this.lines.has(message) ? { shown: true as const } : {}) }
    })
    const isGone = (draft: PendingDraft): boolean => {
      const word = this.wordOf(draft)
      if (word === undefined) return !isLive
      return isLive ? !this.handing.has(draft.id) && this.deps.words?.waits(word) === false : !waiting.some(({ id }) => id === word)
    }
    const gone = this.queue_.filter(isGone)
    const all = isLive ? [...rows, ...this.queue_.filter((draft) => !gone.includes(draft))] : rows
    // In the order they were written. Those that go out by themselves keep their places.
    const placeOf = (draft: PendingDraft): number => waiting.findIndex(({ id }) => id === this.wordOf(draft))
    const inOrder = all.filter((draft) => placeOf(draft) >= 0).sort((a, b) => placeOf(a) - placeOf(b))
    const queue = all.map((draft) => (placeOf(draft) >= 0 ? inOrder.shift() ?? draft : draft))
    if (queue.length === this.queue_.length && queue.every((draft, at) => draft === this.queue_[at])) return
    for (const draft of gone) if (this.wordOf(draft) !== undefined) this.letGo(draft)
    this.queue_ = queue
    this.changed()
  }

  /** What its AI kept of it, around what only is known here. Too late once it went on, or says something else. */
  showRecord(items: readonly ChatItem[]): void {
    const { kept } = this
    if (!kept || !this.isUntouched || this.phase_.kind !== 'ended' || kept.shown !== this.items) return
    const unconfirmed = this.queue_.flatMap(({ deliveryWarning, text }) => (deliveryWarning ? [text] : []))
    this.transcript.replace(reopenedItems(kept, items, unconfirmed))
    kept.shown = this.items
    this.changed()
  }

  /** All of it, once its AI's own record is on screen. */
  get recordShown(): readonly ChatItem[] | undefined {
    return this.kept && this.kept.shown !== this.kept.items && this.kept.shown === this.items ? this.items : undefined
  }

  /** Shows a past conversation without its agent. */
  showItems(items: readonly ChatItem[]): void {
    this.transcript.replace(items)
    this.setPhase({ kind: 'ended' })
  }

  /** Starts the agent and opens the conversation; `draft` is its first message, which the user did not write. */
  start(draft?: ChatDraft, queueFirst = false, previous?: readonly AiStreamEvent[]): void {
    if (previous?.length) {
      if (!this.items.length) addEvents(this.transcript, previous)
      this.isOutdated = true
    }
    this.queueFirst = queueFirst
    if (draft) {
      const accepted = this.accept(draft)
      if (queueFirst && this.deps.sessionId === undefined && this.deps.env?.[RUN_ID_ENV]) this.taskPrompt = accepted[messageKey]
      draft = accepted
    }
    if (draft) this.show(draft)
    this.unsent = this.automatic = draft ?? null
    void this.open()
  }

  /** Sends a message, or keeps it until the agent is free. */
  send(draft: ChatDraft, source?: 'user', under?: NextMode): void {
    if (this.deps.coordinatorCurrent) return
    if (this.ended || (draft.text.trim().length === 0 && draft.attachments.length === 0)) return
    const message = Symbol()
    const word = this.deps.words?.take(draft, source !== 'user')
    const row = word === undefined ? undefined : this.queue_.find((queued) => this.wordOf(queued) === word)
    if (row) this.letGo(row)
    draft = this.accept(word === undefined ? draft : { ...draft, word }, message, source)
    if (under && getAcpAgent(this.host).modes && !this.deps.isReplyOnly) this.writtenUnder.set(message, under)
    this.deps.onUsed?.()
    if (this.recoveryModel === null || (this.modeUnconfirmed && !this.awaitingRestriction())) {
      this.queue_ = [...this.queue_, { ...draft, id: this.nextDraftId++, isHeld: true }]
      this.changed()
      return
    }
    if (this.phase_.kind === 'idle' && this.client && !this.changingModel && !this.changingMode) {
      void this.run(draft, () => this.show(draft))
      return
    }
    // The first one goes out as soon as the agent is there: it is part of the chat already.
    if (this.phase_.kind === 'opening' && !this.openingMode && this.deps.sessionId !== undefined && !this.queueFirst && !this.unsent && this.queue_.length === 0) {
      this.unsent = draft
      this.show(draft)
      return
    }
    if (this.phase_.kind === 'idle' && this.changingMode) this.changingMode.sendFrom ??= this.nextDraftId
    if (this.phase_.kind === 'idle' && this.changingModel) this.changingModel.sendFrom ??= this.nextDraftId
    this.queue_ = [...this.queue_, { ...draft, id: this.nextDraftId++, isHeld: false }]
    this.changingMode?.recheck?.()
    this.changed()
  }

  isUserDraft(draft: ChatDraft): boolean {
    return this.entry(draft)?.source === 'user'
  }

  // Project sends live outside this conversation's queue. Keep the last explicit
  // choices separate from wantedSettings, which also follows agent notifications.
  private coordinatorChoices?: Map<ChatSettingCategory, { value: string; refused?: boolean; used?: boolean }>

  private get unapprovedCoordinatorAccess(): boolean {
    if (!this.deps.coordinatorCurrent) return false
    const full = getAcpAgent(this.host).modes?.['skip-permissions']
    const choice = this.coordinatorChoices?.get('mode')
    return !!full && (choice?.value !== full || !!choice.refused) &&
      this.options_.some(option => option.category === 'mode' && option.currentValue === full)
  }

  /** Called only for a replacement of the same project run, before its session opens. */
  resumeCoordinatorSettings(previous: ChatConversation): void {
    if (!this.deps.coordinatorCurrent || !previous.deps.coordinatorCurrent || this.host !== previous.host ||
        this.deps.cwd !== previous.deps.cwd || this.sessionId !== previous.sessionId) return
    if (previous.coordinatorChoices) this.takeCoordinatorChoices(previous, previous.coordinatorChoices)
    this.keepMode(previous)
  }

  private takeCoordinatorChoices(previous: ChatConversation, choices: NonNullable<ChatConversation['coordinatorChoices']>): void {
    this.coordinatorChoices = new Map()
    const pending = previous.permissionChange
    const mismatch = pending?.kind === 'pending' && pending.value !== choices.get('mode')?.value
    if (previous.modeUnconfirmed || mismatch) this.requireModeSelection()
    const pick = previous.modelPending?.modelSource === 'explicit'
      ? previous.recoverySelection(previous.modelPending.model ?? '') : undefined
    for (const [category, choice] of choices) {
      if (category === 'mode' && (mismatch || (previous.modeUnconfirmed && pending?.kind !== 'pending'))) continue
      if (category === 'thought_level' && pick) continue
      const { value } = choice
      const full = category === 'mode' && value === getAcpAgent(this.host).modes?.['skip-permissions']
      // A full-access pick passed the picker confirmation. It belongs to this session alone.
      if (full && !this.sessionId) continue
      this.coordinatorChoices.set(category, { ...choice })
      if (choice.refused) continue
      if (category === 'mode') this.openingMode = { value, explicit: true }
      else this.wantedSettings[category] = value
    }
    if (pick?.thought_level) {
      this.chooseForCoordinator('thought_level', pick.thought_level)
      this.wantedSettings.thought_level = pick.thought_level
    }
  }

  private followCoordinatorRestriction(value: string): void {
    const approved = this.turn.approvedMode
    delete this.turn.approvedMode
    const choice = this.coordinatorChoices?.get('mode')
    if (!choice || choice.refused || this.changingMode || this.modeUnconfirmed) return
    if (approved === value && this.phase_.kind === 'working' && !this.turn.stopped) {
      this.chooseForCoordinator('mode', value)
      return
    }
    const { modes, replyOnly } = getAcpAgent(this.host)
    const previous = choice.value
    const automatic = (mode: string) => mode === modes?.auto || (this.host === 'claude' && mode === 'acceptEdits')
    const full = previous === modes?.['skip-permissions']
    const broader = full || automatic(previous)
    const narrowest = this.host === 'claude' ? 'plan' : replyOnly?.mode
    if ((full && automatic(value)) || (broader && value === modes?.manual) ||
        ((broader || previous === modes?.manual) && value === narrowest)) {
      this.chooseForCoordinator('mode', value)
    }
  }

  private chooseForCoordinator(category: ChatSettingCategory, value: string): void {
    if (!this.deps.coordinatorCurrent) return
    if (!value) this.coordinatorChoices?.delete(category)
    else (this.coordinatorChoices ??= new Map()).set(category, { value })
  }

  private rememberCoordinatorModel(pick: ChatModelSelection): void {
    if (!this.deps.coordinatorCurrent || pick.fromDefaults) return
    if (pick.model !== undefined && (!pick.modelSource || pick.modelSource === 'explicit')) {
      this.chooseForCoordinator('model', pick.model)
    }
    if (pick.thought_level !== undefined && (!pick.effortSource || pick.effortSource === 'explicit')) {
      this.chooseForCoordinator('thought_level', pick.thought_level)
    }
  }

  private coordinatorWrite(client: AcpClient, id: string) {
    const category = this.coordinatorChoices && client.configOptions.find(option => option.id === id)?.category
    return category === 'model' || category === 'thought_level' ? this.coordinatorChoices?.get(category) : undefined
  }

  /** Check synchronously before ConversationStore marks a row unconfirmed. */
  coordinatorSettings(): 'ready' | 'pending' | 'disconnected' | ChatSettingCategory {
    const { client } = this
    if (!this.deps.coordinatorCurrent || !client?.isRunning || !this.sessionId ||
        client.currentSessionId !== this.sessionId || this.ended) return 'disconnected'
    if (this.changingMode) {
      this.changingMode.recheck?.()
      return 'pending'
    }
    if (this.modeUnconfirmed || this.unapprovedCoordinatorAccess || this.coordinatorChoices?.get('mode')?.refused) return 'mode'
    if (this.recoveryModel === null) return 'model'
    if (this.changingModel || this.modelPending || this.settingReports.size || this.permissionChange?.kind === 'pending') return 'pending'
    if (!this.coordinatorChoices) return 'ready'
    for (const [category, choice] of this.coordinatorChoices) {
      const option = client.configOptions.find(item => item.category === category)
      if (choice.refused || option?.type !== 'select') return category
      if (category === 'mode' && this.options_.find(o => o.category === 'mode')?.currentValue !== choice.value) return category
      if (option.currentValue === choice.value) continue
      const wanted = { [category]: choice.value }
      if (category !== 'model' || missingSettings([option], wanted).length || nextSetting([option], wanted, new Set())) return category
    }
    return 'ready'
  }

  /** ConversationStore owns waiting lines. Only a receipt puts one in the run history. */
  sendCoordinator(draft: ChatDraft, received: () => void): boolean {
    if (this.ended || this.phase_.kind !== 'idle' || !this.client?.isRunning || !this.sessionId ||
        this.client.currentSessionId !== this.sessionId || this.changingMode || this.changingModel ||
        this.modeUnconfirmed || this.recoveryModel === null || !this.deps.coordinatorCurrent?.() ||
        (!draft.text.trim() && !draft.attachments.length) ||
        (!this.client.promptCapabilities.image && draft.attachments.some(a => a.kind === 'image'))) return false
    const message = this.accept(draft)
    this.deps.onUsed?.()
    void this.run(message, () => {
      this.turn.received = received
      this.place(message)
    })
    return true
  }

  /** Tells the agent, with the next message, what the user does not see in it. */
  mention(text: string): void {
    this.mentions.push(text)
  }

  /** Takes a message back that has not been sent, and is not being handed over. */
  unqueue(id: number): QueuedDraft | undefined {
    const draft = this.queue.find((queued) => queued.id === id)
    const word = draft && this.wordOf(draft)
    if (draft) this.letGo(draft)
    if (word !== undefined) this.deps.words?.settle(word, 'removed')
    this.changed()
    return draft
  }

  /** Its number on this device. */
  wordOf(draft: ChatDraft): string | undefined {
    const entry = this.entry(draft)
    if (!entry) return draft.word
    return entry.isWord ? entry.view.id : undefined
  }

  private hasWord(id: string): boolean {
    return this.queue_.some((draft) => this.wordOf(draft) === id) || [...this.messages.values()].some(({ view }) => view.id === id)
  }

  /** It is not in this chat any more. */
  private letGo(draft: PendingDraft): void {
    const entry = this.entry(draft)
    this.queue_ = this.queue_.filter((queued) => queued !== draft)
    if (!entry) return
    const { message, evidence } = entry.view
    // Nobody was told it. Of another chat its line says that it is not sent.
    if (entry.isWord && evidence !== 'unknown') this.transcript.remove(this.lines.get(message))
    // Taken away, the task's own request is still not asked by itself.
    if (!this.isTaskPrompt(message)) this.messages.delete(message)
    this.release(message)
  }

  /** Takes a message back wherever it waits, also while it is prepared; no longer once the agent may have it. Its line stays. */
  withdraw(message: symbol): void {
    const view = this.messages.get(message)?.view
    if (!view || (view.handed && view.evidence !== 'authRefused')) return
    const isIt = (draft: Tracked | null | undefined): boolean => draft?.[messageKey] === message
    if (this.messages.get(message)?.isWord) this.deps.words?.settle(view.id, 'removed')
    this.messages.delete(message)
    this.queue_ = this.queue_.filter((queued) => !isIt(queued))
    this.release(message)
    if (isIt(this.signInHold?.draft)) this.signInHold = undefined
    if (isIt(this.unsent)) {
      this.unsent = null
      if (this.phase_.kind === 'working') this.turn.withdrawn = true
    }
    this.changed()
  }

  /** An untargeted action cannot release individual holds. */
  sendQueued(): void {
    this.deps.onUsed?.()
    if (this.phase_.kind !== 'idle' || !this.client || this.modeUnconfirmed || this.recoveryModel !== undefined) return
    if (this.changingMode) {
      this.changingMode.recheck?.()
      return
    }
    this.queue_ = this.queue_.map(draft => draft.stopped || draft.deliveryWarning ? draft : { ...draft, isHeld: false })
    this.sendNext()
  }

  private sendNext(fromId = 0): void {
    if (this.phase_.kind !== 'idle' || !this.client || this.modeUnconfirmed || this.recoveryModel === null) return
    const next = this.queue.find(({ id, isHeld }) => id >= fromId && !isHeld)
    if (!next) return
    const pending = this.changingMode ?? this.changingModel
    if (pending) {
      // A message may already be waiting for the other setting.
      pending.sendFrom = Math.min(pending.sendFrom ?? next.id, next.id)
      return
    }
    this.queue_ = this.queue_.filter((queued) => queued !== next)
    void this.run(next, () => this.showQueued(next))
  }

  private deferShown(draft: ChatDraft, isHeld: boolean): void {
    this.unsent = null
    const hold = this.signInHold
    this.signInHold = undefined
    if (this.deps.coordinatorCurrent) return
    if (isHeld && draft === this.continuation) return
    const entry = this.entry(draft)
    if (hold?.draft === draft && hold.delivery) this.release(entry?.view.message)
    // What may have reached the AI of the task's own request is told in the chat, outside the user's waiting messages.
    if (this.turn.stopped && entry && this.isTaskPrompt(entry.view.message) && hold?.draft === draft && hold.delivery) {
      this.addError(deliveryWarning())
      return
    }
    const id = this.nextDraftId++
    const queued: PendingDraft & Tracked = { text: draft.text, attachments: draft.attachments, id, isHeld, shown: true }
    if (entry) queued[messageKey] = entry.view.message
    if (this.turn.stopped) queued.stopped = true
    this.queue_ = [queued, ...this.queue_]
    if (hold?.draft === draft && hold.delivery) {
      queued.deliveryWarning = deliveryWarning()
      this.addError(queued.deliveryWarning)
    }
    if (!isHeld && this.changingMode) this.changingMode.sendFrom = id
  }

  /** AI goes away: what still waits is said in the chat, which is what is kept of it. Returns what the agent never got. */
  keepQueued(): ChatDraft | undefined {
    // What the AI has said so far comes before what waits.
    this.finishReply()
    const waiting = this.queue_.map(draft => this.handing.get(draft.id) === 'pending' ? { ...draft, deliveryWarning: deliveryWarning() } : draft)
    // What may have arrived is not put in the box to be sent again.
    this.queue_ = waiting.filter(draft => !draft.deliveryWarning)
    this.left = this.takeUndelivered()
    for (const draft of waiting) if (!draft.shown) this.show(draft)
    return this.left
  }

  /** What the user wrote and the agent never got, and so does not know of when the chat is gone on with. */
  get undelivered(): ChatDraft | undefined {
    return joinDrafts(this.undeliveredEach)
  }

  get undeliveredEach(): (ChatDraft | undefined)[] {
    return [this.unreceived, ...this.queue_.filter(draft => !draft.deliveryWarning && !this.isOwnRequest(draft))]
  }

  /** What a reader of the chat's lines would not know of: what its AI did not get, and what it may not have. */
  get waiting(): readonly (ChatDraft & { id: string; attempt: number; isUnknown: boolean; shown?: true })[] {
    return this.waitingForSave(false)
  }

  waitingForSave(keepPictures: boolean) {
    const isSaid = (draft: ChatDraft) => this.said.has(this.entry(draft)?.view.message ?? Symbol())
    // A transcript alone cannot preserve the warning or the fact that an image was attached.
    const covered = (draft: ChatDraft) => isSaid(draft) && !(keepPictures &&
      this.entry(draft)?.view.evidence === 'unknown' && draft.attachments.some(a => a.kind === 'image'))
    const { unsent } = this
    // Handed over, its line says that it may have arrived.
    const first = !unsent || unsent === this.automatic || (unsent === this.given && covered(unsent)) ? [] : [{ draft: unsent, isUnknown: unsent === this.given }]
    const queued = this.queue_.map(draft => ({ draft, isUnknown: !!draft.deliveryWarning || this.handing.get(draft.id) === 'pending' }))
      .filter(({ draft, isUnknown }) => draft.deliveryWarning || !isUnknown || !covered(draft))
    return [...first, ...queued].flatMap(({ draft, isUnknown }) => {
      const view = this.entry(draft)?.view
      const { copyId, shown }: Partial<QueuedDraft> = draft
      if (this.isOwnRequest(draft)) return []
      return [{ text: draft.text, attachments: draft.attachments, hadImages: draft.hadImages, isUnknown, id: view?.id ?? copyId ?? window.crypto.randomUUID(), attempt: view?.attempt ?? 1,
        ...(shown || isSaid(draft) ? { shown: true as const } : {}) }]
    })
  }

  /** The task's own request waits only to be chosen here: a task that starts again asks it by itself. */
  isOwnRequest(draft: ChatDraft): boolean {
    const entry = this.entry(draft)
    return !!entry && this.isTaskPrompt(entry.view.message)
  }

  private get unreceived(): ChatDraft | undefined {
    const isDone = this.unsent === this.given || this.unsent === this.automatic
    return joinDrafts([this.left, isDone ? null : this.unsent])
  }

  /** The message on screen that its AI never took. */
  get unsentId(): string | undefined {
    return this.unsent && this.unreceived ? this.entry(this.unsent)?.view.id : undefined
  }

  /** It is given once. */
  takeUndelivered(keepQueue = false): ChatDraft | undefined {
    // They wait on this device. In a box as well they would be there twice.
    if (this.deps.words) return undefined
    const undelivered = keepQueue ? this.unreceived : joinDrafts([this.unreceived, ...this.queue_.filter(draft => !draft.deliveryWarning && !this.isOwnRequest(draft))])
    const entry = keepQueue && this.unsent && this.unreceived ? this.entry(this.unsent) : undefined
    // It is in the box from now on. The copy of the chat has only what is still here.
    if (entry && !this.isTaskPrompt(entry.view.message)) this.messages.delete(entry.view.message)
    this.left = undefined
    this.unsent = null
    if (!keepQueue) {
      this.queue_ = []
      this.heldBack.clear()
    }
    this.release(entry?.view.message)
    this.deps.onWaiting?.()
    return undelivered
  }

  /** What waits now was written for the reply that is stopped. */
  private holdQueue(stopped = false): void {
    this.finishSettingsCheck?.(false)
    if (this.phase_.kind === 'signIn' && this.modeUnconfirmed && this.unsent) this.signInHold ??= { draft: this.unsent }
    this.turn.isHeld = true
    this.queue_ = this.queue_.map(draft => ({ ...draft, isHeld: true, stopped: stopped || draft.stopped }))
    this.changed()
  }

  takeResumePick(from: ChatConversation): void {
    if (from === this || from.phase.kind !== 'ended' || !from.modelPending || from.host !== this.host) return
    if (from.sessionId !== undefined && from.sessionId !== this.sessionId_) return
    const pick = from.modelPending
    from.modelPending = undefined
    this.setWantedSettings(pick, from.hasPickedSettings)
    from.changed()
  }

  /** A replay can show the picker while the stopped run still owns the queue. */
  takeQueue(from: ChatConversation, selectionFrom: ChatConversation | null = from): void {
    if (selectionFrom) this.takeResumePick(selectionFrom)
    if (from === this) return
    const sameSession = this.sessionId_ !== undefined && from.sessionId === this.sessionId_ && from.host === this.host
    // A task that was started anew asks its request by itself.
    if (this.taskPrompt) from.queue_ = from.queue_.filter(draft => !from.isOwnRequest(draft))
    else if (from.holdsRequest && from.taskPrompt) {
      this.taskPrompt = from.taskPrompt
      this.messages.set(from.taskPrompt, from.messages.get(from.taskPrompt)!)
    }
    // Here already, or dealt with from another place.
    from.queue_ = from.queue_.filter((draft) => {
      const word = from.wordOf(draft)
      return word === undefined || (!this.hasWord(word) && this.deps.words?.waits(word) !== false)
    })
    if (from.queue_.length === 0) return
    // One that its AI never named has no other owner.
    const isUnnamed = from.sessionId === undefined && from.host === this.host
    if (isUnnamed || (sameSession && from.phase_.kind === 'ended' && from.deps.cwd === this.deps.cwd)) {
      for (const draft of from.queue_) {
        const entry = from.entry(draft)
        if (!entry) continue
        // Move the message, never a choice made against the previous owner.
        from.messages.delete(entry.view.message)
        this.messages.set(entry.view.message, {
          draft: entry.draft, view: Object.freeze({ ...entry.view }), origin: isUnnamed ? undefined : entry.origin ?? from,
          source: sameSession ? entry.source : undefined, isWord: entry.isWord, isTask: entry.isTask,
        })
      }
    }
    // The request stays the first thing said, also in what is kept of the new run.
    const request = from.queue_.find((draft) => this.isOwnRequest(draft))
    if (request) this.show(request)
    const taken = from.queue_.map((draft) => ({
      ...draft, id: this.nextDraftId++, isHeld: true, copyId: from.entry(draft)?.view.id ?? draft.copyId, word: from.wordOf(draft),
      shown: draft === request || (sameSession ? draft.shown : undefined), transferred: sameSession && draft !== request ? draft.shown : undefined,
    }))
    this.queue_ = [...taken, ...this.queue_]
    for (const draft of taken) {
      const { [messageKey]: message }: Tracked = draft
      if (!message || !from.heldBack.has(message)) continue
      this.heldBack.add(message)
      from.release(message)
      if (draft.shown) this.findLine(draft)
    }
    this.checkTransferredDrafts()
    from.queue_ = []
    from.changed()
    this.changed()
  }

  /** Whether a waiting message can go out while the agent works. A command runs only by itself. */
  canSendNow(draft: ChatDraft): boolean {
    return !this.turn.stopped && !('deliveryWarning' in draft && draft.deliveryWarning) &&
      !this.modeUnconfirmed && !this.changingMode && this.phase_.kind === 'working' && this.client?.canSteer === true && !this.isCommand(draft)
  }

  /** Select one held message while idle, or steer the current turn. */
  async sendNow(id: number): Promise<void> {
    const { client } = this
    const draft = this.queue.find((queued) => queued.id === id)
    if (!client || !draft || draft.deliveryWarning || (client.currentSessionId !== undefined && client.currentSessionId !== this.sessionId)) return
    // One taken over from another conversation came without its record.
    if (!this.entry(draft)) this.accept(draft, (draft as Tracked)[messageKey])
    const entry = this.entry(draft)
    if (!entry || entry.view.evidence === 'unknown' || entry.view.evidence === 'received') return
    if (this.phase_.kind === 'idle' && draft.isHeld) {
      if (this.modeUnconfirmed || this.changingMode || this.changingModel || this.recoveryModel !== undefined) return
      this.record(draft, { attempt: entry.view.attempt + 1, handed: false, evidence: 'queued', intent: 'active' })
      this.deps.onUsed?.()
      this.queue_ = this.queue_.filter(item => item !== draft)
      void this.run(draft, () => this.showQueued(draft))
      return
    }
    if (!this.canSendNow(draft)) return
    const under = this.nameOf(draft)?.value
    const alike = this.queue.filter(item => this.nameOf(item)?.value === under)
    // Pressed again, it goes along in the permission the turn is in.
    const reason = this.isOtherName(draft) && this.holdWritten(draft)
    if (reason) {
      // All that waits under that name was told of with it: none of it goes out by itself once the turn ends.
      for (const { [messageKey]: message } of alike as Tracked[]) if (message) this.heldBack.add(message)
      this.queue_ = this.queue_.map(item => alike.includes(item) ? { ...item, isHeld: true } : item)
      this.sayHeld(reason)
      this.changed()
      return
    }
    this.deps.onUsed?.()
    if (!this.mayGo(draft)) return this.holdQueue()
    const turn = this.turn
    if (this.isOwnRequest(draft)) this.record(draft, { intent: 'active' })
    // The turn may end meanwhile, and is not to send it too.
    this.handing.set(id, 'preparing')
    this.changed()
    let taken: boolean | undefined
    let refused = false
    try {
      const prompt = await this.toPrompt(draft, client)
      if (this.client !== client || turn !== this.turn || turn.stopped || this.changingMode || this.modeUnconfirmed ||
          (client.currentSessionId !== undefined && client.currentSessionId !== this.sessionId)) {
        this.handing.delete(id)
        this.changed()
        return
      }
      if (!this.isKeptAsGiven(draft)) {
        this.handing.delete(id)
        return this.holdQueue()
      }
      this.handing.set(id, 'pending')
      this.record(draft, {
        evidence: 'unknown', handed: true, intent: 'active',
        attempt: entry.view.attempt + (entry.view.evidence === 'queued' ? 0 : 1),
      })
      this.deps.onWaiting?.()
      taken = await client.steer(prompt, () => {
        if (this.client !== client || turn !== this.turn || turn.stopped) return
        this.finishReply()
        this.showQueued(draft)
      })
    } catch (error) {
      if (this.client === client) this.addError(error)
      // The answer to this very request. It waits again, for the user to send.
      refused = (error instanceof AcpRequestError || (error instanceof AcpAuthRequiredError && error.refused)) &&
        !turn.stopped && !this.turn.stopped
    }
    const pending = this.handing.get(id) === 'pending'
    if (!this.handing.delete(id)) return
    if (pending && !refused && (taken === undefined || (taken && (turn !== this.turn || turn.stopped)))) {
      this.queue_ = this.queue_.map(item => item.id === id ? { ...item, isHeld: true, deliveryWarning: deliveryWarning() } : item)
      this.changed()
      return
    }
    if (taken) {
      turn.injected.push(draft)
      this.queue_ = this.queue_.filter(item => item.id !== id)
      this.changed()
      return
    }
    // promptRequired proves non-delivery even if the next turn already started or stopped.
    const isHeld = refused || this.ended || turn.isHeld === true || this.turn.isHeld === true || entry.view.intent === 'stopped'
    this.record(draft, { evidence: isHeld ? 'notDelivered' : 'queued' })
    this.queue_ = this.queue_.map(item => item.id === id ? { ...item, isHeld } : item)
    this.changed()
    // The turn ended just before: it goes out as the next message.
    if (taken === false) this.sendNext()
  }

  private stopRequests(intent: 'stopped' | 'cancelled' = 'stopped'): void {
    this.stopMessages(intent)
    this.turn.stopped = true
    if (this.unsent && this.unsent !== this.given) this.deferShown(this.unsent, true)
    this.holdQueue(true)
  }

  /** Stops the reply that is being written; the conversation goes on. One that starts is started again by `goOn`. */
  stopReply(): void {
    if (!this.canStop) return
    this.deps.onUsed?.()
    const opening = this.phase_.kind === 'opening'
    this.stopRequests()
    if (opening) {
      this.leaveClient()
      this.setPhase({ kind: 'interrupted' })
      return
    }
    this.client?.cancelTurn()
  }

  answer(itemId: number, optionId: string): void {
    this.deps.onUsed?.()
    this.questions.get(itemId)?.({ outcome: 'selected', optionId })
  }

  get pendingSettings(): Readonly<ChatLaunchSettings & ChatModelSelection> | undefined {
    if (this.modelPending) return this.modelPending
    const { kind } = this.phase_
    if (kind !== 'opening' && kind !== 'setup' && kind !== 'signIn' && kind !== 'interrupted') return undefined
    const source = this.launchSettingsApplied ? 'current' : 'task'
    return {
      ...this.wantedSettings,
      modelSource: this.wantedSettings.model === undefined ? undefined : source,
      effortSource: this.wantedSettings.thought_level === undefined ? undefined : source,
    }
  }

  private get needsModelConfirmation(): boolean {
    return this.recoveryModel !== undefined || (this.phase_.kind === 'interrupted' && this.modeUnconfirmed)
  }

  private recoverySelection(model: string): ChatModelSelection {
    const pending = this.pendingSettings
    if (pending?.thought_level) {
      return { model, thought_level: pending.thought_level, effortSource: pending.effortSource }
    }
    const current = (category: ChatSettingCategory) =>
      this.options_.find((option) => option.category === category && option.type === 'select')?.currentValue
    const selected = pending?.model ?? current('model')
    if (selected && !getAvailableReasoningModes(this.host, String(selected)).includes('specified')) return { model }
    const effort = current('thought_level')
    return typeof effort === 'string' && effort ? { model, thought_level: effort, effortSource: 'current' } : { model }
  }

  private settingsPicked = false

  /** A refused choice still expresses which AI the person intended to use. */
  get hasPickedSettings(): boolean {
    return this.settingsPicked
  }

  /** An omitted model keeps the pending one. An empty model explicitly clears it. */
  setWantedSettings({ model, thought_level, modelSource, effortSource, fromDefaults }: ChatModelSelection, picked?: boolean): void {
    this.settingsPicked ||= picked ?? (!fromDefaults && (
      (model !== undefined && (!modelSource || modelSource === 'explicit')) ||
      (thought_level !== undefined && (!effortSource || effortSource === 'explicit'))
    ))
    this.rememberCoordinatorModel({ model, thought_level, modelSource, effortSource, fromDefaults })
    const previous = this.pendingSettings
    const source = fromDefaults ? 'saved' : 'explicit'
    this.modelPending = {
      model: model ?? previous?.model,
      modelSource: model === undefined ? previous?.modelSource : modelSource ?? source,
      thought_level,
      effortSource: thought_level === undefined ? undefined : effortSource ?? source,
      fromDefaults,
    }
    if (this.phase.kind === 'ended') {
      if (model === '') {
        this.modelPending = thought_level ? { thought_level, effortSource: this.modelPending.effortSource } : undefined
      }
      this.changed()
      return
    }
    if (model !== undefined && this.needsModelConfirmation) {
      this.recoveryModel = model || undefined
    }
    if (!this.changingModel && this.client && (this.phase_.kind === 'idle' || this.phase_.kind === 'working')) {
      void this.changeModel(this.client)
    }
    this.changed()
  }

  private checkRecoveryModel(): void {
    if (!this.recoveryModel || this.modelPending || this.changingMode || this.modeUnconfirmed) return
    const actual = this.options_.find((option) => option.category === 'model')
    if (actual?.currentValue === this.recoveryModel) {
      this.recoveryModel = undefined
      return
    }
    this.recoveryModel = null
    this.holdQueue()
    this.addError(new Error(this.deps.noticeText('modelUnchanged')))
  }

  private async changeModel(client: AcpClient): Promise<void> {
    this.changingModel = {}
    try {
      do {
        await this.applySettings(false)
      } while (this.client === client && this.modelPending)
    } catch (error) {
      if (this.client === client) this.addError(error)
    } finally {
      if (this.client === client) {
        const { sendFrom } = this.changingModel
        this.changingModel = false
        this.checkRecoveryModel()
        this.changed()
        if (sendFrom !== undefined) this.sendNext(sendFrom)
      }
    }
  }

  private async setOtherOption(client: AcpClient, id: string, value: string, replacingModel = false): Promise<void> {
    // As in setOption, permission writes can overlap only on an open session.
    if (this.deps.isReplyOnly || !client.currentSessionId) return client.setConfigOption(id, value)
    const pick = this.modelPending
    let mode: string | undefined
    const choice = this.coordinatorWrite(client, id)
    const effort = replacingModel && choice && this.coordinatorChoices?.get('thought_level')
    const request = client.setConfigOption(id, value, (reported) => { mode = reported })
    // A refusal has no snapshot. The original request still reports the error to its caller.
    const report = request.then(() => mode ?? null, () => undefined)
    this.settingReports.add(report)
    this.changingMode?.reports.push(report)
    if (this.openingMode?.explicit) this.openingMode.reports?.push(report)
    try {
      await request
      if (effort && this.client === client && this.coordinatorChoices?.get('thought_level') === effort &&
          this.coordinatorChoices.get('model') === choice && client.configOptions.some(o => o.id === id && o.currentValue === value) &&
          !client.configOptions.some(o => o.category === 'thought_level')) {
        this.coordinatorChoices.delete('thought_level')
        delete this.wantedSettings.thought_level
      }
      if (pick === this.modelPending && this.finishSettingsCheck && !client.configOptions.some(option => option.id === id && option.currentValue === value)) {
        this.finishSettingsCheck(false)
      }
    } catch (error) {
      if (choice && this.client === client && error instanceof AcpRequestError) choice.refused = true
      if (pick === this.modelPending) this.finishSettingsCheck?.(false)
      throw error
    } finally {
      this.settingReports.delete(report)
    }
  }

  async setOption(id: string, value: string, source: Exclude<ModeSource, 'recheck'> = 'menu'): Promise<void> {
    const option = this.options_.find((candidate) => candidate.id === id)
    if (option === MANUAL_MODE_OPTION || (option?.category === 'mode' && this.deps.isReplyOnly)) return
    if (option?.category === 'mode' || option?.category === 'model' || option?.category === 'thought_level') {
      if (source === 'menu' || source === 'picker') this.settingsPicked = true
      this.chooseForCoordinator(option.category, value)
    }
    if (option?.category === 'model' && this.needsModelConfirmation) {
      if (choicesOf(option).some((choice) => choice.value === value)) this.setWantedSettings(this.recoverySelection(value), false)
      return
    }
    if (option?.category === 'mode') {
      this.modeSelection++
      this.promisedMode = undefined
      if (source !== 'handoff') {
        this.modePicks++
        this.writtenUnder.clear()
      }
      this.unseenRefusal = undefined
      this.chosenMode = value
      delete this.turn.approvedMode
      this.modeForTask = undefined
      this.manualRefusal = value === 'plan' && this.notifiedPlan() ? 'checking' : undefined
    }
    const client = this.client
    const { modeNow } = this
    // Any other one only once the agent took it.
    if (option?.category === 'mode' && source !== 'handoff' && (!client || !modeNow || isWithin(this.host, modeNow.value, value))) this.rememberChoice(value)
    // Sign-in requested by a prompt can still have a live session accepting settings.
    const signingInWithSession = this.phase_.kind === 'signIn' && this.phase_.state !== 'checking' && client?.currentSessionId
    const reselected = source === 'picker' && value === option?.currentValue && value === getAcpAgent(this.host).modes?.['skip-permissions']
    if (option?.category === 'mode' && this.phase_.kind !== 'idle' && this.phase_.kind !== 'working' && (!signingInWithSession || reselected)) {
      if (this.ended) return
      // A model may still be loading. Replace the old choice before restoration can send it.
      const prior = this.openingMode?.result ?? this.restoringMode
      const pick: OpeningMode = { value, explicit: true }
      if (signingInWithSession && reselected) this.changingMode = undefined
      this.openingMode = pick
      if (client?.currentSessionId && !signingInWithSession) {
        // Do not overlap permission writes while restoring a session. A superseded pick can be skipped.
        const apply = async () => {
          if (prior) await prior.catch(() => undefined)
          if (this.client !== client || this.openingMode !== pick) return
          await this.requestOpeningMode(client, id, pick)
        }
        pick.result = apply().catch((error: unknown) => ({ error }))
      }
      this.changed()
      await pick.result
      return
    }
    if (option?.category === 'mode' && client) {
      if (this.openingMode?.explicit && !this.canRetryMode(this.openingMode.value)) {
        this.openingMode = undefined
        this.modeUnconfirmed = true
      }
      return this.changeMode(client, id, value, option.currentValue, source)
    }
    try {
      if (client) await this.setOtherOption(client, id, value, option?.category === 'model' && option.currentValue !== value)
      if (this.deps.coordinatorCurrent && this.client !== client) return
      // Kept for when the agent has to be started again.
      const category = option?.category
      if (category === 'model' || category === 'thought_level' || category === 'mode') {
        this.wantedSettings = { ...this.wantedSettings, [category]: value }
      }
    } catch (error) {
      this.addError(error)
    }
    this.changed()
  }

  private async changeMode(client: AcpClient, id: string, value: string, previous: string | boolean, source: ModeSource): Promise<void> {
    const rechecking = source === 'recheck'
    const previousRestriction = this.openingMode
    const previousPick = this.changingMode
    const reports = [...this.settingReports]
    const earlier = reports.length
    const pick: ModeChange = {
      source, value, previous, sendFrom: previousPick?.sendFrom, reports, conflict: false,
      replacesManual: this.manualRefusal === 'checking' && value === 'plan' ? previousRestriction : undefined,
    }
    const restriction = this.canRetryMode(value)
    if (previousPick?.beforePlan && (!restriction || value === 'plan')) {
      pick.beforePlan = [...previousPick.beforePlan, previousPick]
    } else if (value === 'plan' && this.pendingModeWrites.size && (!previousRestriction || previousRestriction.value === 'plan')) {
      // Both Plans can be refused, leaving a choice made between them as the only successful write.
      pick.beforePlan = [...this.pendingModeWrites]
    }
    this.changingMode = pick
    // A failed or interrupted restriction must be checked again before Continue.
    if (restriction && this.manualRefusal !== 'checking') this.openingMode = pick
    const request = client.setConfigOption(id, value, (mode) => { if (mode !== value) pick.conflict = true })
    // A later response cannot tell us whether this write took effect before or after it.
    const report = request.then(() => value, () => undefined)
    this.pendingModeWrites.add(pick)
    this.settingReports.add(report)
    this.changed()
    try {
      await request
    } catch (error) {
      this.pendingModeWrites.delete(pick)
      // A refused Plan must not discard a pending Manual choice. A disconnect still needs a Plan retry.
      const refused = error instanceof AcpRequestError
      if (refused && value === 'plan') {
        pick.refusedPlan = { previous: previousRestriction }
        while (this.openingMode?.refusedPlan) this.openingMode = this.openingMode.refusedPlan.previous
      }
      if (refused) pick.outcome = 'refused'
      if (this.changingMode !== pick) return
      const choice = this.coordinatorChoices?.get('mode')
      if (choice) choice.refused = true
      if (!this.deps.coordinatorCurrent && !rechecking) this.unseenRefusal = { value, name: this.modeName(value) }
      if (refused && this.host === 'claude' && value === 'default' && this.openingMode === pick && !rechecking) {
        this.manualRefusal = 'refused'
      }
      const priorWrites = refused ? pick.beforePlan : undefined
      const authOnly = error instanceof AcpAuthRequiredError && !pick.beforePlan
      if (this.manualRefusal === 'checking') this.modeUnconfirmed = true
      else if (!refused && !authOnly && this.openingMode !== pick) this.requireModeSelection()
      if (rechecking || this.needsModeCheck) this.modeUnconfirmed = true
      this.holdQueue()
      if (this.deps.coordinatorCurrent && error instanceof AcpAuthRequiredError && this.phase_.kind === 'idle') {
        this.requireModeSelection()
        this.askSignIn(error, false)
      } else this.addError(error)
      // Even after refusal an older write can still take effect.
      if (earlier || priorWrites) {
        void Promise.all(reports).then((modes) => {
          if (this.changingMode !== pick) return
          const applied = new Set(modes.filter((mode) => mode !== undefined))
          if (this.needsModeCheck || applied.has(null) || applied.size > 1) this.modeUnconfirmed = true
          if (priorWrites && !this.openingMode) this.restoreBeforePlan(id, priorWrites, applied)
          if (refused && (value === 'auto' || value === 'acceptEdits') && !pick.conflict &&
              previousPick?.replacesManual && previousPick.replacesManual === this.openingMode &&
              previousPick.outcome === 'confirmed' && applied.has('plan') && this.canRestoreMode(id, 'plan')) {
            this.wantedSettings.mode = 'plan'
            this.openingMode = undefined
          }
          this.holdQueue()
          this.tellRefusal()
        })
      } else this.tellRefusal()
      return
    } finally {
      this.settingReports.delete(report)
    }
    const settled = this.confirmMode(client, id, pick, earlier)
    // A caller may still be waiting to complete its earlier request.
    if (earlier) void settled
    else await settled
  }

  /** Use the original mode only if every overlapping write was explicitly refused. */
  private restoreBeforePlan(id: string, priorWrites: ModeChange[], applied: ReadonlySet<string | null>): void {
    const writes = priorWrites.filter((write) => write.outcome !== 'refused')
    const [choice] = writes
    const previous = priorWrites[0].previous
    let value: string | undefined
    if (!writes.length && previous === this.wantedSettings.mode) value = previous
    if (writes.length === 1 && choice.outcome === 'confirmed') value = choice.value
    if (value && (!applied.size || applied.has(value)) && this.canRestoreMode(id, value)) {
      this.wantedSettings.mode = value
    } else {
      this.modeUnconfirmed = true
      delete this.wantedSettings.mode
    }
  }

  private canRestoreMode(id: string, value: string): boolean {
    const mode = this.options_.find((option) => option.id === id && option.category === 'mode')
    return !this.modeUnconfirmed && !this.pendingModeWrites.size && !this.settingReports.size &&
      mode?.currentValue === value &&
      choicesOf(mode).some((item) => item.value === value)
  }

  private async confirmMode(client: AcpClient, id: string, pick: ModeChange, earlier: number): Promise<void> {
    const rechecking = pick.source === 'recheck'
    const { value } = pick
    let repeat = false
    for (const [index, report] of pick.reports.entries()) {
      const mode = await report
      if (mode === undefined || mode === value) continue
      if (index < earlier && this.canRetryMode(value)) repeat = true
      else pick.conflict = true
    }
    // A successful write is still unresolved on disconnect until competing reports have settled.
    this.pendingModeWrites.delete(pick)
    if (this.client !== client) return
    const actual = this.options_.find((item) => item.id === id)
    const selected = actual?.currentValue === value && choicesOf(actual).some((choice) => choice.value === value)
    if (repeat || pick.conflict) this.needsModeCheck = true
    if (repeat && rechecking) pick.conflict = true
    if (repeat && selected && !pick.conflict && this.changingMode === pick) {
      // A fresh restriction after all competing writes is the only safe basis for sending.
      const verify = () => this.changeMode(client, id, value, value, 'recheck')
      // With no message, a later choice or a new connection can make the check unnecessary.
      if (!this.modeUnconfirmed && this.phase_.kind === 'idle' && !this.queue_.length && !this.finishSettingsCheck) {
        pick.recheck = () => { void verify() }
        if (this.deps.coordinatorCurrent) this.changed()
      } else await verify()
      return
    }
    if ((pick.conflict || !selected) && this.changingMode === pick) {
      // A changed restriction can be checked with a fresh request. Never replay an escalation.
      // In projects, confirming a different value would leave the original pick available for reconnect.
      const retry = !this.deps.coordinatorCurrent && !rechecking && !this.modeUnconfirmed &&
        pick.restriction && actual?.currentValue === pick.restriction &&
        choicesOf(actual).some((choice) => choice.value === pick.restriction)
      this.changingMode = undefined
      this.modeUnconfirmed = true
      delete this.wantedSettings.mode
      this.holdQueue()
      if (retry && pick.restriction) await this.changeMode(client, id, pick.restriction, pick.restriction, 'recheck')
      return
    }
    const confirmed = !pick.conflict && selected
    if (confirmed) pick.outcome = 'confirmed'
    // An earlier success can survive a later refusal, but cannot release a waiting message.
    const superseded = this.modeUnconfirmed || (this.openingMode && this.openingMode !== pick)
    if (confirmed && (this.changingMode === pick || !superseded)) {
      this.wantedSettings.mode = value
      this.openingMode = undefined
      this.manualRefusal = undefined
      if (this.changingMode === pick) {
        const full = value === getAcpAgent(this.host).modes?.['skip-permissions']
        if (pick.source === 'picker' || pick.source === 'menu') this.rememberChoice(value)
        if (pick.source === 'picker' || (pick.source === 'menu' && !full)) this.modeForTask = value
        this.modeUnconfirmed = false
        this.needsModeCheck = false
      }
    } else if (this.openingMode === pick && value === 'plan' && this.wantedSettings.mode === 'default') {
      // A newer Manual notification superseded the Plan response.
      this.openingMode = undefined
    }
    if (this.changingMode !== pick) return
    this.changingMode = undefined
    this.checkRecoveryModel()
    if (pick.sendFrom !== undefined) this.sendNext(pick.sendFrom)
    this.changed()
  }

  /** Looks again at what the agent needs, and goes on when it is there. */
  async recheckSetup(): Promise<void> {
    this.deps.onUsed?.()
    await this.checkSetup()
  }

  async signIn(method: AcpSignInMethod): Promise<void> {
    if (this.phase_.kind !== 'signIn') return
    const { methods } = this.phase_
    const generation = this.generation
    this.setPhase({ kind: 'signIn', methods, state: 'inBrowser' })
    try {
      if (!this.client) await this.startClient()
      await this.client?.signIn(method)
    } catch (error) {
      if (this.generation !== generation) return
      if (error instanceof AcpSignInCancelledError) return
      this.setPhase({ kind: 'signIn', methods, state: 'choosing', problem: { kind: 'failed', message: messageOf(error) } })
      return
    }
    await this.recheckSignIn()
  }

  cancelSignIn(): void {
    if (this.phase_.kind !== 'signIn') return
    const { methods } = this.phase_
    this.client?.cancelSignIn()
    this.stopRequests('cancelled')
    this.setPhase({ kind: 'signIn', methods, state: 'choosing', problem: { kind: 'cancelled' } })
  }

  /** After a sign-in outside the plugin. A running agent may hold on to being signed out, so it is started anew. */
  async recheckSignIn(): Promise<void> {
    if (this.phase_.kind !== 'signIn') return
    this.deps.onUsed?.()
    const { methods } = this.phase_
    this.setPhase({ kind: 'signIn', methods, state: 'checking' })
    await this.open({ checkingSignIn: true })
  }

  /** Goes on after the agent's process ended by itself; `text` asks it to, when it was in the middle of something. */
  goOn(text: string): void {
    if (this.phase_.kind !== 'interrupted') return
    this.deps.onUsed?.()
    // This attempt consumes the interruption even when a fresh permission choice is needed.
    const resume = this.wasCutOff
    this.wasCutOff = false
    this.turn = { injected: [] }
    if (resume && !this.deps.coordinatorCurrent && !this.unsent && (!this.modeUnconfirmed || this.awaitingRestriction())) {
      this.unsent = this.automatic = this.continuation = { text, attachments: [] }
      this.show(this.unsent)
    }
    void this.open({ reopening: true })
  }

  /** Ends the conversation and its process. */
  end(): void {
    if (this.ended) return
    this.ended = true
    this.stopMessages('closed')
    this.finishReply()
    this.leaveClient()
    this.transcript.failOpenTools(true)
    this.holdQueue(true)
    this.deps.words?.leave()
    // An agent does not keep a conversation in which nothing was said.
    if (this.isBlank) this.sessionId_ = undefined
    this.setPhase({ kind: 'ended' })
  }

  // --- opening ---

  private async open({ checkingSignIn = false, reopening = false } = {}): Promise<void> {
    if (this.ended) return
    this.leaveClient()
    // Where nothing was handed over yet, the agent ran in no permission that the person agreed to.
    if (this.modeChecked || this.chosenMode === undefined) this.keepMode()
    if (this.promisedMode) {
      if (getAcpAgent(this.host).modes) this.chosenMode = this.promisedMode.value
      this.modeChecked = false
    } else if (this.modeChecked) {
      this.chosenMode = this.openingSettings.mode ?? this.chosenMode
      this.modeChecked = false
    }
    const generation = this.generation
    const current = (): boolean => this.generation === generation && !this.ended
    if (reopening) this.reopeningGeneration = generation
    if (!checkingSignIn) this.setPhase({ kind: 'opening' })
    if (!current()) return
    try {
      await this.startClient()
      if (!current()) return
      if ((await this.client?.authState()) === 'unauthenticated') {
        throw new AcpAuthRequiredError('', this.client?.signInMethods ?? [])
      }
      if (!current()) return
      await this.openSession()
      if (!current()) return
      this.narrowToFound()
      if (!this.client?.configOptions.some(option => option.category === 'mode')) {
        this.options_ = this.options_.filter(option => option.category !== 'mode')
      }
      if (!this.deps.isReplyOnly) {
        this.commandSession = this.sessionId
        if (this.commands_) this.deps.commandStore?.save(this.commandScope, this.commands_)
      }
      do {
        await this.applySettings(true)
        if (current() && this.client?.isRunning === false) throw new AcpExitError('', null)
      } while (current() && this.modelPending)
    } catch (error) {
      if (!current()) return
      if (this.openingMode?.requested && !this.awaitingRestriction()) this.requireModeSelection()
      const beforeSelection = error instanceof AcpRequestError && !this.client?.currentSessionId && this.awaitingRestriction()
      if (this.client && this.openingMode && !(error instanceof AcpAuthRequiredError) && !beforeSelection) this.holdQueue()
      if (error instanceof AcpAuthRequiredError) {
        this.askSignIn(error, checkingSignIn)
      } else if (error instanceof AcpRequestError && this.client?.isRunning) {
        // The agent works but refused the conversation, such as one it does not know.
        const isNotFound = isNoSuchSession(error)
        // With nothing else on screen, what is shown of the phase says it.
        if (!isNotFound || this.deps.coordinatorCurrent || this.queue_.length || this.items.some(({ kind }) => kind === 'user')) {
          this.addError(NOT_FOUND.test(error.message) ? new Error(notFoundText(this.host)) : error)
        }
        if (this.mayStartAnew && error.code === NO_SUCH_SESSION) {
          this.mayStartAnew = undefined
          this.isBlank = true
          return await this.open()
        }
        this.isUnknown = !this.isBlank && !this.isAnswered
        this.leaveClient()
        this.setPhase({ kind: 'interrupted', message: '', ...(isNotFound && { isNotFound }) })
      } else {
        this.leaveClient()
        await this.checkSetup(error)
      }
      return
    }
    if (!current()) return
    void this.readQuota()
    this.checkRecoveryModel()
    const first = this.unsent
    if (first && (this.modeUnconfirmed || this.recoveryModel === null || this.signInHold?.draft === first)) this.deferShown(first, true)
    if (this.modeUnconfirmed && !this.hasModeChoices()) {
      // Keep listening for options, but also let the user retry a session without a picker.
      this.setPhase({ kind: 'interrupted', message: this.unconfirmedModeLabel })
      return
    }
    if (this.unsent) void this.run(this.unsent)
    else {
      this.setPhase({ kind: 'idle' })
      const promised = this.brokenPromise && (!this.isBlank || this.promisedMode?.isPicked) ? this.promisedMode : undefined
      const isWidened = promised?.value && !isWithin(this.host, promised.since?.value ?? promised.value, this.modeNow?.value)
      // With nothing waiting, what is written next is written under the real permission.
      // But one that ended up in a wider one than its own, or than the one chosen for it, still holds the next message once.
      if (!isWidened && !this.queue_.some(({ isHeld }) => !isHeld)) {
        // Hearing that it is open, a listener may have sent something already: `run` still has to look at that.
        if (this.isIdle) {
          if (!this.queue_.length) this.tookMode()
          else if (this.chosenMode !== undefined && this.promisedMode) this.chosenMode = this.promisedMode.value
          this.modeChecked = !this.queue_.length
        }
        this.promisedMode = undefined
      }
      this.sendNext()
    }
  }

  /** The conversation does not wait for it, and goes on without it. */
  private async readQuota(): Promise<void> {
    const status = await this.client?.readQuota().catch(() => undefined)
    // Nothing in it: the agent could not find out this time.
    if (status && status.pools.length > 0) this.deps.onQuota?.(status)
  }

  private async startClient(): Promise<void> {
    const generation = this.generation
    const launch = await this.deps.resolveLaunch()
    if (this.generation !== generation || this.ended) return
    const events: AcpClientEvents = {
      onUpdate: (update) => this.receive(client, update),
      onConfig: (options, changedMode) => {
        if (this.client !== client) return
        this.options_ = options
        if (this.modeForTask && !options.some(option => option.category === 'mode' && option.currentValue === this.modeForTask)) {
          this.modeForTask = undefined
        }
        if (this.phase_.kind === 'interrupted' && this.modeUnconfirmed && this.hasModeChoices()) {
          this.setPhase({ kind: 'idle' })
          if (this.modelPending && !this.changingModel) void this.changeModel(client)
          return
        }
        // Only a live agent's change supersedes the requested mode, never the opening snapshot.
        const live = this.phase_.kind === 'idle' || this.phase_.kind === 'working'
        if (live && this.deps.coordinatorCurrent && changedMode !== undefined) this.followCoordinatorRestriction(changedMode)
        if (live && !this.deps.isReplyOnly && this.wantedSettings.mode !== undefined && changedMode !== undefined &&
            !(changedMode === 'plan' && this.manualRefusal) &&
            (!this.changingMode || this.canRetryMode(changedMode))) {
          this.wantedSettings = { ...this.wantedSettings, mode: changedMode }
        }
        this.changed()
      },
      onPermission: (request, signal) => this.ask(client, request, signal),
      onExit: (error) => this.agentGone(client, error),
      onQuota: (status) => this.deps.onQuota?.(status),
    }
    const options = { launch: { ...launch, env: { ...launch.env, ...this.deps.env } }, events }
    const client: AcpClient =
      this.deps.createClient?.(options) ??
      new AcpClient({
        ...options,
        cwd: this.deps.cwd,
        clientVersion: this.deps.clientVersion,
        gateway: this.deps.gateway,
      })
    this.client = client
    await client.start()
  }

  private async openSession(): Promise<void> {
    const { client } = this
    if (!client) return
    const { host, isReplyOnly, isOnce = false } = this.deps
    const meta = isReplyOnly ? getAcpAgent(host).replyOnly?.meta?.({ isOnce }) : undefined
    // An agent does not keep a conversation in which nothing was said.
    if (this.sessionId_ === undefined || this.isBlank) {
      this.isBlank = true
      const session = await client.newSession(meta)
      if (this.client !== client) return
      // A disconnect can give even a blank conversation a second session with the same id.
      if (this.sessionId_ === undefined) this.firstSessionGeneration = this.generation
      this.sessionId_ = session
      const picked = this.openingMode?.explicit ? this.openingMode : this.promisedMode?.isPicked ? this.promisedMode : undefined
      if (picked) this.rememberChoice(picked.value)
      this.deps.onEvent?.({ kind: 'init', sessionId: this.sessionId_ })
      return
    }
    await this.recheckShown()
    await this.recheckMode()
    if (this.client !== client) return
    // What is on screen already is not shown again.
    const known = !this.isOutdated && (this.isAnswered || !!this.turn.hasActed)
    const replay = known ? null : this.transcript.startOver()
    this.muted = known
    this.replay = replay
    try {
      const keepManualMode = this.deps.settings?.mode === undefined && (this.asksAlways || this.options_.includes(MANUAL_MODE_OPTION))
      const { replayed } = await client.resumeSession(this.sessionId_, meta, keepManualMode)
      if (this.client !== client) return
      this.mayStartAnew = undefined
      if (replay && (!this.deps.coordinatorCurrent || replay.items.length)) {
        this.transcript = replay
        this.isOutdated = false
      }
      this.historyKnown = known || replayed
      this.checkTransferredDrafts()
      if (replay) {
        if (!replayed) this.addNotice('notReplayed')
        // A load-capable agent can return an empty history. Never match drafts by text.
        const hasUserHistory = replay.items.some((item) => item.kind === 'user')
        // The line of what never reached the agent went with the old ones: it comes back when it is sent.
        this.queue_ = this.queue_.map((draft) => draft.deliveryWarning || draft.transferred ? draft : { ...draft, shown: undefined })
        for (const draft of this.queue_) {
          if (!draft.deliveryWarning) continue
          if (!hasUserHistory && draft.shown) this.place(draft)
          this.transcript.add({ kind: 'notice', tone: 'error', text: draft.deliveryWarning })
        }
        if (this.unsent) this.place(this.unsent)
        this.changed()
      }
      this.transcript.endText()
      this.transcript.endPlan()
      this.transcript.failOpenTools()
      this.deps.onEvent?.({ kind: 'init', sessionId: this.sessionId_ })
    } finally {
      this.muted = false
      this.replay = null
    }
  }

  /** History has no draft IDs. Restore only lines known to be absent. */
  private checkTransferredDrafts(): void {
    if (!this.historyKnown || !this.queue_.some((draft) => draft.transferred)) return
    const history = new Set(this.items.flatMap((item) => item.kind === 'user' ? [item.text] : []))
    this.queue_ = this.queue_.map((draft) => {
      if (!draft.transferred || draft.attachments.length || history.has(draft.text)) return draft
      return { ...draft, shown: undefined }
    })
  }

  private async recheckShown(): Promise<void> {
    if (!this.owesRecheck) return
    this.owesRecheck = false
    const now = await this.deps.recheckShown?.()
    if (now === undefined || this.ended) return
    this.isOutdated = now === null
    if (now === null) return
    this.transcript.replace(now)
    if (this.unsent) this.place(this.unsent)
    this.changed()
  }

  private canRetryMode(value: string): boolean {
    if (this.host === 'claude' && value === 'plan') return true
    const agent = getAcpAgent(this.host)
    return value === agent.replyOnly?.mode || (value === agent.modes?.manual && this.wantedSettings.mode !== agent.replyOnly?.mode)
  }

  private awaitingRestriction(): boolean {
    return !!this.openingMode?.explicit && this.canRetryMode(this.openingMode.value)
  }

  private hasModeChoices(): boolean {
    return this.options_.some((option) => option.category === 'mode' && option !== MANUAL_MODE_OPTION && choicesOf(option).length > 0)
  }

  /** Also why a chat is interrupted that could not take the permission it was to start with. */
  get unconfirmedModeLabel(): string {
    return getCurrentLocale() === 'ja' ? 'モード: 未確定（選び直してください）' : 'Mode: Unconfirmed — select again'
  }

  private async requestOpeningMode(client: AcpClient, id: string, pick: OpeningMode): Promise<void> {
    const mode = client.configOptions.find((option) => option.id === id && option.category === 'mode')
    if (!mode || mode === MANUAL_MODE_OPTION || !choicesOf(mode).some(({ value }) => value === pick.value)) {
      this.requireModeSelection()
      return
    }
    pick.reports = [...this.settingReports]
    pick.requested = true
    await client.setConfigOption(id, pick.value)
  }

  private requireModeSelection(): void {
    this.modeUnconfirmed = true
    this.openingMode = undefined
    delete this.wantedSettings.mode
    // Once prompt has started, only its own result can decide whether to offer a resend.
    if (this.unsent && this.unsent !== this.given) this.deferShown(this.unsent, true)
    this.holdQueue()
  }

  private get openingSettings(): ChatLaunchSettings {
    return this.openingMode ? { ...this.wantedSettings, mode: this.openingMode.value } : this.wantedSettings
  }

  /** Only remember successful changes. A new model can replace the list of efforts. */
  private async applyModelSelection(client: AcpClient, pick: ChatModelSelection, tried: Set<ChatSettingCategory>): Promise<void> {
    for (const category of ['model', 'thought_level'] as const) {
      const value = pick[category]
      if (value === undefined) continue
      if (category === 'model' && value === '') {
        delete this.wantedSettings.model
        continue
      }
      const source = category === 'model' ? pick.modelSource : pick.effortSource
      // An agent can keep a generic effort list even for a model without effort controls.
      const unsupported = category === 'thought_level' && this.recoveryModel &&
        !getAvailableReasoningModes(this.host, this.recoveryModel).includes('specified')
      const options = unsupported ? [] : client.configOptions
      const wanted = { [category]: value }
      const next = nextSetting(options, wanted, tried)
      let unavailable = !next && missingSettings(options, wanted).length > 0
      if (next) {
        try {
          const replacingModel = category === 'model' && source === 'explicit' && pick.effortSource !== 'explicit'
          await this.setOtherOption(client, next.id, next.value, replacingModel)
        } catch (error) {
          if (source === 'explicit' || !(error instanceof AcpRequestError) || !client.isRunning) throw error
          unavailable = true
        }
        if (this.client !== client) return
      }
      if (category === 'model' && this.recoveryModel && pick === this.modelPending) {
        const actual = client.configOptions.find((entry) => entry.category === 'model')
        // Without a write, nextSetting found a current match. It must belong to the field we display.
        const matches = next
          ? actual?.id === next.id && actual.currentValue === next.value
          : actual && missingSettings([actual], wanted).length === 0
        if (unavailable || !matches || typeof actual?.currentValue !== 'string') {
          throw new Error(this.deps.noticeText('modelUnchanged'))
        }
        this.recoveryModel = actual.currentValue
      }
      if (unavailable) {
        if (pick !== this.modelPending) return
        if (source === 'explicit') throw new Error(this.deps.noticeText(category === 'model' ? 'modelUnchanged' : 'effortUnavailable'))
        delete this.wantedSettings[category]
        if (source !== 'current') this.addNotice({ missing: category })
      } else {
        if (category === 'model' && (next || pick.thought_level === undefined)) delete this.wantedSettings.thought_level
        this.wantedSettings[category] = value
      }
      tried.add(category)
      if (pick !== this.modelPending) return
    }
  }

  /** A conflicting model snapshot needs a fresh restriction after both writes, in either reply order. */
  private async confirmOpeningMode(client: AcpClient, pick: OpeningMode, reports: ModeReport[]): Promise<boolean> {
    const modes = await Promise.all(reports)
    if (this.client !== client || pick !== this.openingMode) return false
    if (!client.isRunning) throw new AcpExitError('', null)
    if (reports.length !== modes.length) return false
    if (!modes.some((value) => value !== undefined && value !== pick.value)) return true
    const mode = client.configOptions.find((option) => option.category === 'mode')
    if (!mode || mode === MANUAL_MODE_OPTION || !this.canRetryMode(pick.value) ||
        !choicesOf(mode).some(({ value }) => value === pick.value)) return false
    let confirmed = false
    pick.result = client.setConfigOption(mode.id, pick.value, (value) => { confirmed = value === pick.value })
      .catch((error: unknown) => ({ error }))
    const refused = await pick.result
    if (this.client !== client || pick !== this.openingMode) return false
    if (refused && (refused.error instanceof AcpExitError || refused.error instanceof AcpAuthRequiredError)) {
      // Keep the restriction for the next connection, but require a resend for this attempt.
      this.modeUnconfirmed = true
      this.openingMode = { value: pick.value, explicit: pick.explicit }
      if (this.unsent) this.deferShown(this.unsent, true)
      this.holdQueue()
      throw refused.error
    }
    if (refused) this.addError(refused.error)
    return !refused && confirmed && reports.length === modes.length
  }

  private async applySettings(opening: boolean): Promise<void> {
    const { client } = this
    if (!client) return
    const pick = this.modelPending
    const tried = new Set<ChatSettingCategory>()
    if (pick) {
      try {
        // Even a locally missing choice must hold a prompt submitted together with the pick.
        await this.applyModelSelection(client, pick, tried)
        if (this.client !== client || pick !== this.modelPending) return
      } catch (error) {
        // A newer choice still needs its own attempt before the queued prompt can go out.
        if (this.client !== client || pick !== this.modelPending) return
        if (opening && (error instanceof AcpAuthRequiredError || error instanceof AcpExitError || !client.isRunning)) throw error
        this.modelPending = undefined
        if (this.recoveryModel) this.recoveryModel = null
        this.holdQueue()
        if (opening && this.unsent) throw error
        this.addError(error)
        if (this.modelPending) return
      }
      this.modelPending = undefined
    }
    if (!opening) return
    const refused = new Set<ChatSettingCategory>()
    let next = nextSetting(client.configOptions, this.openingSettings, tried)
    while (next && this.client === client) {
      tried.add(next.category)
      const restoring = next.category === 'mode' ? this.openingMode : undefined
      if (restoring?.result || restoring?.requested) break
      try {
        if (next.category === 'mode') {
          this.restoringMode = restoring?.explicit
            ? this.requestOpeningMode(client, next.id, restoring)
            : client.setConfigOption(next.id, next.value)
          await this.restoringMode
        } else await this.setOtherOption(client, next.id, next.value)
      } catch (error) {
        if (!(error instanceof AcpRequestError) || (restoring && this.openingMode === restoring)) throw error
        refused.add(next.category)
      } finally {
        if (this.client === client) this.restoringMode = undefined
      }
      // A later pick needs a fresh pass, even for a category already tried.
      if (this.modelPending) return
      next = nextSetting(client.configOptions, this.openingSettings, tried)
    }
    if (this.client !== client) return
    const missing = new Set([
      ...refused,
      ...missingSettings(client.configOptions, this.openingSettings).filter((category) => !tried.has(category)),
    ])
    // Continue must use the last explicit choice, including one made during a settings RPC.
    while (this.openingMode) {
      const pick = this.openingMode
      const failure = await pick.result
      if (this.client !== client) return
      if (pick !== this.openingMode) continue
      if (failure) throw failure.error
      if (pick.reports?.length) {
        const confirmed = await this.confirmOpeningMode(client, pick, pick.reports)
        if (this.client !== client) return
        if (pick !== this.openingMode) continue
        if (!confirmed) {
          this.requireModeSelection()
          break
        }
      }
      const mode = client.configOptions.find((option) => option.category === 'mode')
      if (mode === MANUAL_MODE_OPTION || mode?.currentValue !== pick.value || !choicesOf(mode).some(({ value }) => value === pick.value)) {
        if (pick.explicit && mode && mode !== MANUAL_MODE_OPTION && choicesOf(mode).length) {
          missing.delete('mode')
          this.requireModeSelection()
          break
        }
        if (pick.explicit) this.requireModeSelection()
        else this.holdQueue()
        this.leaveClient()
        this.setPhase({ kind: 'interrupted', message: this.unconfirmedModeLabel })
        return
      }
      if (pick.explicit) this.modeUnconfirmed = false
      missing.delete('mode')
      this.wantedSettings.mode = pick.value
      this.openingMode = undefined
    }
    if (this.deps.isReplyOnly && missing.has('mode')) throw new Error('The agent cannot be kept from changing files')
    const { mode: wantedMode } = this.openingSettings
    const startedIn = this.modeNow?.value
    // An agent may also keep its own without a word.
    if (wantedMode !== undefined && !this.modeUnconfirmed && !this.deps.isReplyOnly) {
      if (startedIn === wantedMode) missing.delete('mode')
      else missing.add('mode')
    }
    const goesOut = !!this.unsent || this.queue_.some(({ isHeld }) => !isHeld) || !!this.waitsElsewhere?.()
    for (const category of missing) {
      // Where it is held, `run` says so together with why.
      if (category !== 'mode' || wantedMode === undefined || !goesOut || this.modeUnconfirmed) this.addNotice({ missing: category })
      else if (!this.heldReason) this.addNotice({ startedIn: this.modeName(startedIn), wanted: this.modeName(wantedMode) })
    }
    // Said once, not each time the agent is started again.
    this.wantedSettings = Object.fromEntries(
      Object.entries(this.wantedSettings).filter(([category]) => !missing.has(category as ChatSettingCategory)),
    )
    this.launchSettingsApplied = true
  }

  private askSignIn(error: AcpAuthRequiredError, stillSignedOut: boolean): void {
    this.given = null
    if (this.deps.coordinatorCurrent) this.unsent = null
    // Only the first message of the turn is given again.
    this.holdInjected()
    if (this.modeUnconfirmed && this.unsent) this.signInHold ??= { draft: this.unsent }
    this.setPhase({
      kind: 'signIn',
      methods: error.methods,
      state: 'choosing',
      ...(stillSignedOut ? { problem: { kind: 'stillSignedOut' } } : {}),
    })
  }

  /** Says what is missing; when nothing is, the agent is started again. `cause` is why it did not start. */
  private async checkSetup(cause?: unknown): Promise<void> {
    const generation = this.generation
    const show = (items: readonly AcpSetupItem[], checking: boolean): void => {
      if (this.generation === generation && !this.ended) this.setPhase({ kind: 'setup', items, checking })
    }
    show(this.phase_.kind === 'setup' ? this.phase_.items : [], true)
    let items: readonly AcpSetupItem[]
    try {
      items = await this.deps.checkSetup((next) => show(next, true))
    } catch (error) {
      items = []
      cause ??= error
    }
    if (this.generation !== generation || this.ended) return
    const signedOut = items.some(({ state }) => state.kind === 'signedOut')
    const ready = items.length > 0 && (isAcpReady(items) || (signedOut && items.every(({ state }) => state.kind === 'ok' || state.kind === 'signedOut')))
    if (!ready) {
      show(items, false)
      return
    }
    // Everything is there and it still did not start: starting it over and over would not help.
    if (cause !== undefined) {
      this.setPhase(isNoSuchSession(cause) ? { kind: 'interrupted', message: notFoundText(this.host), isNotFound: true } : { kind: 'interrupted', message: messageOf(cause) })
      return
    }
    await this.open()
  }

  // --- a turn ---

  private isCommand({ text }: ChatDraft): boolean {
    const name = /^\/([^\s/／@＠]+)(?:\s|$)/u.exec(text)?.[1]
    return !!name && (this.commands_ === null || this.commands_.some(command => command.name === name))
  }

  /** An opening message may already be on screen. */
  private async run(draft: ChatDraft, show?: () => void, retry?: Prepared): Promise<void> {
    const { client } = this
    if (!client) return
    if (retry?.restored) {
      // Prepared prompts enter client.prompt synchronously. Publish only after that handoff.
      if (!retry.check()) return
      const { view } = retry.restored
      if (retry.restored.origin) this.queue_ = this.queue_.filter(d => this.entry(d) !== retry.restored)
      else this.messages.set(view.message, retry.restored)
      this.record(draft, { attempt: view.attempt + 1, handed: false, evidence: 'queued', intent: 'active' })
    }
    if (!this.mayGo(draft, retry?.uncertain)) {
      if (this.unsent === draft) this.deferShown(draft, true)
      else {
        this.queue_ = [{ ...draft, id: this.nextDraftId++, isHeld: true, ...(retry?.uncertain ? { deliveryWarning: deliveryWarning() } : {}) }, ...this.queue_]
        if (retry?.uncertain) this.record(draft, { evidence: 'unknown', handed: true, intent: 'stopped' })
      }
      this.setPhase({ kind: 'idle' })
      return this.holdQueue()
    }
    const prior = this.entry(draft)?.view
    if (prior?.evidence === 'authRefused' && prior.intent === 'active') {
      this.record(draft, { attempt: prior.attempt + 1, handed: false, evidence: 'queued' })
    }
    if (prior?.intent === 'stopped' && !prior.handed && this.isOwnRequest(draft)) {
      this.record(draft, { attempt: prior.attempt + 1, evidence: 'queued', intent: 'active' })
    }
    this.unsent = draft
    this.given = null
    this.transcript.endText()
    this.transcript.endPlan()
    this.replyText = ''
    this.turn = { injected: [], isAfterStop: !!this.turn.stopped || !!this.turn.failed }
    this.earlierIds = new Set([...this.earlierIds, ...this.turnIds])
    this.turnIds.clear()
    // Showing a message can synchronously submit another one. Reserve this turn first.
    this.phase_ = { kind: 'working' }
    if (!retry?.restored) {
      show?.()
      this.changed()
    }
    const wasBlank = this.isBlank
    // A command only runs when nothing follows it: they wait for the next message.
    const owed = this.owesInstructions && !this.isCommand(draft)
    let reason: StopReason
    try {
      const prompt = retry ? retry.prompt : await this.toPrompt(draft, client)
      const instructions = retry ? retry.instructions : owed ? await this.deps.instructions?.() : undefined
      if (this.client !== client) return
      if (this.turn.withdrawn) {
        this.setPhase({ kind: 'idle' })
        this.sendNext()
        return
      }
      if ((client.currentSessionId !== undefined && client.currentSessionId !== this.sessionId) || (retry && !retry.restored && !retry.check()) ||
          (this.deps.coordinatorCurrent && (this.turn.stopped || this.changingMode || this.modeUnconfirmed || this.unapprovedCoordinatorAccess ||
            this.turn.isHeld || !this.deps.coordinatorCurrent('handoff')))) {
        this.record(draft, { evidence: retry?.uncertain ? 'unknown' : 'notDelivered', intent: 'stopped' })
        if (retry?.uncertain) this.signInHold = { draft, delivery: true }
        this.stopRequests()
        this.setPhase({ kind: 'idle' })
        return
      }
      const held = this.holdWritten(draft)
      if (held) {
        this.sayHeld(held)
        const { [messageKey]: message }: Tracked = draft
        if (message) this.heldBack.add(message)
        // Not asked by itself either when Obsidian is opened again.
        if (this.isOwnRequest(draft)) this.record(draft, { evidence: 'notDelivered', intent: 'stopped' })
        // "Continue" waits with the others, for the person to send it.
        if (draft === this.continuation) this.continuation = undefined
        this.holdQueue()
      }
      this.promisedMode = undefined
      // Preparing attachments or instructions can yield to another permission choice.
      if (this.changingMode || this.modeUnconfirmed || this.turn.isHeld) {
        if (this.unsent === draft) this.deferShown(draft, this.modeUnconfirmed || !!this.turn.isHeld)
        this.setPhase({ kind: 'idle' })
        return
      }
      // After all that can still hold it: it would be said to be given.
      if (!this.isKeptAsGiven(draft)) {
        if (retry?.uncertain) this.signInHold = { draft, delivery: true }
        this.deferShown(draft, true)
        this.setPhase({ kind: 'idle' })
        return this.holdQueue()
      }
      this.unseenRefusal = undefined
      this.modeChecked = true
      if (owed) {
        // After the user's words, which the agents name the conversation after.
        if (instructions) prompt.push({ type: 'text', text: unseen(instructions) })
        this.owesInstructions = false
      }
      if (this.mentions.length > 0 && !this.isCommand(draft)) {
        prompt.push({ type: 'text', text: unseen(this.mentions.join('\n')) })
        this.mentions = []
      }
      this.isBlank = false
      this.replyText = ''
      this.given = draft
      const permission = this.coordinatorChoices?.get('mode')
      if (permission && permission.value === getAcpAgent(this.host).modes?.['skip-permissions']) permission.used = true
      this.record(draft, { evidence: 'unknown', handed: true })
      this.deps.onWaiting?.()
      const turn = this.turn
      const entry = this.entry(draft)
      const attempt = entry?.view
      const session = this.sessionId
      if (entry?.source === 'user' && session && client.currentSessionId === session) {
        const received = this.deps.onUserPrompt?.()
        const sentAt = Date.now()
        if (received) turn.userReceipt = before => {
          if (before === attempt && this.client === client && this.turn === turn && !turn.stopped &&
              this.sessionId === session && client.currentSessionId === session) received(sentAt)
        }
      }
      reason = await client.prompt(prompt, () => {
        delete turn.approvedMode
        if (this.client !== client || this.sessionId !== client.currentSessionId || this.turn !== turn || turn.stopped ||
            this.given !== draft || this.unsent !== draft || this.entry(draft)?.view !== attempt) return
        if (this.mayBeSignInNotice()) return
        turn.noContinuation = true
        this.markRead(draft)
      })
    } catch (error) {
      // The process ended: agentGone has said so.
      if (this.client !== client || error instanceof AcpExitError) return
      this.finishReply()
      if (error instanceof AcpAuthRequiredError) {
        if (this.entry(draft)?.view.evidence === 'received') this.unsent = null
        else {
          const { hasBegun } = this
          const uncertain = retry?.uncertain || !error.refused || hasBegun
          this.record(draft, { evidence: uncertain ? 'unknown' : 'authRefused' })
          if (uncertain) this.holdUnconfirmed(draft)
          if (wasBlank && hasBegun && !this.deps.coordinatorCurrent) this.mayStartAnew = true
          this.isBlank = wasBlank && !hasBegun && (!this.deps.coordinatorCurrent || (!uncertain && !this.turn.stopped && !this.isAnswered &&
            this.given === draft && client.currentSessionId === this.sessionId && this.deps.coordinatorCurrent('refused')))
          this.owesInstructions ||= owed
          if (retry) {
            this.stopRequests()
            if (this.unsent) this.deferShown(draft, true)
          } else if (this.turn.stopped || hasBegun) this.deferShown(draft, true)
        }
        this.askSignIn(error, false)
        return
      }
      if (this.unsent === draft && this.given !== draft) this.stopRequests()
      // An error that answers this very request says that it got there.
      else if (error instanceof AcpRequestError && !this.turn.stopped && !retry?.uncertain) {
        this.turn.failed = true
        this.record(draft, { evidence: 'received' })
      }
      this.interruptDelivery()
      this.addError(error)
      this.deps.onEvent?.({ kind: 'result', isError: !this.turn.stopped, subtype: this.turn.stopped && 'cancelled' })
      this.setPhase({ kind: 'idle' })
      return
    }
    if (this.client !== client) return
    // Some agents answer that nobody is signed in instead of failing.
    if (await this.saysSignedOut(client)) {
      if (this.client !== client) return
      this.transcript.takeLastReply()
      this.replyText = ''
      this.holdUnconfirmed(draft)
      if (this.hasBegun) this.deferShown(draft, true)
      this.askSignIn(new AcpAuthRequiredError('', client.signInMethods), false)
      return
    }
    if (this.client !== client) return
    if (reason === 'cancelled' && !this.turn.stopped) this.stopMessages('stopped')
    // A late result cannot confirm a prompt the user already stopped.
    if (reason === 'cancelled' || this.turn.stopped) this.interruptDelivery()
    else {
      this.unsent = null
      this.markRead(draft)
      // Only what was answered to the end is learned from.
      if (reason !== 'end_turn') this.turn.failed = true
    }
    this.finishReply()
    this.transcript.failOpenTools(reason === 'cancelled' || this.turn.stopped)
    this.deps.onEvent?.({ kind: 'result', subtype: reason, isError: false })
    if (reason === 'cancelled') {
      this.addNotice('stopped')
      this.turn.stopped = true
      // The agent may also have stopped by itself.
      if (!this.turn.isHeld) this.holdQueue(true)
    } else if (reason === 'refusal') this.addNotice('refused')
    else if (reason === 'max_tokens' || reason === 'max_turn_requests') this.addNotice('limit')
    this.setPhase({ kind: 'idle' })
    this.sendNext()
  }

  /** The agent did something with the message of this turn: given again, it could be done twice. */
  private get hasBegun(): boolean {
    const { hasActed, reply = '' } = this.turn
    return !!hasActed || (reply.trim() !== '' && !(isSignInNotice(reply) && ONLY_NOTICE.test(reply.trim())))
  }

  /** Its AI has the message of this turn. Where that is not certain it is not so: a message that is lost is worse than one that is asked about. */
  private get isAnswering(): boolean {
    const { isAfterStop, isWorking, said = '' } = this.turn
    const { length } = said.trim()
    return !isAfterStop && (!!isWorking || (length >= ANSWER_LENGTH && (length > NOTICE_LENGTH || !MAYBE_NOTICE.test(said))))
  }

  /** Nobody is signed in any more, and the message may have arrived. */
  private holdUnconfirmed(draft: ChatDraft): void {
    this.signInHold = { draft, delivery: true }
    // What waits was written before anyone knew that the work was cut off.
    if (this.hasBegun) this.queue_ = this.queue_.map(queued => ({ ...queued, isHeld: true }))
  }

  /** Nobody is waited for to sign in. What may have arrived is said to be so, and not given back as unsent. */
  giveUpSignIn(): void {
    if (this.unsent && this.signInHold?.delivery) this.deferShown(this.unsent, true)
  }

  private mayBeSignInNotice(): boolean {
    return isSignInNotice(this.transcript.lastReply() ?? '')
  }

  /** Whether the reply only says that nobody is signed in; one that mentions it is an answer like any other. */
  private async saysSignedOut(client: AcpClient): Promise<boolean> {
    if (!this.mayBeSignInNotice()) return false
    const state = await client.authState().catch(() => 'unknown')
    if (state !== 'unknown') return state === 'unauthenticated'
    const items = await this.deps.checkSetup(() => undefined).catch(() => [])
    return items.some(({ id, state: { kind } }) => id === 'signIn' && kind === 'signedOut')
  }

  private async toPrompt(draft: ChatDraft, client: AcpClient): Promise<ContentBlock[]> {
    const commandLast = this.host === 'claude' && this.isCommand(draft)
    const blocks: ContentBlock[] = !commandLast && draft.text ? [{ type: 'text', text: draft.text }] : []
    for (const attachment of draft.attachments) {
      if (attachment.kind === 'image') {
        if (client.promptCapabilities.image) blocks.push({ type: 'image', data: attachment.data, mimeType: attachment.mimeType })
        else this.addNotice('noImages')
        continue
      }
      const uri = this.deps.noteUri(attachment.path)
      const name = attachment.path.slice(attachment.path.lastIndexOf('/') + 1)
      // Notes go along with their text. Another file may be large or no text: the AI reads what it needs of it.
      const isNote = !attachment.folder && /\.md$/iu.test(name)
      const mimeType = isNote ? 'text/markdown' : undefined
      const text = isNote && client.promptCapabilities.embeddedContext
        ? await this.deps.readNote(attachment.path).catch(() => undefined)
        : undefined
      if (commandLast && text !== undefined) {
        blocks.push({ type: 'text', text: `<context ref="${uri}">\n${text}\n</context>` })
        continue
      }
      blocks.push(
        text === undefined
          ? { type: 'resource_link', name, uri, mimeType }
          : { type: 'resource', resource: { uri, text, mimeType } },
      )
    }
    if (commandLast) {
      // claude-agent-acp's promptToClaude expands MCP names only in the first text block.
      const text = blocks.some(block => block.type === 'text')
        ? draft.text.replace(/^\/mcp:([^:\s]+):(\S+)/u, '/$1:$2 (MCP)')
        : draft.text
      blocks.push({ type: 'text', text })
    }
    return blocks
  }

  private receive(client: AcpClient, update: SessionUpdate): void {
    if (this.client !== client) return
    if (this.phase_.kind === 'working' && this.given && !IDLE_UPDATES.has(update.sessionUpdate)) {
      if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') this.turn.reply = (this.turn.reply ?? '') + update.content.text
      else this.turn.hasActed = true
    }
    if (this.phase_.kind === 'working' && client.currentSessionId !== undefined && client.currentSessionId !== this.sessionId) return
    this.noteAnswer(update)
    if (update.sessionUpdate === 'config_option_update' && this.manualRefusal && this.manualRefusal !== 'checking') {
      const mode = update.configOptions.find((item) => item.category === 'mode')
      this.manualRefusal = mode?.currentValue === 'plan' ? mode : 'refused'
    }
    if (update.sessionUpdate === 'config_option_update' && this.changingMode) {
      const mode = update.configOptions.find((item) => item.category === 'mode')
      const pick = this.changingMode
      if (mode?.type === 'select' && mode.currentValue !== pick.value) {
        pick.conflict = true
        if (mode.currentValue !== pick.previous && this.canRetryMode(mode.currentValue)) pick.restriction = mode.currentValue
      }
    }
    if (update.sessionUpdate === 'available_commands_update') {
      if (this.commandSession && client.currentSessionId && client.currentSessionId !== this.commandSession) return
      this.commands_ = update.availableCommands
      if (this.commandSession) this.deps.commandStore?.save(this.commandScope, this.commands_)
      this.changed()
      return
    }
    if (this.muted) return
    if (this.phase_.kind === 'working') this.log(update)
    if ((this.replay ?? this.transcript).apply(update, !this.replay && this.phase_.kind !== 'working')) this.changed()
  }

  private log(update: SessionUpdate): void {
    if (update.sessionUpdate === 'agent_message_chunk') {
      if (update.content.type === 'text') this.replyText += update.content.text
      return
    }
    if (update.sessionUpdate !== 'tool_call') return
    this.finishReply()
    this.deps.onEvent?.({ kind: 'tool-use', toolName: update.title })
  }

  /** The log has one entry for each piece of text, not for each chunk. */
  finishReply(): void {
    this.transcript.endText()
    const text = this.replyText
    this.replyText = ''
    if (text.trim().length > 0) this.deps.onEvent?.({ kind: 'assistant-text', text })
  }

  private noteAnswer(update: SessionUpdate): void {
    const id = 'toolCallId' in update ? update.toolCallId : 'messageId' in update ? update.messageId : undefined
    if (id) this.turnIds.add(id)
    if (this.phase_.kind !== 'working' || !this.given || (id && this.earlierIds.has(id))) return
    if (WORK_UPDATES.has(update.sessionUpdate)) this.turn.isWorking = true
    else if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') this.turn.said = (this.turn.said ?? '') + update.content.text
    this.tellAnswered()
  }

  /** To this device, of the message of this turn. */
  private tellAnswered(): void {
    const entry = this.phase_.kind === 'working' && this.given ? this.entry(this.given) : undefined
    if (!entry?.isWord || entry.view.evidence === 'received' || this.turn.isAnswered === this.isAnswering) return
    this.turn.isAnswered = this.isAnswering
    this.deps.words?.answered(entry.view.id, this.isAnswering)
  }

  private async ask(
    client: AcpClient,
    request: RequestPermissionRequest,
    signal: AbortSignal,
  ): Promise<RequestPermissionOutcome> {
    if (this.client !== client) return { outcome: 'cancelled' }
    this.turn.hasActed = true
    if (!this.earlierIds.has(request.toolCall.toolCallId)) this.turn.isWorking = true
    this.tellAnswered()
    this.finishReply()
    const { toolCall, options } = request
    const known = this.items.find((item) => item.kind === 'tool' && item.callId === toolCall.toolCallId)
    const tool = known?.kind === 'tool' ? known : undefined
    const id = this.transcript.add({
      kind: 'permission',
      title: toolCall.title ?? tool?.title ?? '',
      content: toolCall.content ?? tool?.content ?? [],
      options,
    })
    const answer = this.deps.isReplyOnly ? 'reject_once' : this.deps.allowsEverything ? 'allow_once' : undefined
    const chosen = answer && options.find(({ kind }) => kind === answer)
    const turn = this.turn
    const outcome: RequestPermissionOutcome = chosen ? { outcome: 'selected', optionId: chosen.optionId } : this.deps.isReplyOnly ? { outcome: 'cancelled' } : await new Promise<RequestPermissionOutcome>((resolve) => {
      this.questions.set(id, resolve)
      signal.addEventListener('abort', () => resolve({ outcome: 'cancelled' }))
      this.changed()
    })
    this.questions.delete(id)
    if (!chosen && outcome.outcome === 'selected' && this.host === 'claude' && this.deps.coordinatorCurrent &&
        this.client === client && this.turn === turn && !signal.aborted && !turn.noContinuation &&
        options.some(o => o.optionId === outcome.optionId && o.kind !== 'reject_once' && o.kind !== 'reject_always')) {
      turn.approvedMode = PLAN_APPROVALS.get(outcome.optionId)
      if (!this.coordinatorChoices?.has('mode') && this.options_.some(o => o.category === 'mode' && o.currentValue === 'plan')) {
        this.chooseForCoordinator('mode', 'plan')
      }
    }
    this.transcript.answerPermission(id, outcome.outcome === 'selected' ? outcome.optionId : null)
    this.changed()
    return outcome
  }

  /** The AI ended its turn: it has read what was said in it. */
  private markRead(draft: ChatDraft): void {
    for (const each of [draft, ...this.turn.injected]) this.record(each, { evidence: 'received' })
  }

  private holdInjected(): void {
    for (const draft of this.turn.injected.splice(0).reverse()) {
      if (this.entry(draft)?.view.evidence === 'received') continue
      this.queue_ = [{ ...draft, shown: true, isHeld: true, deliveryWarning: deliveryWarning() }, ...this.queue_]
    }
  }

  private interruptDelivery(): void {
    this.holdInjected()
    if (!this.unsent || this.unsent !== this.given) return
    if (this.entry(this.unsent)?.isWord && this.isAnswering) this.record(this.unsent, { evidence: 'received' })
    if (this.entry(this.unsent)?.view.evidence === 'received') this.unsent = null
    else {
      this.signInHold = { draft: this.unsent, delivery: true }
      this.deferShown(this.unsent, true)
    }
  }

  private agentGone(client: AcpClient, error: AcpExitError): void {
    if (this.client !== client) return
    const { kind } = this.phase_
    // While opening, `open` hears of it and looks for what is missing.
    if (kind === 'opening' || kind === 'signIn') return
    // A message that reached the agent is not sent again: going on asks it to continue instead.
    this.wasCutOff = kind === 'working' && !!this.unsent && this.unsent === this.given && !this.turn.noContinuation && !this.turn.stopped
    // It ended before it had stopped: what was sent meanwhile waits like the rest.
    if (kind === 'working' && this.turn.stopped) this.stopRequests()
    if (kind === 'working') this.interruptDelivery()
    this.finishReply()
    this.leaveClient()
    this.transcript.failOpenTools(true)
    this.setPhase({ kind: 'interrupted', message: error.message })
  }

  private leaveClient(): void {
    delete this.turn.approvedMode
    this.modeForTask = undefined
    if (this.handing.size) {
      this.queue_ = this.queue_.map(draft => this.handing.get(draft.id) === 'pending'
        ? { ...draft, isHeld: true, deliveryWarning: deliveryWarning() } : draft)
      this.handing.clear()
    }
    this.generation += 1
    // An interrupted or unsuccessful confirmation still owes the user's Manual restriction.
    if (this.manualRefusal === 'checking') this.openingMode = { value: 'default', explicit: true }
    this.manualRefusal = undefined
    this.settingReports.clear()
    this.needsModeCheck = false
    this.restoringMode = undefined
    const { client } = this
    const fullAccess = getAcpAgent(this.host).modes?.['skip-permissions']
    const initialMode = this.isBlank && !this.turn.stopped && !this.signInHold?.delivery && this.deps.settings?.mode === fullAccess
    if (client && this.sessionId && !initialMode && !this.deps.isReplyOnly && fullAccess && this.wantedSettings.mode === fullAccess) {
      delete this.wantedSettings.mode
    }
    this.client = null
    this.commands_ = null
    this.commandSession = undefined
    // A live write (including one on the sign-in card) may have applied without a reply.
    // Only a pending restriction can be checked again on the next connection.
    // A refusal settles only its own write. An earlier permission change may still be in flight.
    const pick = this.changingMode
    const checkingPlan = pick?.beforePlan && !this.openingMode
    const unresolved = pick?.outcome === 'refused' && !checkingPlan ? [...this.pendingModeWrites].at(-1) : pick
    this.pendingModeWrites.clear()
    if (!this.ended && unresolved && this.openingMode !== unresolved && !this.openingMode?.explicit) {
      this.requireModeSelection()
    }
    if (this.changingMode || this.changingModel) {
      this.changingModel = false
      this.changingMode = undefined
      this.holdQueue()
    }
    if (client && this.openingMode?.explicit && !this.awaitingRestriction()) {
      // Authentication can replace the connection before this choice was ever sent.
      if (this.openingMode.requested) this.requireModeSelection()
      else this.openingMode = { value: this.openingMode.value, explicit: true }
    } else if (client && !this.deps.isReplyOnly) {
      // A new connection must confirm the restriction even if the old one already did.
      const value = [this.openingMode?.value, this.wantedSettings.mode].find((mode) => mode && this.canRetryMode(mode))
      const explicit = this.openingMode?.explicit && this.openingMode.value === value && !this.openingMode.result
      this.openingMode = value ? { value, explicit } : undefined
    }
    // Drop stale retries before the offline picker can record a fresh choice.
    if (this.deps.coordinatorCurrent && (client || this.phase_.kind === 'opening') &&
        (this.modeUnconfirmed || this.coordinatorChoices?.get('mode')?.used ||
          (fullAccess && this.openingMode?.value === fullAccess))) this.requireModeSelection()
    client?.stop()
  }

  private place(draft: Tracked): void {
    const id = this.transcript.add({ kind: 'user', text: draft.text, attachments: draft.attachments })
    const { [messageKey]: message }: Tracked = draft
    if (message) this.lines.set(message, id)
  }

  /** Its line is there already, from what was kept of the chat. One that was answered is of another message with the same words. */
  private findLine(draft: Tracked): void {
    const { [messageKey]: message }: Tracked = draft
    if (!message || this.lines.has(message)) return
    const taken = new Set(this.lines.values())
    for (let i = this.items.length - 1; i >= 0 && this.items[i].kind !== 'reply' && this.items[i].kind !== 'tool'; i--) {
      const item = this.items[i]
      if (item.kind === 'user' && item.text === draft.text && !taken.has(item.id)) return void this.lines.set(message, item.id)
    }
  }

  /** The lines of what the permission held back. It is listed as not sent, and drawn among what was said it would look as if it was. */
  get unsentLines(): ReadonlySet<number> {
    return new Set(this.queue.flatMap((draft) => {
      const entry = this.entry(draft)
      const line = entry && this.lines.get(entry.view.message)
      if (!entry || line === undefined) return []
      // What a schedule asked is what the chat is about. The list has no pictures or files, but for a chat with a Bot.
      return (entry.isWord && !(draft.deliveryWarning && entry.isTask)) || (this.heldBack.has(entry.view.message) && draft.isHeld && !draft.deliveryWarning && !draft.attachments.length) ? [line] : []
    }))
  }

  /** Made ready for its AI, by nobody else. */
  private mayGo(draft: ChatDraft, isAgain = false): boolean {
    const entry = this.entry(draft)
    if (!entry?.isWord) return true
    this.toldWords.delete(entry.view.message)
    return this.deps.words?.prepare(entry.view.id, isAgain) !== false
  }

  /** Nothing may come between this and its AI getting it. */
  private isKeptAsGiven(draft: ChatDraft): boolean {
    const entry = this.entry(draft)
    if (!entry?.isWord) return true
    if (this.deps.words?.hand(entry.view.id) === false) return false
    this.logWord(draft)
    return true
  }

  /** It got there, may have, or is taken back: that it was not sent is said no more once this holds for all of them. */
  private release(message: symbol | undefined): void {
    if (message) this.heldBack.delete(message)
    if (this.heldBack.size) return
    this.transcript.remove(this.heldNotice)
    this.heldNotice = undefined
  }

  private showQueued(draft: QueuedDraft): void {
    if (!draft.shown) this.show(draft)
    else if (draft.transferred && !this.entry(draft)?.isWord) this.deps.onEvent?.({ kind: 'user-text', text: draft.text })
  }

  private logWord(draft: ChatDraft): void {
    const message = this.entry(draft)?.view.message
    if (!message || this.logged.has(message)) return
    this.logged.add(message)
    this.deps.onEvent?.({ kind: 'user-text', text: draft.text })
  }

  private show(draft: ChatDraft): void {
    const entry = this.entry(draft)
    if (entry) this.said.add(entry.view.message)
    this.place(draft)
    if (!entry?.isWord) this.deps.onEvent?.({ kind: 'user-text', text: draft.text, ...(this.isOwnRequest(draft) ? { request: true } : {}) })
    this.changed()
  }

  private addNotice(notice: ChatNotice): void {
    this.transcript.add({ kind: 'notice', tone: 'info', text: this.deps.noticeText(notice) })
    this.changed()
  }

  private addError(error: unknown): void {
    const text = messageOf(error)
    this.transcript.add({ kind: 'notice', tone: 'error', text })
    this.deps.onEvent?.({ kind: 'stderr', text })
    this.changed()
  }

  private setPhase(phase: ChatPhase): void {
    if (phase.kind !== 'working') delete this.turn.approvedMode
    if (this.phase_.kind === 'working' && phase.kind !== 'working') this.transcript.markFinalReply()
    this.phase_ = phase
    this.changed()
  }

  /** This device says of each that waits what is said of it here. */
  private settleWords(): void {
    const { words } = this.deps
    for (const draft of words ? this.queue_ : []) {
      const entry = this.entry(draft)
      const now = draft.deliveryWarning ? 'unconfirmed' : draft.isHeld ? 'waiting' : 'queued'
      if (!entry?.isWord || this.handing.has(draft.id) || this.toldWords.get(entry.view.message) === now) continue
      this.toldWords.set(entry.view.message, now)
      words?.settle(entry.view.id, now)
    }
  }

  private changed(): void {
    this.settleWords()
    for (const listener of [...this.listeners]) listener()
  }
}

function isNoSuchSession(error: unknown): boolean {
  return (error instanceof AcpRequestError && error.code === NO_SUCH_SESSION) || NOT_FOUND.test(messageOf(error))
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The conversation as the process of a run. It ends only when it is told to:
 * an agent that stops by itself can be started again in the same run.
 */
export function runHandle(conversation: ChatConversation, onExit: (outcome: AiRunExitOutcome) => void): AiRunProcessHandle {
  const stop = (): void => {
    if (conversation.phase.kind === 'ended') return
    conversation.end()
    onExit({ status: 'stopped', exitCode: null, signal: null })
  }
  return { stop, forceKill: stop }
}
