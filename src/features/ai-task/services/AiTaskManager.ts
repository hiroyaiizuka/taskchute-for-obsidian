/**
 * AI Task - run orchestrator
 *
 * Coordinates one AI run per task note: reads the read-only `ai_task_*`
 * frontmatter and the `## Prompt` section, resolves the CLI binary and cwd,
 * dispatches the child process, buffers stream events with a bounded
 * head + tail cap, and persists a run log note when the run ends. Terminal
 * runs prefer the pane-registered snapshot provider (live xterm buffer) as
 * the transcript source and fall back to the ANSI-stripped PTY transcript
 * file; the temp file is consumed (deleted) either way.
 * followUp() resumes a finished run's CLI session with a new prompt and
 * keeps appending to the same record, as a new turn: it has its own run id and
 * log note (see aiRunTurns.ts). Events no note has yet are also collected
 * separately (InternalRun.unlogged) and go into the next note. Log writes are
 * serialized per run (InternalRun.persistQueue) and followUp() waits for the
 * pending persist before mutating the record.
 *
 * Task-note frontmatter stays READ-ONLY here; the only vault write happens
 * inside AiTaskLogWriter at run end.
 *
 * startShellSession() additionally hosts plain login-shell terminal sessions
 * (host 'shell') through the same terminal infrastructure: they share the
 * run map, stop/dispose semantics (zombie guard included), and the terminal
 * data fan-out, but they belong to NO task note, are excluded from
 * getActiveRunForTask (no play/stop coupling, no row chip), and their exit
 * skips the log note AND the retention prune — only the PTY transcript temp
 * file is consumed before the closing 'persisted' notification.
 */

import { defaultChatSessionArgs } from '../acp/acpAgents'
import { getEnabledAiHosts } from '../config/enabledAgents'
import { advanceCodexModes, codexReplayPrefix, requestCodexRedraw } from './CodexTerminalReplay'
import { Notice, TFile, type App, type EventRef, type Vault } from 'obsidian'
import type { ThreadMarkStore } from '@/features/coordinator/threadMarks'
import { prepareThreadReopen } from '@/features/coordinator/threadReopen'
import { t } from '@/i18n'
import { allowPlayWithPastChats } from '../ui/chat/showAiChat'
import { VIEW_TYPE_AI_CHAT } from '@/types'
import { stableTimeoutSource } from '@/utils/stableTimer'
import { joinVaultPath } from '@/utils/vaultPath'
import type {
  Owner,
  BeforeFirst,
  KeptCopy,
  Recovery,
  Waiting,
  Row,
  AiResultEvent,
  AiRunMode,
  AiRunRecord,
  AiStreamEvent,
  AiTaskHost,
  AiTurnCliReport,
} from '../types'
import { botWords, botWordsWaiting, isHalfWritten, roomOfWordsIn, takeWordsBefore } from '@/features/bot/BotDrafts'
import { readBotWordsBefore, rowsLeftIn } from '@/features/bot/botWordsBefore'
import { botChatWords } from '@/features/bot/botChatWords'
import { bringHome } from '@/features/bot/unstartedBotChat'
import type { BotWord, BotWordOwner } from '@/features/bot/botWord'
import { waitForIndexed } from '@/features/goal/GoalLinks'
import { TaskIdManager, extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import { lateIds } from '@/services/observedRename'
import type { RunLedger } from '../ledger/RunLedger'
import type { RunState } from '../ledger/runLedgerFormat'
import { chatActivity } from '../chat/chatActivity'
import { buildAiRunEnv } from './AiRunEnv'
import { followUpCost, reportOfEndedTurn } from './aiRunTurnCost'
import {
  currentRunId,
  currentTurnStartedAt,
  entriesForLastEvents,
  eventOfCurrentTurn,
  eventsOfEarlierRelease,
  firstTurn,
  nextTurn,
  turnLogRecord,
  answeredEvents,
  messagesOf,
  unloggedEventsOfEarlierRelease,
} from './aiRunTurns'
import type { AcpSetupItem } from '../acp/acpSetup'
import { getAcpAgent } from '../acp/acpAgents'
import { AiAskError, answerOf, type AiAskOptions } from '../chat/askOnce'
import { deliveryWarning, joinDrafts, runHandle, type ChatConversation, type ChatConversationDeps, type ChatDraft, type WrittenWords } from '../chat/ChatConversation'
import { ChosenModes } from '../chat/ChosenModes'
import { PastChats, type PastRecord, type PastSession } from '../chat/PastChats'
import type { ChatItem } from '../chat/ChatTranscript'
import { readDraft, writeDraft } from '../chat/ChatDraftStore'
import { moveOrigin, threadKey, type ChatOrigin, type ChatThread, type PassedNote, type ChatThreadStore } from '../chat/ChatThreadStore'
import type { ChatRecorder } from '../chat/chatRecorder'
import { ChatOutputTurns, bound, finishedTurn, identified, learningClaims } from '../chat/ChatLearner'
import { chatName } from '../chat/chatName'
import { allowsEverything, chatLaunchSettings, type ChatChoice, type NextMode } from '../chat/chatLaunchSettings'
import type { FollowUpLogInfo } from './AiTaskLogWriter'
import { readAiTaskConfig } from './AiTaskFrontmatterReader'
import { getAiAgent } from '../agents'
import type { AgentSessionHistory, AgentSessionListItem } from '../sessions/AgentSessionHistory'
import { sessionArchiveKey } from '../sessions/SessionArchiveStore'
import type { AiModelCatalog } from '../models/AiModelCatalog'
import { extractPromptSection, type PromptHeadingInfo } from './PromptExtractor'
import { stripAnsiSequences } from './streams/AnsiStripper'
import { capEventText } from './streams/StreamJsonParser'
import { BROKER_PROTOCOL_VERSION } from './BrokerProof'
import { AI_TASK_MANAGER_API_VERSION } from './AiTaskManagerApi'
import type {
  AiDispatcher,
  AiGraceTimer,
  AiRunExitOutcome,
  AiRunProcessHandle,
} from './dispatchers/Dispatcher'
import type { AiTerminalDispatcher, TerminalRunHandle } from './dispatchers/TerminalDispatcher'
import type {
  WorkspaceDirectoryListing,
  WorkspaceFileDocument,
  WorkspaceFileService,
  WorkspaceFileVersion,
} from './WorkspaceFileService'
import type { AiBinaryResolution } from './BinaryLocator'
import type { RecipeContextSnapshot } from '@/features/recipe/services/RecipeDelegationContextBuilder'
import { buildRecipeDelegationPrompt } from '@/features/recipe/services/RecipeDelegationContextBuilder'
import { buildGoalPathBlock, buildProjectInstructionsBlock, buildProjectMemoryBlock, composeAiTaskInitialPromptWithContext, type ProjectInstructionsForPrompt } from './AiTaskInitialPrompt'
import { assertAiRunLaunchSize } from './AiRunLaunchSizeGuard'
import {
  AiPickCancelledError, pickedLaunch, pickedTaskConfig, supportsPickedEffort, type AiLaunchChoice, type AiSessionLaunchChoice,
} from '../config/aiLaunchChoice'
import { DEFAULT_AI_EXEC_MODE, resolveAiTaskRunArgs } from '../config/AiTaskArgsCodec'
import { folderKey, resolveTaskFolder, type RunFolder } from './AiFolderConsent'
import { holdsTask, type TaskRunOwner } from './taskRunOwner'
import {
  terminalConnectionLostNotice,
  terminalFailureNotice,
  terminalInputDroppedNotice,
  terminalInterruptedNotice,
} from './TerminalNotices'
import {
  AI_RUN_SESSION_SAVE_IDLE_DELAY_MS,
  type AiRunSessionSnapshot,
  type Receipt,
  type LocalUser,
  AiRunSessionStateStore,
  copyKey,
  wasActiveBeforeRestore,
} from './AiRunSessionStateStore'
import type { ShellForegroundProbe } from './terminal-title/ShellForegroundProbe'
import { ShellForegroundMonitor } from './terminal-title/ShellForegroundMonitor'
import { ShellTitleTracker } from './terminal-title/ShellTitleTracker'
import type { ShellForegroundSample } from './terminal-title/foregroundSnapshot'
import { CLI_ENDED_AT, CLI_EXIT_FILE_ENV, CLI_EXIT_MARKER, parseCliExit } from './cliExit'

/** Events kept verbatim at the start of a run before elision kicks in */
export const AI_RUN_EVENT_HEAD_LIMIT = 200
/** Most recent events kept verbatim once the buffer overflows */
export const AI_RUN_EVENT_TAIL_LIMIT = 2000
/** Delay between dispose()'s SIGTERM sweep and the SIGKILL escalation */
export const DISPOSE_FORCE_KILL_MS = 1500
/** How long restartTerminals() waits past the force kill for terminals to end. */
const RESTART_EXIT_LIMIT_MS = 5000
/**
 * Ring-buffer cap (utf16 code units) for a terminal run's replay buffer.
 * Late subscribers (a re-rendered pane) get this much recent output replayed
 * so the screen can be restored.
 */
export const TERMINAL_DATA_BUFFER_LIMIT = 200 * 1024
/** PTY size used when the caller provides no pane-derived dimensions */
export const DEFAULT_TERMINAL_ROWS = 24
export const DEFAULT_TERMINAL_COLS = 80
/**
 * Body written to the run log note when the PTY transcript temp file could
 * not be read at run end (deleted by the OS, permissions, disk error): the
 * note is still created so the run leaves a traceable record.
 */
export const TERMINAL_TRANSCRIPT_UNAVAILABLE_PLACEHOLDER =
  '(The terminal transcript could not be read; the session output was not captured.)'
/**
 * Raw PTY fallback bytes can contain dense redraw/control traffic. The vault
 * log keeps at most 512KiB downstream, so bound the expensive ANSI projection
 * to a 1MiB tail and avoid a transient multi-million-cell renderer array.
 */
export const TERMINAL_TRANSCRIPT_STRIP_INPUT_LIMIT = 1024 * 1024
const TERMINAL_TRANSCRIPT_STRIP_TRUNCATED_MARKER =
  '[transcript projection truncated: showing the final terminal output]'
/**
 * A broken/unmounted adapter must not block the run's persist queue forever.
 * The production xterm adapter has its own shorter write-drain deadline; this
 * manager-level boundary also protects custom/test providers and guarantees
 * transcript cleanup plus the terminal `persisted` notification.
 */
export const TERMINAL_SNAPSHOT_PROVIDER_TIMEOUT_MS = 2500

export const INTERRUPTED_RUN_ERROR_MESSAGE =
  'This run was interrupted by an Obsidian reload or restart. The previous terminal process cannot be reattached.'

/**
 * Arguments a plain shell session passes to the user's login shell
 * ($SHELL): an interactive login shell. Verified on-device: `$SHELL -i -l`
 * stays interactive under the script(1) PTY wrapper (prompt renders, typed
 * commands echo, transcript records) and dies cleanly on a process-group
 * SIGTERM. Mirrors the reference app's interactive spawn, minus its
 * zsh-only `-o NO_PROMPT_CR` option ($SHELL may be bash).
 */
export const SHELL_SESSION_ARGS: readonly string[] = ['-i', '-l']

/** Fallback display name when the caller provides no localized label */
const DEFAULT_SHELL_SESSION_NAME = 'Terminal'

const ACTIVE_STATUSES: ReadonlySet<AiRunRecord['status']> = new Set([
  'starting',
  'running',
  'stopping',
])

export class AiRunAlreadyActiveError extends Error {
  readonly taskPath: string

  /**
   * By name: the manager outlives a reload of the plugin, and then throws the
   * class of the bundle it came from.
   */
  static [Symbol.hasInstance](value: unknown): boolean {
    return value instanceof Error && value.name === 'AiRunAlreadyActiveError'
  }

  /** `byAnotherNote`: the active AI belongs to a different note with the same taskId. */
  constructor(taskPath: string, readonly byAnotherNote = false) {
    super(`An AI run is already active for ${taskPath}`)
    this.name = 'AiRunAlreadyActiveError'
    this.taskPath = taskPath
  }
}

export class AiTaskManagerDisposedError extends Error {
  constructor() {
    super('AiTaskManager has been disposed')
    this.name = 'AiTaskManagerDisposedError'
  }
}

export class AiTaskNotConfiguredError extends Error {
  readonly taskPath: string

  constructor(taskPath: string) {
    super(`${taskPath} is not configured as an AI task (ai_task: true)`)
    this.name = 'AiTaskNotConfiguredError'
    this.taskPath = taskPath
  }
}

export class AiPromptNotFoundError extends Error {
  readonly taskPath: string

  constructor(taskPath: string) {
    super(`${taskPath} has no "## Prompt" section`)
    this.name = 'AiPromptNotFoundError'
    this.taskPath = taskPath
  }
}

/** The run's working folder (or its trust) is not approved on this device. */
export class AiWorkingFolderNotAllowedError extends Error {
  readonly taskPath: string
  readonly taskName: string
  readonly folder: string
  readonly trust: boolean

  constructor(prepared: Pick<PreparedAiRun, 'taskPath' | 'taskName'>, folder: string, trust: boolean) {
    super(`${prepared.taskPath}: the working folder is not allowed on this device`)
    this.name = 'AiWorkingFolderNotAllowedError'
    this.taskPath = prepared.taskPath
    this.taskName = prepared.taskName
    this.folder = folder
    this.trust = trust
  }
}

export class AiRunNotFoundError extends Error {
  readonly runId: string

  constructor(runId: string) {
    super(`No AI run found for id ${runId}`)
    this.name = 'AiRunNotFoundError'
    this.runId = runId
  }
}

export class AiSessionUnavailableError extends Error {
  readonly runId: string

  constructor(runId: string) {
    super(`AI run ${runId} has no session id to resume`)
    this.name = 'AiSessionUnavailableError'
    this.runId = runId
  }
}

export class AiTerminalFollowUpError extends Error {
  readonly runId: string

  constructor(runId: string) {
    super(
      `AI run ${runId} is a terminal session; follow-ups go through the terminal input`,
    )
    this.name = 'AiTerminalFollowUpError'
    this.runId = runId
  }
}

/**
 * Thrown by startShellSession when plain shell sessions cannot run here:
 * terminal capabilities are absent, the terminal hosts AI runs only
 * (Windows ConPTY), or the deps expose no shell path.
 */
export class AiShellUnavailableError extends Error {
  constructor() {
    super('Shell terminal sessions are not available on this platform')
    this.name = 'AiShellUnavailableError'
  }
}

interface AiTaskFileCacheLike {
  frontmatter?: Record<string, unknown>
  headings?: PromptHeadingInfo[]
}

export interface AiTaskManagerDeps {
  /** Past agent sessions on this device, for the session history (desktop only). */
  sessionHistory?: AgentSessionHistory
  /** The models each agent's CLI offers, for the model picker (desktop only). */
  modelCatalog?: AiModelCatalog
  app: {
    vault: {
      cachedRead(file: TFile): Promise<string>
      adapter?: unknown
      getAbstractFileByPath?(path: string): unknown
    } & Partial<Pick<Vault, 'on' | 'offref'>>
    workspace?: Pick<App['workspace'], 'getLeavesOfType'>
    metadataCache: {
      getFileCache(file: TFile): AiTaskFileCacheLike | null | undefined
    }
  }
  /** See isOwnedByTaskNote. Without it a renamed note no longer reaches its AI. */
  isOwnedByTaskNote?(owner: TaskRunOwner, taskPath: string): boolean
  /** The notes of the task folder. Without it no message can be tied to the note of a task. */
  listTaskNotes?(): readonly TFile[]
  dispatchers: Record<AiTaskHost, AiDispatcher>
  binaryLocator: {
    resolve(
      host: AiTaskHost,
      options?: { forceRefresh?: boolean },
    ): Promise<AiBinaryResolution>
    invalidateCache?(host?: AiTaskHost): void
  }
  logWriter: {
    /** Creates one note for the turn the record describes (see turnLogRecord). */
    writeRunLog(record: AiRunRecord, followUp?: FollowUpLogInfo): Promise<unknown>
    /** The note writeRunLog made for that turn, if any. Absent in earlier releases. */
    findRunLog?(record: AiRunRecord): Promise<string | null>
    /**
     * Terminal-session note path: creates one note from the ANSI-stripped
     * PTY transcript. Optional; when absent the manager falls back to
     * writeRunLog (metadata-only note, since terminal runs buffer no events).
     */
    writeTerminalRunLog?(record: AiRunRecord, transcript: string): Promise<unknown>
    pruneOldLogs(): Promise<void>
  }
  /** Makes the conversation of a run (or of the past session a pane shows). Absent: no run is a chat. */
  chat?: {
    createConversation(options: ChatConversationOptions): ChatConversation
    /** Where `ask` works: outside the vault, so that the history of its chats leaves it out. */
    quietFolder(): string
    checkSetup: ChatSetupCheck
    /** Signs in to the agent; resolves also when `signal` ends it. */
    signIn(host: AiTaskHost, signal: AbortSignal): Promise<void>
  }
  /** Runs it once notes can be written. Absent = at once. */
  whenVaultReady?(callback: () => void): void
  /**
   * Terminal-mode capabilities. When absent (or isSupported() is false,
   * e.g. Windows without a working ConPTY) every run is forced to headless.
   */
  terminal?: {
    dispatcher: AiTerminalDispatcher
    isSupported(): boolean
    /** Settles isSupported() (the Windows ConPTY probe). Never rejects. */
    ensureSupported?(): Promise<void>
    getUnavailableReason?(): string | undefined
    /** False where plain shell sessions cannot run. Absent = true. */
    shellSessionsSupported?: boolean
    windowsPty?: { backend: 'conpty'; buildNumber?: number }
    /** Gateway helper: unique transcript path in the OS temp directory */
    makeTempFilePath(prefix: string): string
    /** Gateway helper: consume the transcript file at run end */
    readAndDeleteFile(path: string): Promise<string>
    /**
     * The file a goal or project session's bootstrap writes its CLI's end
     * into (LEV-607, see cliExit). Absent: such a session ends with its shell.
     */
    cliExitFile?: {
      path(runId: string): string
      /** Makes it empty and owner-only; false when it cannot be made safely. */
      create(path: string): boolean
      read(path: string): Promise<string>
      remove(path: string): Promise<void>
    }
    /**
     * The user's login shell ($SHELL with a platform fallback). Required
     * only by startShellSession — optional so existing terminal-capability
     * fakes keep working; without it shell sessions are unavailable.
     */
    getShellPath?(): string
    /** Arguments for that shell. Absent = SHELL_SESSION_ARGS (an interactive login shell). */
    getShellArgs?(): readonly string[]
    /**
     * What runs in the foreground of a live shell session (by transcript
     * path), for its tab name. Absent where it cannot be told: the tab then
     * keeps the latest title a program set.
     */
    probeShellForeground?: ShellForegroundProbe
  }
  /** Desktop-only cwd browser used by the pane's lazy Files tree. */
  workspaceFiles?: Pick<WorkspaceFileService, 'listDirectory' | 'readFile' | 'writeFile'>
  /** Effective run mode from settings; consulted when startRun gets none */
  getRunMode?(): AiRunMode
  /**
   * Whether this device approved the run's working folder (and its trust),
   * asked right before every task run spawns (LEV-390). Absent = allowed.
   */
  isWorkingFolderAllowed?(run: RunFolder): boolean
  /** Device-local run workspace metadata + bounded terminal replay. */
  sessionState?: Pick<
    AiRunSessionStateStore,
    'load' | 'scheduleSave' | 'saveNow' | 'flush'
  > & Partial<Pick<AiRunSessionStateStore, 'copies' | 'renames' | 'readClosed' | 'writeClosed' | 'moveCopies' | 'matchesThread' | 'absentThread' | 'readBeforeFirst' | 'saveBeforeFirst' | 'changeBeforeFirst' | 'isTrialBeforeFirst' | 'matchesRun' | 'claimOutput' | 'canOfferRetry'>>
  /**
   * The AI instructions of the task's project (LEV-419), or null when the
   * task has no project or the project has none. `notePath` is vault-relative.
   */
  projectInstructionsProvider?: {
    getInstructions(
      taskFile: TFile,
      frontmatter: Record<string, unknown> | undefined,
    ): Promise<{ projectName: string; text: string; notePath: string } | null>
    /** What was learned in the project's earlier work (LEV-422). */
    getMemory?(
      taskFile: TFile,
      frontmatter: Record<string, unknown> | undefined,
    ): Promise<{ projectName: string; text: string; notePath: string } | null>
  }
  /**
   * The goal path of the task (LEV-425): its effective goal and the goals
   * above it, top-down. Null when goals are off or the task has no goal.
   * Note paths are vault-relative.
   */
  goalPathProvider?: {
    getGoalPath(
      taskFile: TFile,
      frontmatter: Record<string, unknown> | undefined,
    ): Promise<{
      entries: Array<{ name: string; purpose: string; successLine: string; notePath: string }>
    } | null>
  }
  /** The project of a task, or the goal it is of when it has none. */
  chatOriginProvider?: {
    getOrigin(taskFile: TFile, frontmatter: Record<string, unknown> | undefined): Pick<ChatOrigin, 'project' | 'goal'>
    /** What a chat of no task hands over of its project. */
    getInstructions(project: string): Promise<ProjectInstructionsForPrompt & { notePath: string } | null>
    getMemory?(project: string): Promise<ProjectInstructionsForPrompt & { notePath: string } | null>
    /** The goals the project serves, from the top. */
    getGoalPath?(project: string): Promise<ReadonlyArray<{ name: string; purpose: string; successLine: string; notePath: string }>>
    /** What a Bot is told before the first message of a chat with it. */
    getBotInstructions?(room: string, runId: string): Promise<string | undefined>
  }
  /** What the chats of this device were started from. */
  chatThreads?: ChatThreadStore
  threadMarks?: ThreadMarkStore
  /** Writes down a chat for the other devices of the vault. */
  recordChat?(conversation: ChatConversation, thread: () => ChatThread | undefined): Pick<ChatRecorder, 'look'> | undefined
  /** Optional Recipe v2 preflight. Disabled/missing recipes return null. */
  recipeContextProvider?: {
    getSnapshot(
      frontmatter: Record<string, unknown> | undefined,
    ): Promise<RecipeContextSnapshot | null>
  }
  /**
   * The run ledger other programs read (LEV-563). Called once, by the
   * constructor: a manager adopted from an earlier release never makes one.
   */
  createRunLedger?(): RunLedger | undefined
  /** Timer override for tests; production uses root-renderer stable timers */
  timer?: AiGraceTimer
  log?(level: 'warn' | 'error' | 'debug', ...args: unknown[]): void
}

/** Looks at everything `host` needs before it can chat; `onChange` hears of each step. */
export type ChatSetupCheck = (
  host: AiTaskHost,
  onChange: (items: readonly AcpSetupItem[]) => void,
) => Promise<readonly AcpSetupItem[]>

/** Without the messages at its end that wait in a row of their own: only there something can be done with them. */
function withoutWaiting(events: readonly AiStreamEvent[], texts: readonly string[]): AiStreamEvent[] {
  let end = events.length
  while (end > 0 && (events[end - 1].kind === 'user-text' || events[end - 1].kind === 'stderr')) end -= 1
  const waits = (said: string): boolean => texts.some((text) =>
    `\n${text}\n`.includes(`\n${said}\n`) || (said.endsWith('…') && text.startsWith(said.slice(0, -1))))
  return events.filter((event, at) => at < end || event.kind !== 'user-text' || event.request || !waits(event.text))
}

/** What a conversation is made from; the rest of its deps are the same for all. */
export type ChatConversationOptions = Pick<
  ChatConversationDeps,
  'host' | 'cwd' | 'env' | 'settings' | 'allowsEverything' | 'isReplyOnly' | 'isOnce' | 'instructions' | 'sessionId' | 'mode' | 'findMode' | 'chosenModes' | 'shown' | 'recheckShown' | 'onEvent' | 'onUsed' | 'onWaiting' | 'words' | 'coordinatorCurrent' | 'onUserPrompt'
>

/**
 * Discriminates onChange notifications: 'update' for status/event mutations,
 * 'persisted' fired exactly once per run exit AFTER the run's log persist
 * chain (note write + retention prune) has completed. Every exit path ends
 * with it — child-process exits AND dispatch failures where the child never
 * spawned (those persist a minimal failed-run note). UI that tears down a
 * run's terminal view (whose live buffer is the log-note transcript source)
 * must wait for 'persisted', never act on the final status 'update'.
 */
export type AiRunChangeType = 'update' | 'persisted'

export type AiRunChangeListener = (
  record: AiRunRecord,
  changeType: AiRunChangeType,
) => void

/** Per-run listener for raw terminal output chunks */
export type AiTerminalDataListener = (chunk: string) => void

/**
 * Returns the live xterm buffer of a terminal run as plain text, or
 * undefined when the pane holds no adapter for that run (pane unmounted,
 * tab never shown). Registered by the run pane; consumed once per terminal
 * run at exit as the preferred transcript source.
 */
export type AiTerminalSnapshotProvider = (
  runId: string,
) => string | undefined | Promise<string | undefined>

export interface AiRunStartOptions {
  /** Overrides the settings-provided run mode for this run */
  mode?: AiRunMode
  /**
   * Whether a note asking for skip-permissions gets it (this device allowed
   * it, LEV-386). Otherwise, and by default, the run uses auto mode.
   */
  allowSkipPermissions?: boolean
  /** Task instance the run was started from (row chip scoping) */
  instanceId?: string
  /** PTY size derived from the pane; defaults apply when omitted */
  rows?: number
  cols?: number
}

// Retained managers can acquire new methods without running the constructor.
// Key guards by the original frozen request so concurrent picks stay independent.
const pickedLaunches = new WeakMap<PreparedAiRun, { check: () => void; resumeArgs: string[]; holdsRequest?: boolean }>()

interface InitialPick {
  check: () => void
  extraArgs: string[]
}

export type AiPreparedRunStartOptions = Omit<
  AiRunStartOptions,
  'mode' | 'allowSkipPermissions'
> & {
  /** The original timer kept running while Obsidian was closed. */
  recoveringTimer?: boolean
}

/**
 * Fully validated, immutable input produced before TaskChute changes a task
 * to Running. No vault read or binary lookup remains after this point.
 */
export interface PreparedAiRun {
  readonly taskPath: string
  readonly taskId?: string
  readonly taskName: string
  readonly host: AiTaskHost
  readonly mode: AiRunMode
  readonly prompt: string
  readonly cwd?: string
  readonly extraArgs: readonly string[]
  /** Note arguments the task modal cannot write, left out (LEV-386). */
  readonly ignoredArgs?: readonly string[]
  /** The note asked for skip-permissions; the run uses auto mode. */
  readonly skipPermissionsDowngraded?: boolean
  /** The run trusts the working folder's own settings (LEV-390). */
  readonly trustFolder?: boolean
  /** The working folder is the vault itself (LEV-390). */
  readonly cwdIsVault?: boolean
  readonly binaryPath: string
  readonly binaryArgsPrefix?: readonly string[]
  readonly binaryEnvPatch?: Readonly<Record<string, string | undefined>>
  readonly terminalCommand?: AiTaskHost
  readonly recipeSnapshot: RecipeContextSnapshot | null
  /** The past conversation a chat goes on with. */
  readonly resumeSessionId?: string
  /**
   * A goal or project session (LEV-607): the plugin chose its prompt and
   * folder, so no working-folder consent applies, as for the sessions before.
   */
  readonly session?: true
  /** The notes the run was started from (LEV-434). */
  readonly origin?: ChatOrigin
  /** What the first prompt carried besides the task request (LEV-425). */
  readonly promptContext?: {
    readonly goalNotes: readonly string[]
    readonly instructionsNote?: string
    readonly chars: number
    readonly truncated: boolean
  }
}

/**
 * Short-lived, manager-wide ownership marker for the gap between
 * prepareRun() and startPreparedRun().
 *
 * TaskChute may reload/rematerialize its rows while moving a just-started
 * timer from a past date to today. Keeping this reservation in the shared
 * manager prevents every mounted view from mistaking that timer for an
 * orphan before the prepared process is dispatched.
 */
export interface AiTaskStartReservation extends TaskRunOwner {
  readonly reservationId: symbol
}

/** A past agent session to resume (see resumeAgentSession). */
export interface AiSessionResumeOptions {
  host: AiTaskHost
  sessionId: string
  /** The folder the session ran in; it resumes there. */
  cwd: string
  /** The tab's name. */
  name: string
  /** The permission it goes on in, as it was shown. */
  mode?: NextMode
  /** The one it was in before, for a chat that shows none until it is connected, as the one of a task. */
  before?: NextMode
  cols?: number
  rows?: number
  /**
   * Top-level AI run whose tab set the session joins, as a + terminal does
   * (AiShellSessionOptions.parentRunId). Dropped when that run is gone by
   * the time the session starts.
   */
  parentRunId?: string
}

/**
 * A new agent session that belongs to no task (see startAgentSession): the
 * CLI starts in a terminal with a first prompt, like a task run, but with no
 * task note, log or timer. The goal tree's AI sessions are these.
 */
export interface AiAgentSessionOptions {
  host: AiTaskHost
  /** The folder the agent runs in. */
  cwd: string
  /** The tab's name. */
  name: string
  /** The first message; empty opens the CLI's prompt. */
  prompt: string
  /** Arguments before the prompt, e.g. ['--permission-mode', 'manual']. */
  extraArgs?: readonly string[]
  /** The project note the chat is about; its AI instructions go along with the first message. */
  project?: string
  /** The folder of the Bot the chat is with; what it knows goes along with the first message. */
  bot?: string
  /** A schedule opens it, and sends its own first message once it is open: until then it is not an empty chat to write in. */
  isScheduled?: boolean
  cols?: number
  rows?: number
}

export interface AiShellSessionOptions {
  terminalBotId?: string
  /** PTY size derived from the pane panel; defaults apply when omitted */
  cols?: number
  rows?: number
  /** Localized display name (e.g. "ターミナル"); defaults to 'Terminal' */
  name?: string
  /** Inherit the owning AI task's resolved workspace instead of Vault root. */
  cwd?: string
  /** Owning top-level AI run; its closure also closes this internal shell. */
  parentRunId?: string
}

interface InternalRun {
  record: AiRunRecord
  /** The shell a + / split session runs (its own title is not a program's). */
  shellPath?: string
  handle: AiRunProcessHandle | null
  /** The conversation of a chat run; also of one that is over, for reading it. */
  chat?: ChatConversation
  coordinatorProject?: TFile
  resumedChat?: boolean
  /** It goes on with the timer of its task, which kept running while Obsidian was closed. */
  hasOwnTimer?: boolean
  /** Set alongside handle for terminal runs; carries the write() capability */
  terminalHandle: TerminalRunHandle | null
  /**
   * The dispatcher terminalHandle came from. Its broker client outlives the
   * plugin instance that made it, and keeps serving this run after the
   * runtime is handed to the next instance (setTerminalRendererLeaseToken).
   */
  terminalDispatcher?: AiTerminalDispatcher
  exited: boolean
  /** The CLI could not be started, and is looked for again: no process runs. */
  relaunching?: boolean
  /**
   * Bounded ring buffer of raw terminal output (terminal runs only): whole
   * chunks are evicted from the front once the total exceeds
   * TERMINAL_DATA_BUFFER_LIMIT, and the buffer is replayed to late
   * subscribers so a re-rendered pane can restore the screen.
   */
  terminalData: { chunks: string[]; totalLength: number; codexModes?: string } | null
  redraw?: ReturnType<typeof requestCodexRedraw>
  terminalListeners: Set<AiTerminalDataListener>
  /** Working directory captured at start, reused by follow-up dispatches */
  cwd?: string
  /** Extra CLI args captured at start, reused by follow-up dispatches */
  extraArgs: string[]
  /**
   * Conversation mode: the events no log note has yet. The current turn, and
   * the turns before it that were cut off or whose note could not be written;
   * they go into the next note.
   */
  unlogged: BoundedEventBuffer
  /** A restored conversation: a note may hold `unlogged` without us knowing. */
  mayHaveUnknownNote: boolean
  /** The CLI's latest result in the current turn. */
  cliResult?: AiResultEvent
  /** What it reported in the turn before. */
  previousCliReport?: AiTurnCliReport
  /**
   * Per-run persistence chain. Every exit appends its log write here, and
   * followUp() awaits it before mutating the record, so what the note holds
   * is out of `unlogged`, and the note is known, before the next turn starts.
   */
  persistQueue: Promise<void>
  /** Temp transcript paths already claimed for exactly-once consumption. */
  consumedTranscriptPaths: Set<string>
  /** An endsWithProcess run's CLI exit file, until its CLI's end is read (LEV-607). */
  cliExitFile?: string
  /** The CLI can finish saving its note before the shell exits. */
  cliLogSaved?: boolean
  /** The end of the output seen last, for a marker split across two chunks. */
  cliMarkerTail?: string
  /**
   * True only after the current exit's log/transcript persist chain completed.
   * A final status is published before persistence starts, so UI reclamation
   * must consult this flag instead of inferring completion from the status.
   */
  exitPersisted: boolean
  /** Where the note is now, when it was renamed after the run ended. */
  movedTo?: string
}

/** Mutable event buffer bounded by the shared head + tail cap */
interface BoundedEventBuffer {
  events: AiStreamEvent[]
  omittedCount: number
}

/** A run without a process. */
function finishedRun(record: AiRunRecord, extraArgs: readonly string[]): InternalRun {
  return {
    record,
    handle: null,
    terminalHandle: null,
    exited: true,
    terminalData: null,
    terminalListeners: new Set(),
    cwd: record.cwd,
    extraArgs: [...extraArgs],
    unlogged: bufferOf([]),
    mayHaveUnknownNote: false,
    persistQueue: Promise.resolve(),
    consumedTranscriptPaths: new Set(),
    exitPersisted: true,
  }
}

function bufferOf(events: readonly AiStreamEvent[]): BoundedEventBuffer {
  return { events: [...events], omittedCount: 0 }
}

/** How many entries at the end of the record's events are the unlogged ones. */
function countUnloggedEvents({ record, unlogged }: InternalRun): number {
  const { events, omittedCount } = unlogged
  const total = omittedCount === 0 ? events.length : events.length - 1 + omittedCount
  return entriesForLastEvents(total, record.omittedEventCount ?? 0, AI_RUN_EVENT_TAIL_LIMIT)
}

/**
 * Bounded append shared by the record buffer and the unlogged events: the
 * first AI_RUN_EVENT_HEAD_LIMIT events and the last
 * AI_RUN_EVENT_TAIL_LIMIT events are kept verbatim; everything in between is
 * represented by a single elision marker event.
 */
function appendBoundedEvent(buffer: BoundedEventBuffer, event: AiStreamEvent): void {
  const events = buffer.events
  const capacity = AI_RUN_EVENT_HEAD_LIMIT + AI_RUN_EVENT_TAIL_LIMIT

  if (buffer.omittedCount === 0) {
    if (events.length < capacity) {
      events.push(event)
      return
    }
    // First overflow: replace the oldest tail event with the marker.
    buffer.omittedCount = 1
    events.splice(AI_RUN_EVENT_HEAD_LIMIT, 1, {
      kind: 'elision',
      omittedCount: 1,
    })
    events.push(event)
    return
  }

  buffer.omittedCount += 1
  events[AI_RUN_EVENT_HEAD_LIMIT] = {
    kind: 'elision',
    omittedCount: buffer.omittedCount,
  }
  events.splice(AI_RUN_EVENT_HEAD_LIMIT + 1, 1)
  events.push(event)
}

function createDefaultTimer(): AiGraceTimer {
  return stableTimeoutSource
}

/** Drop what a shell session's tab said about the program running in it. */
function clearShellTerminalName(record: AiRunRecord, titles: ShellTitleTracker): void {
  titles.forget(record.id)
  delete record.terminalTitle
  delete record.terminalLabel
}

export function normalizeBinaryResolution(resolution: AiBinaryResolution): {
  binaryPath: string
  binaryArgsPrefix?: string[]
  binaryEnvPatch?: Readonly<Record<string, string | undefined>>
  terminalCommand?: AiTaskHost
} {
  if (typeof resolution === 'string') return { binaryPath: resolution }
  if ('executable' in resolution) {
    return {
      binaryPath: resolution.executable,
      binaryArgsPrefix:
        resolution.argvPrefix.length > 0 ? [...resolution.argvPrefix] : undefined,
      binaryEnvPatch:
        Object.keys(resolution.envPatch).length > 0
          ? { ...resolution.envPatch }
          : undefined,
      terminalCommand: resolution.terminalCommand,
    }
  }
  return {
    binaryPath: resolution.binaryPath,
    binaryArgsPrefix:
      resolution.argsPrefix.length > 0 ? [...resolution.argsPrefix] : undefined,
  }
}

interface NormalizedBinaryLaunch {
  binaryPath: string
  binaryArgsPrefix?: string[]
  binaryEnvPatch?: Readonly<Record<string, string | undefined>>
  terminalCommand?: AiTaskHost
}

function isRecoverableLaunchOutcome(outcome: AiRunExitOutcome): boolean {
  const code = outcome.launchError?.code?.toUpperCase()
  return (
    code === 'ENOENT' ||
    code === 'EACCES' ||
    code === 'EPERM' ||
    code === 'ERROR_FILE_NOT_FOUND' ||
    code === 'ERROR_PATH_NOT_FOUND' ||
    code === 'ERROR_ACCESS_DENIED'
  )
}

function toLaunchFailureOutcome(error: unknown): AiRunExitOutcome {
  const message = error instanceof Error ? error.message : String(error)
  const code =
    error !== null &&
    typeof error === 'object' &&
    typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : undefined
  return {
    status: 'failed',
    exitCode: null,
    signal: null,
    errorMessage: message,
    launchError: { ...(code === undefined ? {} : { code }), message },
  }
}

function ledgerStateOf(record: AiRunRecord, chat?: ChatConversation): RunState {
  const { taskId, mode, status, endedAt } = record
  return {
    runId: currentRunId(record),
    taskId,
    mode,
    status,
    startedAt: currentTurnStartedAt(record),
    endedAt,
    // The CLI of a chat can be started again within the run: its end says nothing.
    ...(mode === 'chat'
      // Until it is running, its conversation is not opened yet and looks idle.
      ? { activity: chat && status !== 'starting' ? chatActivity(chat) : undefined }
      : { endsWithProcess: record.endsWithProcess, cliEndedAt: record[CLI_ENDED_AT] }),
  }
}

function isStoppingRun(record: AiRunRecord): boolean {
  return record.status === 'stopping'
}

type NoteOnDisk = { notePath: string } | null | undefined

function passedNotes(goals: readonly { notePath: string }[], instructions: NoteOnDisk, memory: NoteOnDisk): PassedNote[] | undefined {
  const notes = [
    ...goals.map(({ notePath }): PassedNote => ({ kind: 'goal', path: notePath })),
    ...(instructions ? [{ kind: 'instructions' as const, path: instructions.notePath }] : []),
    ...(memory ? [{ kind: 'memory' as const, path: memory.notePath }] : []),
  ]
  return notes.length > 0 ? notes : undefined
}

function notesOf(draft?: ChatDraft): Pick<Row, 'notes'> {
  const notes = draft?.attachments.flatMap(each => each.kind === 'note' ? [each] : [])
  return notes?.length ? { notes } : {}
}
/** In a copy without a number a message that may have arrived is told by `unconfirmed`: nothing there was handed over yet. `stopped` tells what was left by ■. */
const withNumber = ({ unconfirmed, stopped, ...row }: Recovery['rows'][number]): Recovery['rows'][number] => ({ ...row, ...(stopped ? { intent: 'stopped' } : {}), ...(unconfirmed ? { evidence: 'unknown' } : {}) })
/** A copy as it is once what it is of was renamed. */
const movedCopy = <T extends Pick<Recovery, 'owner' | 'rows'>>(copy: T, from: string, to: string): T => {
  const moved = (path: string) => (path === from ? to : path.startsWith(`${from}/`) ? to + path.slice(from.length) : path)
  return { ...copy,
    owner: { ...copy.owner, taskPath: copy.owner.taskPath && moved(copy.owner.taskPath), project: copy.owner.project && moved(copy.owner.project) },
    rows: copy.rows.map(row => row.notes ? { ...row, notes: row.notes.map(note => ({ ...note, path: moved(note.path) })) } : row) }
}
/** What stands for a copy that is gone, so that an older one does not come back in its place. */
const goneOf = ({ runId, sessionId }: { runId: string; sessionId?: string }, revision: number) => ({ runId, sessionId, revision })
const rowOfWritten = (draft: ChatDraft & { id: string }, taskPath?: string): Row & { hasImage: boolean } => ({ id: draft.id, attempt: 1, evidence: 'notDelivered', intent: 'closed',
  text: draft.text, hasImage: draft.attachments.some(({ kind }) => kind === 'image'), ...notesOf(draft), ...(taskPath ? { taskPrompt: false } : {}) })

export class AiTaskManager {
  /**
   * Read by the runtime lease on plugin hot reload. A retained manager from a
   * bundle that does not speak this protocol is not adopted (LEV-391).
   */
  readonly terminalBrokerProtocol = BROKER_PROTOCOL_VERSION
  /** See AiTaskManagerApi: an older one is not adopted across an update. */
  readonly runtimeApiVersion = AI_TASK_MANAGER_API_VERSION
  private readonly runs = new Map<string, InternalRun>()
  private readonly pendingStarts = new Map<string, TaskRunOwner>()
  private readonly preparedStartReservations =
    new Map<string, AiTaskStartReservation>()
  /**
   * Task paths whose stop request arrived while startRun()/followUp() was
   * still in its async window (before the run registered or dispatched).
   * The dispatching call honours and clears the flag right after the child
   * spawns, so the stop is never silently lost.
   */
  private readonly stopRequestedDuringStart = new Set<string>()
  /** Task paths whose next start talks the task through first, with how many requests hold each (requestBrainstormStart). */
  private readonly brainstormStarts = new Map<string, number>()
  private readonly listeners = new Set<AiRunChangeListener>()
  private readonly timer: AiGraceTimer
  private readonly terminalSnapshotProviders: Array<{
    provider: AiTerminalSnapshotProvider
  }> = []
  private disposed = false
  private disposeCompletion: Promise<void> | null = null
  /**
   * One renderer-transition cleanup shared by workspace quit/page lifecycle.
   * Persistent broker PTYs are deliberately excluded; headless/local handles
   * cannot be adopted by another renderer and must finish their SIGKILL
   * escalation before the current renderer is allowed to disappear.
   */
  private nonPersistentTransitionCleanup: Promise<void> | null = null
  private disposeError: Error | null = null
  /** The past conversation a pane shows. */
  private viewed: ChatConversation | null = null
  private readonly chosenModes = new ChosenModes({
    loadLocalStorage: (key) => (this.deps.app as Partial<App>).loadLocalStorage?.(key) as unknown,
    saveLocalStorage: (key, value) => (this.deps.app as Partial<App>).saveLocalStorage?.(key, value),
  })
  private readonly pastChats = new PastChats(
    () => this.deps.sessionHistory,
    ({ host, id }) => this.deps.chatThreads?.find(host, id)?.bot !== undefined,
    this.chosenModes,
  )
  /** See ask. */
  private readonly asking = new Set<ChatConversation>()
  /** True only after the first broker shutdown attempt was unconfirmed. */
  private disposeShutdownFailed = false
  /** Shares one explicit retry across concurrent quit/settings callers. */
  private disposeShutdownRetry: Promise<void> | null = null
  private runSequence = 0
  /** Tab names of shell sessions: their programs' titles and foregrounds. */
  private readonly shellTitles = new ShellTitleTracker(() => Date.now())
  private readonly shellForeground: ShellForegroundMonitor
  private readonly renameRef?: EventRef
  private readonly ledger?: RunLedger

  constructor(private deps: AiTaskManagerDeps) {
    this.timer = deps.timer ?? createDefaultTimer()
    this.ledger = deps.createRunLedger?.()
    this.shellForeground = new ShellForegroundMonitor({
      getProbe: () => this.deps.terminal?.probeShellForeground,
      timer: this.timer,
      now: () => Date.now(),
      onSample: (runId, sample, probeStartedAt) => {
        const internal = this.runs.get(runId)
        if (!internal || internal.exited) return
        // sample is null when the foreground could not be told this time.
        if (this.shellTitles.handleSample(internal.record, sample, probeStartedAt)) {
          this.notifyChange(internal.record)
        }
      },
      log: (level, ...args) => this.deps.log?.(level, ...args),
    })
    this.restoreSessionState()
    this.renameRef = deps.app.vault.on?.('rename', (file, oldPath) => this.followRename(oldPath, file.path))
  }

  /**
   * An AI starting or at work goes with its note, or the note's folder, and so
   * does one cut off, whose timer may go on. A run that has ended keeps the
   * name it ran under, and a follow-up of it takes the new one. A view hears
   * of the same rename, and looks for the AI of a timer only after every
   * listener has run.
   */
  private followRename(from: string, to: string): void {
    for (const active of this.selected.values()) active.revoke()
    const moved = (path: string) =>
      path === from ? to : path.startsWith(`${from}/`) ? to + path.slice(from.length) : path
    for (const owners of [this.pendingStarts, this.preparedStartReservations] as Map<string, TaskRunOwner>[]) {
      for (const [path, owner] of [...owners]) {
        owners.delete(path)
        owner.taskPath = moved(path)
        owners.set(owner.taskPath, owner)
      }
    }
    for (const path of [...this.stopRequestedDuringStart]) {
      this.stopRequestedDuringStart.delete(path)
      this.stopRequestedDuringStart.add(moved(path))
    }
    // The owner of a copy that is saved with the runs may have come from the list of chats.
    let isMoved = !!this.deps.sessionState?.copies?.length
    for (const internal of new Set([...this.runs.values(), ...this.stopped])) {
      const { record } = internal
      if (record.origin && moveOrigin(record.origin, from, to)) isMoved = true
      const path = moved(internal.movedTo ?? record.taskPath)
      if (path !== (internal.movedTo ?? record.taskPath)) isMoved = true
      if (!ACTIVE_STATUSES.has(record.status) && record.status !== 'interrupted') internal.movedTo = path
      else record.taskPath = path
    }
    // What is written now is compared with the chat, which may hear of it only after this.
    if (isMoved) this.deps.chatThreads?.rename(from, to)
    for (const [id, copy] of this.pendingClose) this.pendingClose.set(id, movedCopy(copy, from, to))
    this.unplaced = this.unplaced.map(({ runId, copy }) => ({ runId, copy: movedCopy(copy, from, to) }))
    const store = this.deps.sessionState
    if (!store) return
    const move = <T extends Recovery | BeforeFirst>(copy: T): T => movedCopy(copy, from, to)
    if (!store.renames?.length && store.moveCopies?.(move) !== false) {
      if (isMoved) this.persistSessionStateNow()
      return
    }
    const copies = [...store.readClosed?.() ?? [], ...store.readBeforeFirst?.() ?? []]
    store.renames = [...store.renames ?? [], { from, to, runIds: copies.flatMap(copy => ('owner' in copy ? [copy.owner.runId] : [])) }]
    this.finishRenames()
    this.persistSessionStateNow()
  }

  /** Whether this id is the one of an AI whose note, wherever it is now, is not at this path. */
  hasRunOfOtherNote(instanceId: string, taskPath: string): boolean {
    return [...this.runs.values()].some(({ record, movedTo }) =>
      record.instanceId === instanceId && (movedTo ?? record.taskPath) !== taskPath)
  }

  /** Remember, or forget, the human task's timer a run is linked to (see linkedInstanceId). */
  linkTimer(runId: string, instanceId: string | undefined): void {
    const internal = this.runs.get(runId)
    if (internal) internal.record.linkedInstanceId = instanceId
    this.persistSessionStateNow()
  }

  /**
   * Rebind plugin-owned adapters after an Obsidian plugin hot reload.
   *
   * The manager itself may outlive one Plugin instance so its live process
   * handles and callbacks remain writable. New starts and eventual log writes
   * must nevertheless use the newly loaded settings/path services. Flush the
   * old coalesced store first so it cannot race a later write through the new
   * bridge, then atomically replace the dependency bundle.
   */
  rebindRuntimeDependencies(deps: AiTaskManagerDeps): void {
    this.throwIfDisposed()
    try {
      this.deps.sessionState?.flush()
    } catch (error) {
      this.deps.log?.(
        'warn',
        '[AiTaskManager] Failed to flush state before runtime handoff',
        error,
      )
    }
    // Whoever holds a chat already writes to this one: a second one would not know of it, and would save no more.
    deps.chatThreads = this.deps.chatThreads ?? deps.chatThreads
    this.deps = deps
    this.persistSessionStateNow()
  }

  /** Runtime-lease guard: disposed managers must never be adopted. */
  isDisposed(): boolean {
    return this.disposed
  }

  /**
   * Start an AI run for the given task note. Rejects with a typed error when
   * the manager is disposed, the note is not an AI task, has no prompt (see
   * below), or already has an active run. The disposed flag is re-checked
   * after every await so a dispose() during an in-flight start can never
   * spawn a child process that dispose()'s handle sweep would miss.
   *
   * `options.mode` (or the settings accessor) picks between an interactive
   * terminal (PTY) session and the headless stream-json pipeline; terminal
   * mode degrades to the conversation/headless pipeline where no PTY wrapper
   * can run (e.g. a failed Windows ConPTY probe); follow-up input remains
   * available there.
   * A missing or empty '## Prompt' section only rejects for headless runs —
   * a terminal session simply opens the CLI as a plain REPL (the user types
   * the prompt into the terminal).
   */
  async startRun(file: TFile, options?: AiRunStartOptions): Promise<AiRunRecord> {
    this.throwIfDisposed()
    const taskPath = file.path
    const taskId = this.readTaskId(file)
    this.assertCanStart({ taskPath, taskId })
    this.pendingStarts.set(taskPath, { taskPath, taskId, instanceId: options?.instanceId })
    try {
      const prepared = await this.prepareRunCore(
        file,
        options?.mode,
        options?.allowSkipPermissions === true,
      )
      if (this.ledger) {
        await this.ledger.ready()
        this.throwIfDisposed()
      }
      return this.startPreparedRunCore(prepared, options)
    } finally {
      this.pendingStarts.delete(file.path)
      this.stopRequestedDuringStart.delete(file.path)
    }
  }

  /**
   * Resolve prompt, recipe snapshot, binary, cwd, and arguments before the
   * caller mutates TaskChute timer state. This method has no process side
   * effects, and writes nothing but the id of a note that has none.
   */
  async prepareRun(
    file: TFile,
    options?: Pick<AiRunStartOptions, 'mode' | 'allowSkipPermissions'>,
    replacing?: AiRunRecord,
  ): Promise<PreparedAiRun> {
    this.throwIfDisposed()
    // Only read-only preparation may overlap the exact run ▶ is about to end.
    this.assertCanStart({ taskPath: file.path, taskId: this.readTaskId(file) }, undefined, replacing)
    return this.prepareRunCore(
      file,
      options?.mode,
      options?.allowSkipPermissions === true,
    )
  }

  /** A separate entry point so an older runtime cannot silently ignore the choice. */
  async preparePickedRun(
    file: TFile,
    choice: AiLaunchChoice,
    options?: Pick<AiRunStartOptions, 'mode' | 'allowSkipPermissions'> & {
      current?: () => boolean
      dateRevision?: { readonly mtime: number | undefined }
    },
  ): Promise<PreparedAiRun> {
    this.throwIfDisposed()
    const path = file.path
    const revision = options?.dateRevision ?? { mtime: file.stat?.mtime }
    this.assertCanStart({ taskPath: path, taskId: this.readTaskId(file) })
    const { vault } = this.deps.app
    const check = () => {
      if (file.path !== path || file.stat?.mtime !== revision.mtime || vault.getAbstractFileByPath?.(path) !== file || (options?.current && !options.current())) {
        throw new Error('The selected task is no longer available')
      }
      if (!supportsPickedEffort(choice, this.getModelCatalog())) throw new Error('Unsupported model effort')
    }
    check()
    const resumeArgs: string[] = []
    const prepared = await this.prepareRunCore(file, options?.mode, options?.allowSkipPermissions === true, choice, resumeArgs)
    check()
    pickedLaunches.set(prepared, { check, resumeArgs, holdsRequest: choice.holdsRequest })
    return prepared
  }

  /**
   * A goal or project session as a run of `file` (LEV-607): the session's own
   * first message and folder, not ones composed from the note. A runtime
   * without this method starts sessions that belong to no task.
   */
  async prepareSessionRun(
    file: TFile,
    choice: AiSessionLaunchChoice,
    options?: { current?: () => boolean; dateRevision?: { readonly mtime: number | undefined } },
  ): Promise<PreparedAiRun> {
    this.throwIfDisposed()
    const path = file.path
    const revision = options?.dateRevision ?? { mtime: file.stat?.mtime }
    this.assertCanStart({ taskPath: path, taskId: this.readTaskId(file) })
    const { vault } = this.deps.app
    const check = () => {
      if (file.path !== path || file.stat?.mtime !== revision.mtime || vault.getAbstractFileByPath?.(path) !== file || (options?.current && !options.current())) {
        throw new Error('The selected task is no longer available')
      }
      if (!supportsPickedEffort(choice, this.getModelCatalog())) throw new Error('Unsupported model effort')
    }
    check()
    const prepared = await this.prepareSessionCore(file, choice)
    check()
    // What the run keeps for its session state: no one-off model or effort, as startPickedAgentSession.
    pickedLaunches.set(prepared, { check, resumeArgs: [...getAiAgent(choice.host).execModes[DEFAULT_AI_EXEC_MODE]], holdsRequest: choice.holdsRequest })
    return prepared
  }

  private async prepareSessionCore(file: TFile, choice: AiSessionLaunchChoice): Promise<PreparedAiRun> {
    const { session } = choice
    const frontmatter = this.deps.app.metadataCache.getFileCache(file)?.frontmatter
    if (!readAiTaskConfig(frontmatter)) throw new AiTaskNotConfiguredError(file.path)
    if (this.deps.chat) {
      const vaultPath = this.getVaultBasePath()
      return Object.freeze({
        get taskPath() { return file.path },
        taskId: extractTaskIdFromFrontmatter(frontmatter),
        taskName: file.basename,
        host: choice.host,
        mode: 'chat',
        prompt: session.prompt,
        cwd: session.cwd,
        extraArgs: Object.freeze(pickedLaunch(choice).args),
        cwdIsVault: vaultPath !== undefined && folderKey(session.cwd) === folderKey(vaultPath),
        binaryPath: '',
        recipeSnapshot: null,
        ...(session.resumeSessionId === undefined ? {} : { resumeSessionId: session.resumeSessionId }),
        session: true,
        origin: this.chatOriginOf(file, frontmatter),
      })
    }
    await this.ensureTerminalSupportSettled('terminal')
    this.throwIfDisposed()
    if (!this.deps.terminal || !this.supportsSessionResume() || this.resolveRunMode('terminal') !== 'terminal') {
      throw new AiShellUnavailableError()
    }
    // A resumed conversation runs with the CLI's resume arguments alone, as resumeAgentSession.
    const extraArgs = session.resumeArgs ? [...session.resumeArgs] : pickedLaunch(choice).args
    const prompt = session.resumeArgs ? '' : session.prompt
    const binary = normalizeBinaryResolution(await this.deps.binaryLocator.resolve(choice.host))
    this.throwIfDisposed()
    assertAiRunLaunchSize({ binaryPath: binary.binaryPath, binaryArgsPrefix: binary.binaryArgsPrefix, extraArgs, prompt })
    const vaultPath = this.getVaultBasePath()
    return Object.freeze({
      get taskPath() { return file.path },
      taskId: extractTaskIdFromFrontmatter(frontmatter),
      taskName: file.basename,
      host: choice.host,
      mode: 'terminal',
      prompt,
      cwd: session.cwd,
      extraArgs: Object.freeze(extraArgs),
      cwdIsVault: vaultPath !== undefined && folderKey(session.cwd) === folderKey(vaultPath),
      binaryPath: binary.binaryPath,
      binaryArgsPrefix: binary.binaryArgsPrefix ? Object.freeze([...binary.binaryArgsPrefix]) : undefined,
      binaryEnvPatch: binary.binaryEnvPatch === undefined ? undefined : Object.freeze({ ...binary.binaryEnvPatch }),
      terminalCommand: binary.terminalCommand,
      recipeSnapshot: null,
      session: true,
    })
  }

  /**
   * Runs of this task prepared until the returned function is called open
   * with the brainstorm request (buildBrainstormBlock). The caller calls it
   * once its start has settled, whether or not the task started.
   */
  requestBrainstormStart(taskPath: string): () => void {
    this.brainstormStarts.set(taskPath, (this.brainstormStarts.get(taskPath) ?? 0) + 1)
    let ended = false
    return () => {
      if (ended) return
      ended = true
      const left = (this.brainstormStarts.get(taskPath) ?? 1) - 1
      if (left > 0) this.brainstormStarts.set(taskPath, left)
      else this.brainstormStarts.delete(taskPath)
    }
  }

  /**
   * Reserve ownership of a TaskChute timer before the caller mutates and
   * persists it. The returned object is an identity token: only that exact
   * token can consume or release the reservation.
   */
  reserveTaskStart(taskPath: string, taskId?: string, instanceId?: string): AiTaskStartReservation {
    this.throwIfDisposed()
    this.assertCanStart({ taskPath, taskId })
    const reservation = { taskPath, taskId, instanceId, reservationId: Symbol(taskPath) }
    this.preparedStartReservations.set(taskPath, reservation)
    return reservation
  }

  /**
   * Cancel an unused reservation. Idempotent so callers can release from a
   * finally block even after startPreparedRun() consumed it.
   */
  releaseTaskStartReservation(reservation: AiTaskStartReservation): void {
    const current = this.preparedStartReservations.get(reservation.taskPath)
    if (current !== reservation) return
    this.preparedStartReservations.delete(reservation.taskPath)
    if (
      !this.pendingStarts.has(reservation.taskPath) &&
      !this.getActiveRunForTask(reservation.taskPath)
    ) {
      this.stopRequestedDuringStart.delete(reservation.taskPath)
    }
  }

  /** Spawn a value returned by prepareRun after the caller starts its timer. */
  async startPreparedRun(
    prepared: PreparedAiRun,
    options?: AiPreparedRunStartOptions,
    reservation?: AiTaskStartReservation,
  ): Promise<AiRunRecord> {
    // Asynchronous for every caller, also without a ledger to wait for.
    await this.ledger?.ready()
    this.throwIfDisposed()
    const { taskPath, taskId } = prepared
    this.assertCanStart({ taskPath, taskId }, reservation)
    this.pendingStarts.set(taskPath, { taskPath, taskId, instanceId: options?.instanceId })
    if (reservation) {
      this.preparedStartReservations.delete(prepared.taskPath)
    }
    try {
      return this.startPreparedRunCore(prepared, options)
    } finally {
      this.pendingStarts.delete(prepared.taskPath)
      this.stopRequestedDuringStart.delete(prepared.taskPath)
    }
  }

  private readTaskId(file: TFile): string | undefined {
    return extractTaskIdFromFrontmatter(this.deps.app.metadataCache.getFileCache(file)?.frontmatter)
  }

  /**
   * What a person writes in the chat of a task is kept for the id of its note,
   * so one written by hand gets it before its chat starts. A chat starts
   * without one when the note cannot be written to.
   */
  private async giveTaskId(file: TFile): Promise<string | undefined> {
    const app = this.deps.app as App
    const isThere = () => app.vault.getAbstractFileByPath?.(file.path) === file
    const known = this.readTaskId(file)
    if (known || !isThere()) return known
    try {
      const id = await new TaskIdManager({ app } as ConstructorParameters<typeof TaskIdManager>[0]).ensureTaskIdForFile(file)
      // The rows read before this do not have it, and are still of this note.
      if (id && isThere()) lateIds.set(file, id)
      if (id && isThere() && this.readTaskId(file) !== id) await waitForIndexed(app, file.path, 3000, () => this.readTaskId(file) === id)
      // Another note may be at its path by now.
      return isThere() ? id ?? undefined : undefined
    } catch (error) {
      this.deps.log?.('warn', '[AiTaskManager] Failed to give the note of a task an id', error)
      return undefined
    }
  }

  /**
   * The taskId an owner was made with, or, when its note had none then, the
   * one that note has now: TaskIdManager may add it after the start.
   */
  private ownerTaskId(owner: TaskRunOwner): string | undefined {
    if (owner.taskId !== undefined) return owner.taskId
    const file = this.deps.app.vault.getAbstractFileByPath?.(owner.taskPath)
    return file instanceof TFile ? this.readTaskId(file) : undefined
  }

  /** Whether the AI of another note with the same taskId is at work or about to be. */
  isHeldByAnotherNote(owner: TaskRunOwner): boolean {
    const taskId = this.ownerTaskId(owner)
    if (taskId === undefined) return false
    const running = [...this.runs.values()]
      .map((internal) => internal.record)
      .filter(holdsTask)
    return [
      ...this.pendingStarts.values(),
      ...this.preparedStartReservations.values(),
      ...running,
    ].some((other) => other.taskPath !== owner.taskPath && this.ownerTaskId(other) === taskId)
  }

  private assertCanStart(
    owner: TaskRunOwner,
    reservation?: AiTaskStartReservation,
    replacing?: AiRunRecord,
  ): void {
    const { taskPath } = owner
    const active = this.getActiveRunForTask(taskPath)
    const currentReservation = this.preparedStartReservations.get(taskPath)
    if (
      this.pendingStarts.has(taskPath) ||
      (
        currentReservation !== undefined &&
        currentReservation !== reservation
      ) ||
      (
        reservation !== undefined &&
        (
          reservation.taskPath !== taskPath ||
          currentReservation !== reservation
        )
      ) ||
      (active && active !== replacing)
    ) {
      throw new AiRunAlreadyActiveError(taskPath)
    }
    if (this.isHeldByAnotherNote(owner)) throw new AiRunAlreadyActiveError(taskPath, true)
  }

  /** `relative` under the vault folder, in the vault path's own separators. */
  private toAbsoluteVaultPath(relative: string): string | undefined {
    const base = this.getVaultBasePath()
    return base ? joinVaultPath(base, relative) : undefined
  }

  private async prepareRunCore(
    file: TFile,
    requestedMode?: AiRunMode,
    allowSkipPermissions = false,
    choice?: AiLaunchChoice,
    resumeArgs?: string[],
  ): Promise<PreparedAiRun> {
    const taskPath = file.path
    const cache = this.deps.app.metadataCache.getFileCache(file) ?? undefined
    const note = readAiTaskConfig(cache?.frontmatter)
    if (!note) throw new AiTaskNotConfiguredError(taskPath)
    const config = choice ? pickedTaskConfig(note, choice) : note
    // Keep the note's own permitted arguments for this conversation. An
    // alternate host can inherit only its own normal execution mode.
    if (choice && resumeArgs) {
      const args = note.host === choice.host ? note.args : getAiAgent(choice.host).execModes[DEFAULT_AI_EXEC_MODE]
      resumeArgs.push(...resolveAiTaskRunArgs(choice.host, args, { allowSkipPermissions }).args)
    }
    // The note only asks; see resolveAiTaskRunArgs (LEV-386).
    const runArgs = resolveAiTaskRunArgs(config.host, config.args, {
      allowSkipPermissions,
    })

    const content = await this.deps.app.vault.cachedRead(file)
    this.throwIfDisposed()
    await this.ensureTerminalSupportSettled(requestedMode)
    this.throwIfDisposed()
    const mode = this.resolveRunMode(requestedMode)
    // Another AI can only be picked for a note that has its id, and that note must stay as it is.
    const taskId = mode === 'chat' && !choice ? await this.giveTaskId(file) : extractTaskIdFromFrontmatter(cache?.frontmatter)
    this.throwIfDisposed()
    const extractedPrompt = extractPromptSection(content, cache?.headings)
    const recipeSnapshot = this.deps.recipeContextProvider
      ? await this.deps.recipeContextProvider.getSnapshot(cache?.frontmatter)
      : null
    this.throwIfDisposed()
    const brainstorm = choice ? choice.mode === 'brainstorm' : this.brainstormStarts.has(taskPath)
    // A brainstorm has a request of its own, so it needs no Prompt section.
    if (extractedPrompt === null && mode === 'headless' && recipeSnapshot === null && !brainstorm) {
      throw new AiPromptNotFoundError(taskPath)
    }
    const projectInstructions = this.deps.projectInstructionsProvider
      ? await this.deps.projectInstructionsProvider.getInstructions(
          file,
          cache?.frontmatter,
        )
      : null
    this.throwIfDisposed()
    const projectMemory = (await this.deps.projectInstructionsProvider?.getMemory?.(file, cache?.frontmatter)) ?? null
    this.throwIfDisposed()
    const goalPath = this.deps.goalPathProvider
      ? await this.deps.goalPathProvider.getGoalPath(file, cache?.frontmatter)
      : null
    this.throwIfDisposed()
    const ownGoal = goalPath?.entries[goalPath.entries.length - 1] ?? null
    const { prompt, context } = composeAiTaskInitialPromptWithContext({
      goalPath: goalPath?.entries.map((entry) => ({
        ...entry,
        notePath: this.toAbsoluteVaultPath(entry.notePath),
      })) ?? null,
      // With a recipe, the contract's objective asks for the report (LEV-430).
      askForProgress: recipeSnapshot === null,
      projectInstructions: projectInstructions
        ? {
            ...projectInstructions,
            notePath: this.toAbsoluteVaultPath(projectInstructions.notePath),
          }
        : null,
      projectMemory: projectMemory && { ...projectMemory, notePath: this.toAbsoluteVaultPath(projectMemory.notePath) },
      taskPrompt: buildRecipeDelegationPrompt(
        extractedPrompt ?? '',
        recipeSnapshot,
        ownGoal
          ? {
              name: ownGoal.name,
              purpose: ownGoal.purpose,
              successLine: ownGoal.successLine,
              note: this.toAbsoluteVaultPath(ownGoal.notePath),
            }
          : null,
      ),
      brainstorm,
    })
    const promptContext =
      context.chars > 0
        ? Object.freeze({
            goalNotes: Object.freeze(goalPath?.entries.map((entry) => entry.notePath) ?? []),
            ...(projectInstructions ? { instructionsNote: projectInstructions.notePath } : {}),
            chars: context.chars,
            truncated: context.truncated,
          })
        : undefined

    const cwd = this.resolveCwd(config.cwd)
    const vaultPath = this.getVaultBasePath()
    // A chat looks for its programs itself and shows what is missing.
    const { binaryPath, binaryArgsPrefix, binaryEnvPatch, terminalCommand }: NormalizedBinaryLaunch =
      mode === 'chat'
        ? { binaryPath: '' }
        : normalizeBinaryResolution(await this.deps.binaryLocator.resolve(config.host))
    this.throwIfDisposed()
    if (mode !== 'chat') {
      assertAiRunLaunchSize({ binaryPath, binaryArgsPrefix, extraArgs: runArgs.args, prompt })
    }

    const prepared: PreparedAiRun = Object.freeze({
      // The note may be renamed before the run starts.
      get taskPath() { return file.path },
      taskId,
      taskName: file.basename,
      host: config.host,
      mode,
      prompt,
      cwd,
      extraArgs: Object.freeze([...runArgs.args]),
      ignoredArgs: Object.freeze([...runArgs.ignoredArgs]),
      skipPermissionsDowngraded: runArgs.skipPermissionsDowngraded,
      // Left in a note from when agents ran in a terminal; a chat passes no such option.
      trustFolder: mode !== 'chat' && runArgs.trustFolder,
      cwdIsVault:
        cwd !== undefined &&
        vaultPath !== undefined &&
        folderKey(cwd) === folderKey(vaultPath),
      binaryPath,
      binaryArgsPrefix: binaryArgsPrefix
        ? Object.freeze([...binaryArgsPrefix])
        : undefined,
      binaryEnvPatch:
        binaryEnvPatch === undefined
          ? undefined
          : Object.freeze({ ...binaryEnvPatch }),
      terminalCommand,
      recipeSnapshot,
      ...(promptContext ? { promptContext } : {}),
      origin: {
        ...this.chatOriginOf(file, cache?.frontmatter),
        passed: passedNotes(goalPath?.entries ?? [], projectInstructions, projectMemory),
      },
    })
    if (mode === 'chat' && prepared.taskId) this.preparedFiles.set(prepared, file)
    return prepared
  }

  private readonly preparedFiles = new WeakMap<PreparedAiRun, TFile>()
  private readonly cardFiles = new WeakMap<AiRunRecord, TFile>()
  // A renderer can be replaced while the same file survives. A path and
  // copied frontmatter alone cannot authenticate a new file after restart.
  private static readonly cardOwners = new WeakMap<TFile, Map<string, string>>()
  /** The chats whose copy was made since Obsidian was started: for these the note itself is compared. */
  private static readonly copiedNow = new Set<string>()

  /** Whether no other note of the task folder has this id. A copy elsewhere is told apart by the file itself (cardOwners). */
  private isOnlyTaskNote(file: TFile, taskId: string): boolean {
    return this.deps.listTaskNotes?.().every(note => note === file || this.readTaskId(note) !== taskId) === true
  }

  /** The folder of a chat for its copy without a number, unless it is the vault. */
  private elsewhere(cwd?: string): Pick<BeforeFirst, 'cwd'> {
    return cwd === undefined || cwd === this.getVaultBasePath() ? {} : { cwd }
  }

  private isFolderAllowed(cwd: string): boolean {
    return this.deps.isWorkingFolderAllowed?.({ cwd, cwdIsVault: cwd === this.getVaultBasePath(), trust: false }) !== false
  }

  private cardFile(owner: Owner, original?: TFile): TFile | undefined {
    const {taskPath, taskId, host, tabId} = owner
    const base = this.getVaultBasePath()
    if (!base || !taskPath || !taskId || owner.bot || owner.sessionId || owner.surface !== 'right') return
    const file = this.deps.app.vault.getAbstractFileByPath?.(taskPath)
    if (!(file instanceof TFile) || (original && original !== file) || file.path !== taskPath) return
    // Its AI and folder are those of the chat, whatever the note says now.
    if (this.readTaskId(file) !== taskId ||
        this.isHeldByAnotherNote({taskPath, taskId})) return
    if (!this.isOnlyTaskNote(file, taskId)) return
    // Without its path and project, which a rename changes: the file itself is the key.
    const key = JSON.stringify([base, owner.runId, taskId, host])
    return this.isCardOf(file, tabId, key, !!original) ? file : undefined
  }

  /** The note a chat is of is told by the note itself, from the first look at it since Obsidian was started. */
  private isCardOf(file: TFile, id: string, key: string, isNew = false): boolean {
    const cards = AiTaskManager.cardOwners.get(file) ?? new Map<string, string>()
    if (isNew || !AiTaskManager.copiedNow.has(id)) {
      AiTaskManager.cardOwners.set(file, cards.set(id, key))
      AiTaskManager.copiedNow.add(id)
    }
    return cards.get(id) === key
  }

  private chatOriginOf(file: TFile, frontmatter: Record<string, unknown> | undefined): ChatOrigin {
    return { ...this.deps.chatOriginProvider?.getOrigin(file, frontmatter), task: file.path }
  }

  /**
   * The time and the count repeat across windows and devices that write to one
   * vault; the random part keeps the ids, and the logs found by them, apart.
   */
  private createRunId(): string {
    this.runSequence += 1
    const [random] = crypto.getRandomValues(new Uint32Array(1))
    return `ai-run-${Date.now()}-${this.runSequence}-${random.toString(16).padStart(8, '0')}`
  }

  private startPreparedRunCore(
    prepared: PreparedAiRun,
    options?: AiPreparedRunStartOptions,
  ): AiRunRecord {
    this.throwIfDisposed()
    this.assertWorkingFolderAllowed(prepared)
    const {
      taskPath,
      taskName,
      host,
      mode,
      prompt,
      cwd,
      binaryPath,
      binaryArgsPrefix,
      binaryEnvPatch,
      terminalCommand,
      recipeSnapshot,
    } = prepared
    const extraArgs = [...prepared.extraArgs]

    const picked = pickedLaunches.get(prepared)
    picked?.check()
    const record: AiRunRecord = {
      id: this.createRunId(),
      taskPath,
      taskId: prepared.taskId,
      taskName,
      cwd,
      host,
      status: 'starting',
      mode,
      instanceId: options?.instanceId,
      startedAt: Date.now(),
      events: [],
      ...(prepared.session ? { endsWithProcess: true } : {}),
      ...(prepared.origin && mode === 'chat' ? { origin: prepared.origin } : {}),
      ...(recipeSnapshot
        ? {
            recipePath: recipeSnapshot.recipePath,
            recipeVersion: recipeSnapshot.recipeVersion,
            recipeContentHash: recipeSnapshot.recipeContentHash,
          }
        : {}),
      ...(prepared.promptContext
        ? {
            promptGoalNotes: [...prepared.promptContext.goalNotes],
            ...(prepared.promptContext.instructionsNote
              ? { promptInstructionsNote: prepared.promptContext.instructionsNote }
              : {}),
            promptContextChars: prepared.promptContext.chars,
            promptContextTruncated: prepared.promptContext.truncated,
          }
        : {}),
    }
    if (mode === 'headless') record.turns = firstTurn(record)
    const terminal = mode === 'terminal' ? this.deps.terminal : undefined
    if (terminal) {
      record.transcriptPath = terminal.makeTempFilePath(`taskchute-${record.id}`)
      record.rows = options?.rows ?? DEFAULT_TERMINAL_ROWS
      record.cols = options?.cols ?? DEFAULT_TERMINAL_COLS
    }
    const internal: InternalRun = {
      record,
      handle: null,
      terminalHandle: null,
      exited: false,
      terminalData: terminal ? { chunks: [], totalLength: 0 } : null,
      terminalListeners: new Set(),
      cwd,
      extraArgs: picked?.resumeArgs ?? extraArgs,
      unlogged: bufferOf([]),
      mayHaveUnknownNote: false,
      persistQueue: Promise.resolve(),
      consumedTranscriptPaths: new Set(),
      exitPersisted: false,
    }
    this.runs.set(record.id, internal)
    this.persistSessionStateNow()
    this.notifyChange(record)

    try {
      if (mode === 'chat') {
        const file = this.preparedFiles.get(prepared)
        if (file && !prepared.resumeSessionId && !options?.recoveringTimer && !prepared.session) {
          this.cardFiles.set(record, file)
          this.unissuedRuns.add(record)
        }
        this.startChat(internal, {
          host,
          args: extraArgs,
          prompt: picked?.holdsRequest ? '' : prompt,
          sessionId: prepared.resumeSessionId,
          recoveringTimer: options?.recoveringTimer,
        })
      } else if (terminal) {
        const cliExitFile = record.endsWithProcess ? this.createCliExitFile(record.id) : undefined
        if (cliExitFile) internal.cliExitFile = cliExitFile
        const terminalHandle = terminal.dispatcher.start(
          {
            host,
            sessionId: record.id,
            mayReplaceBroker: () => this.isOnlyLiveTerminal(internal),
            binaryPath,
            binaryArgsPrefix: binaryArgsPrefix ? [...binaryArgsPrefix] : undefined,
            envPatch: {
              ...binaryEnvPatch,
              ...buildAiRunEnv(record),
              ...(cliExitFile ? { [CLI_EXIT_FILE_ENV]: cliExitFile } : {}),
            },
            ...(terminalCommand === host
              ? { terminalCommand: getAiAgent(host).command }
              : {}),
            terminalFallbackCommand: getAiAgent(host).command,
            prompt,
            cwd,
            extraArgs,
            launchInShell: true,
            rows: record.rows ?? DEFAULT_TERMINAL_ROWS,
            cols: record.cols ?? DEFAULT_TERMINAL_COLS,
            transcriptPath: record.transcriptPath ?? '',
          },
          {
            onData: (chunk, modes) => this.handleTerminalData(internal, chunk, modes),
            onExit: (outcome) => this.handleExit(internal, outcome),
            onAttached: (pid, transcriptPath) =>
              this.handleTerminalAttached(internal, pid, transcriptPath),
            onUnavailable: (transcriptPath) =>
              this.markTerminalUnavailable(
                internal,
                undefined,
                transcriptPath,
              ),
            onConnectionLost: () =>
              this.setTerminalNotice(internal, terminalConnectionLostNotice()),
            onInputDropped: () =>
              this.setTerminalNotice(internal, terminalInputDroppedNotice()),
          },
        )
        record.terminalSessionId = terminalHandle.sessionId
        internal.handle = this.bindTerminal(internal, terminalHandle, terminal.dispatcher)
      } else {
        internal.handle = this.dispatchHeadlessAttempt(
          internal,
          host,
          {
            binaryPath,
            binaryArgsPrefix: binaryArgsPrefix
              ? [...binaryArgsPrefix]
              : undefined,
            binaryEnvPatch,
            terminalCommand,
          },
          prompt,
          undefined,
          0,
          picked ? { check: picked.check, extraArgs } : undefined,
        )
      }
    } catch (error) {
      internal.exited = true
      record.status = 'failed'
      record.endedAt = Date.now()
      record.errorMessage = error instanceof Error ? error.message : String(error)
      this.notifyChange(record)
      this.queueExitPersist(internal)
      throw error
    }

    if (!internal.exited && record.status === 'starting') {
      record.pid = internal.handle?.pid
      record.status = 'running'
      this.notifyChange(record)
    }
    if (this.stopRequestedDuringStart.has(taskPath)) {
      this.stopRun(record.id)
    }
    return record
  }

  /** Opens the conversation of a run. It goes on until the run is stopped. */
  private startChat(
    internal: InternalRun,
    options: { host: AiTaskHost; args: readonly string[]; prompt: string; sessionId?: string; mode?: NextMode; before?: NextMode; withInstructions?: boolean; recoveringTimer?: boolean; shown?: readonly ChatItem[] },
  ): void {
    const { chat } = this.deps
    if (!chat) throw new Error('Chats are not available')
    const { host, args, prompt, sessionId, mode, before, withInstructions } = options
    const { origin, id } = internal.record
    const project = origin?.role === 'coordinator' && origin.project
      ? this.deps.app.vault.getAbstractFileByPath?.(origin.project) : undefined
    if (project instanceof TFile) internal.coordinatorProject = project
    // A task that goes on in its own chat; one that starts anew has no session yet. One that is connected hands over its own.
    const isConnected = [...this.runs.values()].some((run) => run !== internal && !run.exited && run.record.host === host && run.chat?.sessionId === sessionId)
    const chosen = internal.record.taskPath && sessionId !== undefined && !isConnected ? this.taskModeOf(host, sessionId) : undefined
    const viewed = options.shown ? { shown: options.shown } : sessionId === undefined ? {} : this.takeViewed(host, sessionId)
    const logTurns = new ChatOutputTurns()
    let firstThread: ChatThread | undefined
    let beforeTurn: AiStreamEvent | undefined
    let pendingLog: { draft: ChatDraft | null; event: AiStreamEvent } | undefined
    const conversation: ChatConversation = chat.createConversation({
      host,
      coordinatorCurrent: origin?.role === 'coordinator' ? step => {
        const { chatThreads, sessionState } = this.deps
        if (this.disposed || this.isLeaving || this.runs.get(id) !== internal || internal.exited ||
            internal.record.origin !== origin || origin.role !== 'coordinator' || internal.record.host !== host ||
            !(project instanceof TFile) || project.path !== origin.project ||
            this.deps.app.vault.getAbstractFileByPath?.(project.path) !== project ||
            !chatThreads || conversation.sessionId !== internal.record.sessionId) return false
        const owner = this.ownerOf(internal)
        let thread = chatThreads.find(host, conversation.sessionId)
        if (!thread && !sessionId && conversation.isBlank) {
          if (!step) return conversation.phase.kind === 'idle'
          if (step !== 'handoff' || !sessionState?.absentThread?.(owner)) return false
          firstThread = this.keepThread(internal.record, conversation, true)
          thread = chatThreads.find(host, conversation.sessionId)
        }
        if (!thread || (!sessionId && thread !== firstThread) || thread.id !== id || thread.role !== 'coordinator' ||
            thread.project !== project.path || thread.host !== host || thread.sessionId !== conversation.sessionId ||
            sessionState?.matchesThread?.(owner, 'coordinator') !== true) return false
        return step !== 'refused' || (thread === firstThread && chatThreads.forgetRefusedCoordinator(thread))
      } : undefined,
      cwd: internal.cwd ?? this.getVaultBasePath() ?? '',
      // A chat of no task has no run to report back for.
      env: internal.record.taskPath === '' ? {} : buildAiRunEnv(internal.record),
      settings: sessionId === undefined ? chatLaunchSettings(host, args) : chosen && { mode: chosen.value },
      allowsEverything: allowsEverything(host, args),
      instructions: withInstructions
        ? async () => {
            const text = await this.readInstructions(internal.record)
            this.deps.chatThreads?.passed(host, conversation.sessionId, internal.record.origin?.passed)
            return text
          }
        : undefined,
      sessionId,
      mode,
      findMode: sessionId === undefined ? undefined : () => this.findMode(internal, { host, sessionId, args, before }),
      chosenModes: this.chosenModes,
      ...viewed,
      onEvent: (event) => {
        if (origin?.role === 'coordinator' && event.kind === 'user-text') {
          const { events } = internal.record
          this.appendEvent(internal.record, event)
          const index = beforeTurn && events.indexOf(beforeTurn)
          if (index !== undefined && index >= 0) events.splice(index + 1, 0, ...events.splice(-1))
          return this.notifyChange(internal.record)
        }
        if (event.kind === 'user-text' && !conversation['given']) pendingLog = { draft: conversation['unsent'], event }
        this.handleEvent(internal, event)
      },
      onUsed: () => (internal.record.usedAt = Date.now()),
      onUserPrompt: () => {
        const { threadMarks, chatThreads } = this.deps
        const thread = chatThreads?.find(host, conversation.sessionId)
        if (!threadMarks || !thread || (sessionId ? thread !== resumed : thread.id !== id)) return
        return prepareThreadReopen(this.deps.app as App, threadMarks, thread, internal.record, () =>
          !this.disposed && !this.isLeaving && this.runs.get(id) === internal && !internal.exited &&
          internal.chat === conversation && this.deps.chatThreads?.find(host, conversation.sessionId) === thread &&
          ![...this.runs.values()].some(other => other !== internal && !other.exited &&
            other.chat?.host === host && other.chat.sessionId === thread.sessionId))
      },
      onWaiting: () => {
        // Nobody may be there when the AI of a schedule was given its message: Obsidian can end before the AI says anything.
        if (this.scheduledRuns.has(internal.record)) this.keepThread(internal.record, conversation, sessionId === undefined)
        return this.keepWaiting(internal)
      },
      words: this.wordsOf(internal),
    })
    if (sessionId !== undefined) internal.record.sessionId = sessionId
    internal.chat = conversation
    internal.resumedChat = sessionId !== undefined
    internal.hasOwnTimer = options.recoveringTimer
    internal.handle = runHandle(conversation, (outcome) => this.handleExit(internal, outcome))
    // Whoever lists the runs hears when one starts or stops waiting for the user.
    let shown = ''
    let wasWorking = false
    const resumed = this.deps.chatThreads?.find(host, sessionId)
    this.rememberPast(internal, resumed)
    learningClaims.set(conversation, (thread, receipts) => {
      const owner = this.ownerOf(internal)
      if (internal.resumedChat) {
        if (!sessionId || thread !== resumed || thread.sessionId !== sessionId || thread.host !== host ||
            thread.bot || thread.task || owner.sessionId !== sessionId) return
        owner.runId = owner.tabId = thread.id
        owner.project = thread.project
      }
      if (this.disposed || this.isLeaving || !this.original(owner) || thread.id !== owner.runId ||
          this.runs.get(internal.record.id) !== internal || internal.chat !== conversation ||
          conversation.sessionId !== owner.sessionId) return
      return this.deps.sessionState?.claimOutput?.(owner, 'learn', receipts)
    })
    const recorder = this.deps.recordChat?.(conversation, () => this.deps.chatThreads?.find(host, conversation.sessionId))
    let busy: string | undefined
    conversation.onChange(() => {
      const now = `${conversation.phase.kind} ${conversation.needsUser} ${conversation.sessionId ?? ''}`
      const created = origin?.role === 'coordinator' ? undefined : this.keepThread(internal.record, conversation, sessionId === undefined)
      this.rememberPast(internal, created)
      const { kind } = conversation.phase
      if (origin?.role === 'coordinator' && !wasWorking && kind === 'working') beforeTurn = internal.record.events.at(-1)
      if (busy && (kind === 'ended' || kind === 'idle')) {
        const active = AiTaskManager.busyThreads.get(busy)
        active?.delete(conversation)
        if (!active?.size) AiTaskManager.busyThreads.delete(busy)
        busy = undefined
      }
      if (!busy && kind === 'working') {
        busy = this.deps.chatThreads?.find(host, conversation.sessionId)?.id ?? internal.record.id
        const active = AiTaskManager.busyThreads.get(busy) ?? new Set<ChatConversation>()
        AiTaskManager.busyThreads.set(busy, active.add(conversation))
      }
      if (internal.record.taskPath) logTurns.look(conversation, draft => {
        const shown = pendingLog
        pendingLog = undefined
        const event = shown && (shown.draft === draft || (!shown.draft && conversation['automatic'] === draft))
          ? shown.event : undefined
        // sendNow can hand over an already displayed line with no new user-text event.
        const entry: AiStreamEvent = event ?? { kind: 'user-text', text: draft.text }
        if (!event) appendBoundedEvent(internal.unlogged, entry)
        return receipt => {
          const owner = this.ownerOf(internal)
          const previous = this.owners.get(internal)
          if (internal.chat !== conversation || owner.sessionId !== conversation.sessionId || !this.original(owner) ||
              (previous && JSON.stringify(previous) !== JSON.stringify(owner))) return
          this.proofs.set(entry, receipt)
          this.owners.set(internal, owner)
        }
      })
      if (wasWorking && kind !== 'working') this.deps.chatThreads?.finished(host, conversation.sessionId, finishedTurn(conversation))
      recorder?.look()
      this.keepWaiting(internal)
      if (origin?.role === 'coordinator' && conversation['replyText']) this.scheduleSessionStatePersist()
      // Kept at once: Obsidian may end before anything else is saved.
      if (!!internal.record.requestHeld !== conversation.holdsRequest) {
        internal.record.requestHeld = conversation.holdsRequest || undefined
        this.persistSessionStateNow()
      }
      if (kind === 'working') internal.record.replyEndedAt = undefined
      else if (wasWorking && kind === 'idle') internal.record.replyEndedAt = Date.now()
      wasWorking = kind === 'working'
      if (now === shown || conversation.phase.kind === 'ended') return
      shown = now
      this.notifyChange(internal.record)
    })
    const queueFirst = !!internal.record.taskPath && viewed.shown === undefined
    if (origin?.role === 'coordinator') conversation.start(undefined, false, internal.record.events)
    else conversation.start(prompt.trim().length > 0 ? { text: prompt, attachments: [] } : undefined, queueFirst)
  }

  /** What a chat hands over of its project now; its origin says from which notes. */
  async readInstructions({ id, origin }: AiRunRecord): Promise<string | undefined> {
    if (origin?.bot !== undefined) return this.deps.chatOriginProvider?.getBotInstructions?.(origin.bot, id)
    if (origin?.project === undefined) return undefined
    const goals = (await this.deps.chatOriginProvider?.getGoalPath?.(origin.project)) ?? []
    const goalPath = buildGoalPathBlock(
      goals.map((goal) => ({ ...goal, notePath: this.toAbsoluteVaultPath(goal.notePath) })),
      { subject: 'project' },
    )
    const found = await this.deps.chatOriginProvider?.getInstructions(origin.project)
    const instructions = found ? buildProjectInstructionsBlock({ ...found, notePath: this.toAbsoluteVaultPath(found.notePath) }) : null
    const known = await this.deps.chatOriginProvider?.getMemory?.(origin.project)
    const memory = known ? buildProjectMemoryBlock({ ...known, notePath: this.toAbsoluteVaultPath(known.notePath) }) : null
    origin.passed = passedNotes(goals, instructions === null ? null : found, memory === null ? null : known)
    return [goalPath?.text, instructions, memory].filter(Boolean).join('\n\n---\n\n') || undefined
  }

  /** Remembers what a chat was started from, once something was said in it. */
  private keepThread(record: AiRunRecord, conversation: ChatConversation, isNew: boolean): ChatThread | undefined {
    const { chatThreads } = this.deps
    const { host, sessionId, items } = conversation
    if (!chatThreads || sessionId === undefined) return
    const known = chatThreads.find(host, sessionId)
    // A schedule can still be held back while its message is prepared, and then leaves no chat. What the user wrote meanwhile is not to be lost with it.
    if (this.scheduledRuns.has(record) && conversation.queue.length === 0 &&
        !conversation.deliveries.some(({ handed, evidence }) => handed && evidence !== 'authRefused')) {
      // It was written when the message was given, which the AI turned down without a word.
      if (conversation.isBlank && known?.id === record.id) chatThreads.forget(known)
      return
    }
    if (known || !items.some(({ kind }) => kind === 'user')) return
    // Its agent knows nothing of the conversation this chat began with: what goes on now takes its place.
    const first = record.origin?.role === 'coordinator' ? undefined : chatThreads.list().find(({ id }) => id === record.id)
    if (first) chatThreads.forget(first)
    const thread: ChatThread = {
      ...record.origin,
      id: record.id,
      host,
      sessionId,
      name: chatName(record.taskName, items),
      ...(isNew ? { startedAt: record.startedAt, learned: 0 } : {}),
    }
    chatThreads.keep(thread)
    const run = this.runs.get(record.id)
    if (run?.record === record && run.chat === conversation && run.cwd === conversation['deps'].cwd) {
      this.rememberRecoveryFolder(thread, record)
    }
    return thread
  }

  getChatThreads(): ChatThreadStore | undefined {
    return this.deps.chatThreads
  }

  /** Whether a schedule opened the chat of this run. */
  isScheduledChat(runId: string): boolean {
    const record = this.runs.get(runId)?.record
    return record !== undefined && this.scheduledRuns.has(record)
  }

  /** Ends the chat of a schedule whose agent was given nothing. Nothing leads to it any more; what the user wrote there was taken out before. */
  dropUnstarted(runId: string, bot?: { id: string; createdAt?: string }): void {
    const run = this.runs.get(runId)
    const thread = run && this.deps.chatThreads?.find(run.record.host, run.chat?.sessionId)
    this.stopRun(runId)
    if (thread?.id === runId) this.deps.chatThreads?.forget(thread)
    if (run && bot && run.record.host !== 'shell') bringHome(this.deps.app as App, bot, runId, run.record.host)
  }

  /** A history send can start a timed run, or continue on its own after ■ released the run. */
  isResumedChat(runId: string): boolean {
    const run = this.runs.get(runId)
    return run?.resumedChat === true && !run.hasOwnTimer
  }

  /** Verify the conversation independently of which run owns the timer. */
  isResumedFromThread(runId: string, chat: ChatConversation, thread: ChatThread): boolean {
    const run = this.runs.get(runId)
    if (!run || run.chat !== chat) return false
    const { record } = run
    if (!run.exited) {
      const past = this.resumedOrigins.get(chat)
      if (!run.resumedChat || past?.thread !== thread) return false
      return !past.file || !record.taskPath || (this.deps.app.vault.getAbstractFileByPath?.(record.taskPath) === past.file &&
        this.readTaskId(past.file) === record.taskId)
    }

    // Reload loses the live card reference. Check both persisted records and the task note.
    return record.status === 'interrupted' && !record.viewClosed && chat.phase.kind === 'ended' &&
      !!thread.task && record.taskPath === thread.task && record.host === thread.host &&
      record.sessionId === thread.sessionId && this.deps.chatThreads?.find(record.host, record.sessionId) === thread &&
      this.deps.sessionState?.matchesRun?.(record) === true &&
      this.original({ ...this.ownerOf(run), runId: thread.id, tabId: thread.id, project: thread.project })
  }

  canPlayWithPastChats(app: App, path: string, name: string, options: { close?: boolean; earlier?: string } = {}): boolean {
    return allowPlayWithPastChats(app, this, name, options, (host, sessionId, record) => {
      const taskPath = this.deps.chatThreads?.find(host, sessionId)?.task ?? record?.taskPath
      return !!taskPath && (taskPath === path || this.deps.isOwnedByTaskNote?.({ taskPath, taskId: record?.taskId }, path) === true)
    })
  }

  /**
   * The run that goes on with a chat now, by the chat's id. With `sessionId`, only
   * the one of that number: after a sign-in two of them can be of one thread.
   */
  liveRunOf(threadId: string, sessionId?: string): AiRunRecord | undefined {
    for (const { record, chat, exited } of this.runs.values()) {
      if (!exited && chat && (sessionId === undefined || chat.sessionId === sessionId) &&
          this.deps.chatThreads?.find(chat.host, chat.sessionId)?.id === threadId) return record
    }
    return undefined
  }

  checkSetup(...[host, onChange]: Parameters<ChatSetupCheck>): ReturnType<ChatSetupCheck> {
    const { chat } = this.deps
    if (!chat) throw new Error('Chats are not available')
    return chat.checkSetup(host, onChange)
  }

  async signInToAgent(host: AiTaskHost, signal: AbortSignal): Promise<void> {
    await this.deps.chat?.signIn(host, signal)
  }

  private readonly unissuedRuns = new WeakSet<AiRunRecord>()
  /** The chats that schedules opened. */
  private readonly scheduledRuns = new WeakSet<AiRunRecord>()
  private readonly retryInitial = new Set<string>()
  private readonly holdingInitial = new WeakSet<AiRunRecord>()
  private static readonly firstChoices = new WeakMap<object, Map<string,object>>()
  private readonly initialTabs = new WeakSet<object>()
  private readonly initialRuns = new WeakSet<AiRunRecord>()
  private readonly beforeLeave = new WeakMap<AiRunRecord, () => void>()
  private readonly registeredScreens = new WeakSet<object>()
  private readonly shownBy = new WeakMap<object, object>()
  private readonly selected = new Map<string, {
    tab: object; grant: object; generation: object; record: AiRunRecord
    valid(): boolean; revoke(): void; showing(): boolean
  }>()
  private screenNumber = 0
  private readonly lastScreen = new Map<string, { number: number; retired: boolean }>()

  // Only the registered view may attest to a real selection. A thread/key
  // match on its own never issues a capability to a tab or its copy.
  registerDraftSurface(screen: object, current: () => object | undefined) {
    if (this.disposed || this.isLeaving || this.registeredScreens.has(screen)) return
    this.registeredScreens.add(screen)
    const lifetime = { number: ++this.screenNumber, retired: false }
    const originals = new WeakMap<AiRunRecord, object>()
    // Only once its tab was closed can another tab stand for the same run.
    const isClosed = (tab?: object) => (screen as { paneTabs?: (object | undefined)[] }).paneTabs?.includes(tab) === false
    let releaseCurrent: (() => void) | undefined
    const release = () => releaseCurrent?.()
    const select = (obj: object, record: AiRunRecord): object | undefined => {
      if (lifetime.retired || this.disposed || this.isLeaving || !record || current() !== obj ||
          (originals.has(record) && originals.get(record) !== obj && !isClosed(originals.get(record))) ||
          (this.shownBy.has(obj) && this.shownBy.get(obj) !== screen)) return
      const tab = obj as { kind?: string; id?: string; runId?: string; host?: string; sessionId?: string
        origin?: object; conversation?: object; record?: object; local?: object }
      const { host, sessionId } = record
      const thread = this.deps.chatThreads?.find(host, sessionId)
      const run = this.runs.get(record.id)
      const chat = run?.chat
      if (!thread || !sessionId || !run || !chat || !this.deps.sessionState?.matchesRun) return
      const key = thread.id
      const taken = this.selected.get(key)
      if (taken && this.draftGrant(taken.tab, taken.grant) && taken.tab !== obj) return
      const last = this.lastScreen.get(key)
      const reclaim = last && last.number > lifetime.number
      if (reclaim && (!last.retired || !right())) return
      const { id: tabId } = tab
      const records = this.deps.sessionState.readClosed?.()
      if (!records) return
      const entry = records.find(r => 'owner' in r && copyKey(r.owner) === copyKey({ runId: key, sessionId }))
      const old = entry && 'owner' in entry ? entry.owner : undefined
      const owner: Owner = { runId: key, tabId: key, host, sessionId, project: thread.project,
        bot: thread.bot, surface: thread.bot ? 'bot' : 'right', taskPath: thread.task,
        taskId: record.taskId ?? old?.taskId }
      const valid = () => {
        const live = this.liveRunOf(key, sessionId)
        const latest = this.deps.sessionState?.readClosed?.()
        if (!latest || (old && !latest.some(r => 'owner' in r &&
            JSON.stringify(r.owner) === JSON.stringify(old)))) return false
        return ((!reclaim && !this.deferredCards.has(copyKey(owner))) || right()) && !owner.bot && owner.surface === 'right' && view.onlyBot === undefined &&
          !lifetime.retired && !this.disposed && !this.isLeaving && current() === obj && tab.kind === 'chat' &&
          !tab.local && tab.id === tabId && (tabId === record.id || tabId === key || tabId === host + ':' + sessionId) &&
          tab.runId === record.id && tab.record === record && tab.conversation === chat && tab.host === host &&
          tab.sessionId === sessionId && tab.origin === thread && this.deps.chatThreads?.find(host, sessionId) === thread &&
          thread.id === key && thread.host === host && thread.sessionId === sessionId && this.original(owner, !!old) &&
          this.runs.get(record.id) === run && run.record === record && run.chat === chat &&
          chat.host === host && chat.sessionId === sessionId && record.sessionId === sessionId &&
          record.mode === 'chat' && record.host === host && !record.viewClosed &&
          (record.taskPath ? record.taskPath === owner.taskPath && record.taskId === owner.taskId :
            !owner.taskPath || run.resumedChat === true || (!!old && key === record.id)) &&
          (!record.origin || (record.origin.bot === owner.bot && (run.resumedChat ||
            (record.origin.task === owner.taskPath && record.origin.project === owner.project)))) &&
          (!owner.taskPath || !!owner.taskId) &&
          (key === record.id || run.resumedChat === true) &&
          (run.exited ? record.status === 'interrupted' && !live && chat.phase.kind === 'ended' :
            record.status === 'running' && live === record && chat.phase.kind !== 'ended') &&
          this.deps.sessionState?.matchesRun?.(record) === true
      }
      // A run that has only just started may not be saved yet.
      if (this.deps.sessionState.matchesRun(record) !== true) this.persistSessionStateNow()
      if (!valid()) return
      const generation = {}
      release()
      const grant = Object.freeze({})
      const revoke = () => {
        if (this.selected.get(key)?.grant !== grant) return
        this.selected.delete(key)
        releaseCurrent = undefined
        this.cancelChoice?.()
      }
      originals.set(record, obj)
      this.shownBy.set(obj, screen)
      this.lastScreen.set(key, lifetime)
      releaseCurrent = revoke
      const showing = () => {
        const pane = screen as {chatTab?: object; paneTabs?: object[]}
        return !lifetime.retired && this.lastScreen.get(key) === lifetime && tab.id === tabId && tab.record === record &&
          tab.origin === thread && tab.runId === record.id && tab.host === host && tab.sessionId === sessionId &&
          (current() === obj || (right() && pane.chatTab === obj && pane.paneTabs?.includes(obj) === true))
      }
      this.selected.set(key, { tab: obj, record, grant, generation, valid, revoke, showing })
      return grant
    }
    // The view attests to creation and membership. A later tab with the
    // same local number cannot claim an existing registration.
    const view = screen as { host?: { app: App; manager(): unknown; settings?(): Parameters<typeof getEnabledAiHosts>[0] }
      onlyBot?: unknown }
    const app = this.deps.app
    if (view.onlyBot !== undefined) return
    const attached = () => !lifetime.retired && !this.disposed && !this.isLeaving && this.deps.app === app &&
      view.host?.app === app && view.host.manager() === this && view.onlyBot === undefined
    let epoch = 0
    const right = () => {
      if (!attached()) return false
      const leaves = app.workspace?.getLeavesOfType(VIEW_TYPE_AI_CHAT)
      const pane = screen as {chatTab?: object; paneTabs?: object[]}
      const tab = current()
      return leaves?.length === 1 && leaves[0].view === screen &&
        (!tab || (pane.chatTab === tab && pane.paneTabs?.includes(tab) === true))
    }
    let boundInitial: AiRunRecord | undefined
    const forgetInitial = () => {
      if (boundInitial) this.beforeLeave.delete(boundInitial)
      boundInitial = undefined
    }
    const beginFor = (obj: object, task?: AiRunRecord) => {
      const tab = obj as {kind?:string; local?:object; host?:string; origin?: {project?:string; bot?:string}
        id?:string; runId?:string; record?: AiRunRecord; conversation?: ChatConversation; sessionId?:string}
      const { local, host, origin, record: initial } = tab
      if (!attached() || current() !== obj || tab.kind !== 'chat' || !host || !origin || origin.bot !== undefined ||
          !initial || initial.origin !== origin || initial.host !== host || initial.mode !== 'chat' ||
          initial.id !== tab.id || this.initialTabs.has(obj)) return
      if (task ? !right() || local || task !== initial || task.id !== tab.runId ||
          !task.taskPath || !task.taskId || task.sessionId || !this.cardFiles.has(task) :
          !local || initial.status !== 'starting' || tab.runId) return
      forgetInitial()
      this.initialTabs.add(obj)
      items = new WeakMap()
      const generation = ++epoch
      const tabId = window.crypto.randomUUID()
      const project = origin.project
      let mounted = true
      const valid = () => mounted &&= attached() && generation === epoch && current() === obj &&
        tab.kind === 'chat' && tab.host === host && tab.origin === origin &&
        origin.project === project && origin.bot === undefined && initial.origin === origin
      const bind = (promoted: object, record: AiRunRecord) => {
        const run = this.runs.get(record.id)
        const chat = run?.chat
        if (obj !== promoted || !valid() || !chat || !run || run.record !== record || (task ? record !== task : record === initial) ||
            this.initialRuns.has(record) || tab.local || run.resumedChat || (!task && (record.taskPath || record.taskId)) ||
            !record.origin || record.origin.project !== project || record.origin.bot !== undefined) return
        const owner: Owner = { runId:record.id, tabId, host, surface:'right',
          project, taskPath:task?.taskPath, taskId:task?.taskId, sessionId:chat.sessionId }
        const file = task && this.cardFiles.get(task)
        const automatic = task && chat['automatic']
        const first = automatic && bound(chat, automatic)
        if (task && (!file || !automatic || !first || !chat.isTaskPrompt(first.message) || task.origin?.task !== task.taskPath ||
            !this.cardFile(owner, file) || chat.deliveries.length !== 1 || first.images)) return
        const sameCard = () => !task || (right() && this.cardFile(owner) === file && task.origin?.task === owner.taskPath &&
          task.taskId === owner.taskId && task.taskPath === owner.taskPath && !!automatic && bound(chat, automatic)?.id === first?.id)
        const boundDelivery = bound
        const unissued = !owner.sessionId && this.unissuedRuns.has(record)
        const interrupted = () => unissued && !task && project === undefined && chat.phase.kind === 'interrupted' &&
          chat['turn'].stopped === true
        const pendingRows = () => {
          const rows = chat.deliveries
          if (!unissued) return !rows.length
          if (!rows.every(r => r.attempt === 1 && !r.handed)) return false
          if (!interrupted()) return rows.every(r => r.evidence === 'queued')
          return right() && rows.length > 0 && rows.length === chat.queue.length &&
            // What was written after the stop waits for Continue.
            rows.every(r => r.evidence === 'queued' || (r.intent === 'stopped' && r.evidence === 'notDelivered')) &&
            chat.queue.every(q => !q.transferred && !q.deliveryWarning)
        }
        let stillBound = true
        const same = () => stillBound &&= valid() && sameCard() && !tab.local && tab.id === record.id && tab.runId === record.id &&
          tab.record === record && tab.conversation === chat && record.mode === 'chat' &&
          this.runs.get(record.id) === run && run.chat === chat && !run.exited && record.status === 'running' &&
          !!record.origin && record.host === host && chat.host === host && (!!owner.sessionId ||
            (unissued && this.unissuedRuns.has(record) && !chat['client']?.currentSessionId)) &&
          record.sessionId === owner.sessionId && tab.sessionId === owner.sessionId && chat.sessionId === owner.sessionId &&
          chat.phase.kind !== 'ended' && JSON.stringify({ ...this.ownerOf(run), tabId }) === JSON.stringify(owner) &&
          !this.closedRuns.has(record.id) && !this.pendingClose.has(record.id) &&
          !!this.deps.chatThreads && !this.deps.chatThreads.find(host, owner.sessionId) &&
          pendingRows() && (task ? chat['unsent'] === automatic && chat['automatic'] === automatic &&
            chat.items.filter(i=>i.kind==='user').length === 1 && record.events.filter(e=>e.kind==='user-text').length === 1 :
            !chat.items.some(i => i.kind === 'user') && !record.events.some(e=>e.kind==='user-text'))
        if (!same()) return
        this.initialRuns.add(record)
        // The caller must freeze its unsent queue before hold, and cancel
        // this ticket before handing any of these drafts to the conversation.
        const queued = (draft:ChatDraft,id:string) => {
          if (!unissued || !chat.deliveries.length) return !chat.deliveries.length
          const row = boundDelivery(chat,draft)
          return row?.id === id && row.text === draft.text && row.images === draft.attachments.filter(a=>a.kind==='image').length &&
            chat.queue.some(item => item === draft)
        }
        // Stop replaces queued objects. The original and its replacement must
        // still identify the same live message, even for identical texts.
        const originalQueue = () => (tab as {initialQueue?: {ticket:object; drafts:Map<ChatDraft,string>}}).initialQueue
        const registered = (draft: ChatDraft, id: string) => {
          const initial = originalQueue()
          if (initial?.ticket !== ticket || initial.drafts.size !== chat.queue.length) return false
          const row = boundDelivery(chat, draft)
          for (const [original, key] of initial.drafts) {
            if (key === id) return row?.id === id && boundDelivery(chat, original) === row
          }
          return false
        }
        const queue = new Map<ChatDraft, BeforeFirst['rows'][number]>()
        let sealed = false
        const stage = (draft: ChatDraft, id: string = window.crypto.randomUUID()) => {
          if (sealed || !same() || !queued(draft,id) || (interrupted() && !registered(draft,id)) ||
              !(draft.text.trim() || draft.attachments.length) || !id.trim() || queue.has(draft) ||
              [...queue.values()].some(r => r.id === id)) return
          const row = Object.freeze({ id, attempt:1, evidence:'notDelivered' as const, intent:'closed' as const,
            text:draft.text, hasImage:draft.attachments.some(a=>a.kind==='image'), ...notesOf(draft), ...(task ? {taskPrompt:false} : {}) })
          queue.set(draft,row)
          return row
        }
        let retry: {draft?:string; waiting:readonly ChatDraft[]} | undefined
        const cancel = () => {
          retry = undefined
          if (generation === epoch) { forgetInitial(); epoch++ }
        }
        const hold = (waiting: readonly ChatDraft[], draft?:string, written?: ChatDraft & { id: string }): 'saved' | 'unavailable' | 'unsaved' => {
          const store = this.deps.sessionState
          const rows = [...queue.values()]
          const stopped = () => !!retry && unissued && valid() && sameCard() && this.unissuedRuns.has(record) &&
            attached() && current() === obj && this.runs.get(record.id) === run && run.chat === chat &&
            run.record === record && tab.id === record.id && tab.runId === record.id && tab.record === record &&
            tab.conversation === chat && tab.host === host && tab.origin === origin && origin.project === project &&
            !origin.bot && !record.origin?.bot && record.origin?.project === project && record.host === host &&
            !record.sessionId && !chat.sessionId && !tab.sessionId && run.exited && record.status === 'stopped' &&
            !this.closedRuns.has(record.id) && !chat.deliveries.some(r=>r.handed) &&
            retry.draft === draft && retry.waiting.length === waiting.length && retry.waiting.every((d,i)=>d === waiting[i])
          if (!store?.saveBeforeFirst || !(stopped() || same()) || (!rows.length && !first) || waiting.length !== rows.length ||
              (draft !== undefined && typeof draft !== 'string') ||
              (!stopped() && chat.deliveries.length && (chat.deliveries.length !== rows.length + (first ? 1 : 0) || waiting.some((d,i)=>!queued(d,rows[i].id)))) ||
              waiting.some((d,i) => queue.get(d) !== rows[i] || d.text !== rows[i].text ||
                d.attachments.some(a=>a.kind==='image') !== rows[i].hasImage)) return 'unavailable'
          if (unissued) {
            this.holdingInitial.add(record)
            this.retryInitial.add(record.id)
            if (retry && retry.draft !== draft) return 'unavailable'
            retry ??= {draft,waiting:waiting.slice()}
          }
          sealed = true
          if (!store.matchesRun?.(record)) store.flush()
          // Stopped runs are intentionally absent from snapshots. Only the retained,
          // still mounted original and the exact frozen input can retry that local write.
          if (!(stopped() || (same() && store.matchesRun?.(record))) || !store.absentThread?.(owner) ||
              store.readClosed?.()?.some(r => ('owner' in r ? r.owner.runId : r.runId) === record.id) !== false) return 'unavailable'
          if (first) rows.unshift({id:first.id, attempt:1, evidence:'notDelivered', intent:'closed', text:first.text, hasImage:false, taskPrompt:true})
          if (written) rows.push(rowOfWritten(written, owner.taskPath))
          const status = store.saveBeforeFirst({ owner,
            unissued: unissued ? true : undefined, revision:1, rows, draft, ...this.elsewhere(record.cwd) })
          if (status === 'saved') {
            this.closedRuns.add(record.id)
            this.retryInitial.delete(record.id)
            cancel()
            if (run.exited) this.releaseRun(record.id)
          }
          return status
        }
        const ticket = { stage, hold, cancel }
        if (unissued && !task && project === undefined) {
          boundInitial = record
          this.beforeLeave.set(record, () => {
            if (sealed || queue.size || !interrupted() || !same() || originalQueue()?.ticket !== ticket) return
            const pane = screen as Partial<Pick<import('../ui/chat/ChatView').ChatView, 'openChatTabs'>>
            const tabs = pane.openChatTabs?.().filter(t => t.record?.id === record.id || t.conversation === chat)
            if (tabs?.length !== 1) return
            const t = tabs[0]
            if (t.record !== record || t.conversation !== chat || t.host !== host || t.sessionId || t.resuming ||
                !t.draft || t.draft.attachments.length) return
            const waiting = chat.queue
            for (const draft of waiting) {
              const id = boundDelivery(chat, draft)?.id
              if (!id || !stage(draft, id)) return
            }
            if (hold(waiting, t.draft.text || undefined) !== 'saved' || !view.host) return
            // The copy has the text now. In its box too, it would keep the copy from being opened.
            const saved = readDraft(view.host.app, 'run:' + record.id)
            if (saved.text) writeDraft(view.host.app, { ...saved, text: '' }, saved)
          })
        }
        return ticket
      }
      return { bind }
    }
    const begin = (obj:object) => beginFor(obj)
    const bindTask = (obj:object, task:AiRunRecord) => beginFor(obj,task)?.bind(obj,task)
    let items = new WeakMap<object, BeforeFirst>()
    const enumerated = new Set<string>()
    let picked: {value:BeforeFirst; snapshot:string; generation:object; tab?:object; rows:readonly object[]} | undefined
    const choices = AiTaskManager.firstChoices.get(app) ?? new Map<string,object>()
    AiTaskManager.firstChoices.set(app,choices)
    let invalidate: (()=>void) | undefined
    const forget = () => {
      invalidate?.()
      if (picked && choices.get(picked.value.owner.tabId) === picked.generation) choices.delete(picked.value.owner.tabId)
      picked = undefined
    }
    const currentEntry = (value:BeforeFirst) => {
      const store = this.deps.sessionState
      const closed = store?.readClosed?.()
      return (!value.owner.taskPath || !!this.cardFile(value.owner)) && !!closed && (!value.targetRun || !closed.some(r=>('owner' in r?r.owner.runId:r.runId) === value.targetRun)) &&
        store?.absentThread?.(value.owner) === true &&
        store.readBeforeFirst?.()?.some(e=>JSON.stringify(e)===JSON.stringify(value)) === true
    }
    const pending = (scope: {host:string;project?:string}) => {
      const page = JSON.stringify([scope.host,scope.project])
      if (enumerated.has(page)) { items = new WeakMap(); enumerated.clear() }
      enumerated.add(page)
      const unavailable = () => { forget(); items = new WeakMap(); return undefined }
      if (!attached()) return unavailable()
      this.retryReceiptCleanup()
      const entries = this.deps.sessionState?.readBeforeFirst?.()
      if (!entries) return unavailable()
      const result = []
      for (const e of entries) {
        const o = e.owner
        if (o.host !== scope.host || o.project !== scope.project || o.surface !== 'right' || o.bot || e.botId || e.botCreatedAt) continue
        // One that its task cannot be found for hides no other.
        if (o.taskPath && !this.cardFile(o)) continue
        // The copy with the number is let go of first: it is never offered from both.
        if (!e.targetRun && this.numberedCopyOf(e)) continue
        if (e.targetRun && this.deps.sessionState?.readClosed?.()?.some(r => ('owner' in r ? r.owner.runId : r.runId) === e.targetRun)) continue
        if (!currentEntry(e)) return unavailable()
        const draftOnly = o.taskPath && !e.rows.some(row => row.taskPrompt === false)
        if (draftOnly && !e.draft) continue
        const item = Object.freeze({ tabId:o.tabId, runId:o.runId, revision:e.revision, count:draftOnly ? 0 : e.rows.length })
        items.set(item,e)
        result.push(item)
      }
      return result
    }
    const recover = (item: object): BeforeFirst | undefined => {
      const chosen = items.get(item)
      items.delete(item)
      if (!chosen || !attached() || current() !== undefined || !this.deps.sessionState?.absentThread?.(chosen.owner)) return
      if (!currentEntry(chosen)) return
      forget()
      const generation = {}
      choices.set(chosen.owner.tabId,generation)
      picked = {value:chosen,snapshot:JSON.stringify(chosen),generation,rows:chosen.rows.slice()}
      return chosen
    }
    const prepareFirst = (value: BeforeFirst, obj: object, row: BeforeFirst['rows'][number], shown?: ChatChoice) => {
      invalidate?.()
      const selection = picked
      const store = this.deps.sessionState
      const tab = obj as { kind?:string; id?:string; runId?:string; host?:string; recovery?:object }
      if (!selection || value !== selection.value || selection.snapshot !== JSON.stringify(value) ||
          !selection.rows.includes(row) || !value.rows.includes(row) || !value.unissued || value.targetRun ||
          value.owner.sessionId || row.hasImage !== false ||
          (value.owner.taskPath && row.taskPrompt !== false) ||
          value.rows.some(r => r.evidence !== 'notDelivered') ||
          !store?.changeBeforeFirst || !store.writeClosed || (selection.tab && selection.tab !== obj)) return
      const trial = store.isTrialBeforeFirst?.(value) === true
      const nextAttempt = row.attempt + 1
      if ((!trial && (value.revision !== 1 || row.attempt !== 1 || row.intent !== 'closed')) ||
          !Number.isSafeInteger(value.revision + 2) || !Number.isSafeInteger(nextAttempt)) return
      const {owner} = value
      const enabled = () => view.host?.settings && getEnabledAiHosts(view.host.settings()).find(h=>h===owner.host)
      const host = enabled()
      const folderNow = () => value.cwd ?? this.getSessionHistory()?.folder ?? this.getVaultBasePath()
      const folder = folderNow()
      if (!host || !folder || (owner.taskPath && ((!value.cwd && folder !== this.getVaultBasePath()) || !this.isFolderAllowed(folder)))) return
      let expected = value
      let active = true
      let used = false
      let stop = () => {}
      type CloseResult = 'saved' | 'unsaved' | 'unavailable'
      let closeOpening: (() => CloseResult) | undefined
      const cancel = () => { active = false; closeOpening = undefined; stop() }
      const cancelBeforeHandoff = (): CloseResult => closeOpening?.() ?? 'unavailable'
      const selectedHere = () => picked === selection && choices.get(owner.tabId) === selection.generation &&
        this.deps.sessionState === store && attached() && enabled() === host &&
        folderNow() === folder &&
        current() === obj && tab.recovery === value && tab.host === host && tab.id === owner.runId &&
        tab.kind === 'chat' && tab.runId === owner.runId && selection.snapshot === JSON.stringify(value) &&
        value.rows.includes(row) && !this.isLeaving
      // It can be read in each of two panes, and sent only from the one there is.
      const owns = () => active &&= selectedHere() && right() && currentEntry(expected) &&
        (!trial || store.isTrialBeforeFirst?.(expected) === true)
      if (!owns()) return
      selection.tab = obj
      invalidate = cancel
      // Nothing is handed over before the copy says to which run: what ends before that is not sent.
      let giveBack = () => {}
      const send = async () => {
        if (used || !owns()) return
        used = true
        try { return await start() } finally { giveBack() }
      }
      const start = async () => {
        const reserved:BeforeFirst = {...value,revision:value.revision + 1,rows:value.rows.map(r=>r === row ?
          {...r,attempt:nextAttempt,evidence:'unknown',intent:'unverified'} : r)}
        if (!store.changeBeforeFirst?.(value,reserved)) { cancel(); return }
        expected = reserved
        const notSent: BeforeFirst = { ...reserved, revision: reserved.revision + 1, rows: reserved.rows.map(r =>
          r.id === row.id ? { ...r, evidence: 'notDelivered', intent: 'cancelled' } : r) }
        giveBack = () => {
          active = false
          if (trial) store.changeBeforeFirst?.(reserved, notSent)
        }
        if (!owns()) return
        // Start a blank conversation for this note, without replaying the
        // card action, timer or automatic prompt.
        const record = owner.taskPath ? this.launchChatSession({host,cwd:folder,name:''}, {
          args:defaultChatSessionArgs(host),prompt:'',origin:{task:owner.taskPath,project:owner.project},
        }) : await this.startAgentSession({host,cwd:folder,name:'',prompt:'',extraArgs:defaultChatSessionArgs(host),project:owner.project})
        const run = this.runs.get(record.id)
        const target = run?.chat
        if (!run || !target || run.record !== record || run.resumedChat) return
        const currentRun = (stopping = false) => this.runs.get(record.id) === run && run.chat === target && run.record === record &&
          !run.exited && record.status === (stopping ? 'stopping' : 'running') && target.host === host && record.host === host &&
          record.origin?.bot === undefined && !record.taskPath && record.origin?.project === owner.project && record.origin?.task === owner.taskPath &&
          (!owner.taskPath || (right() && !!this.cardFile(owner)))
        if (!owns() || !currentRun()) return
        if (target.phase.kind === 'opening') await new Promise<void>(resolve => {
          const off = target.onChange(()=>{ if (target.phase.kind !== 'opening' || !owns()) stop() })
          stop = () => { off(); resolve() }
          if (!trial) return
          const generation = target['generation']
          const sameOpening = () => invalidate === cancel && selectedHere() && right() && currentRun() &&
            expected === reserved && target['generation'] === generation && !record.taskId &&
            run.cwd === folder && record.cwd === folder && target['deps'].cwd === folder &&
            !target.deliveries.length && !target.queue.length
          let cancelled: BeforeFirst | undefined
          let attempted = false
          let writing = false
          closeOpening = () => {
            if (writing) return 'unavailable'
            if (!sameOpening()) { cancel(); return 'unavailable' }
            if (!cancelled) {
              if (!active || target.phase.kind !== 'opening' || target.sessionId || record.sessionId) return 'unavailable'
              // Revoke before any storage access. A late session can no longer pass owns().
              active = false
              stop()
              cancelled = notSent
            }
            writing = true
            try {
              // A failed readback can leave the exact cancellation already on disk.
              if (!attempted || !store.isTrialBeforeFirst?.(cancelled)) {
                const entries = store.readBeforeFirst?.()
                if (!entries) return 'unsaved'
                if (!entries.some(e => JSON.stringify(e) === JSON.stringify(reserved))) {
                  cancel()
                  return 'unavailable'
                }
                if (!currentEntry(reserved) || !store.isTrialBeforeFirst?.(reserved)) return 'unsaved'
                if (!sameOpening()) { cancel(); return 'unavailable' }
                attempted = true
                if (!store.changeBeforeFirst?.(reserved, cancelled)) return 'unsaved'
              }
              if (!currentEntry(cancelled) || !store.isTrialBeforeFirst?.(cancelled)) return 'unsaved'
              if (!sameOpening()) { cancel(); return 'unavailable' }
              closeOpening = undefined
              return 'saved'
            } finally {
              writing = false
            }
          }
        })
        if (active) closeOpening = undefined
        const session = target.sessionId
        if (!session || target.phase.kind !== 'idle' || !currentRun() || !owns() ||
            this.deps.chatThreads?.find(host,session) || !store.absentThread?.({...owner,sessionId:session})) return
        // Compared before the copy is tied to this chat: until then it can say again that nothing was sent.
        target.promisedMode = shown
        const reason = target.heldReason
        if (reason) {
          this.stopRun(record.id)
          return { reason, started: target.modeNow ?? { value: '', name: '' } }
        }
        const linked:BeforeFirst = {...reserved,revision:reserved.revision + 1,targetRun:record.id}
        if (!store.changeBeforeFirst?.(reserved,linked)) return
        giveBack = () => {}
        expected = linked
        const check = () => owns() && currentRun() && target.sessionId === session && record.sessionId === session &&
          !this.deps.chatThreads?.find(host,session)
        const choice = target.prepareFirstDelivery({id:row.id,text:row.text,attempt:row.attempt,evidence:'notDelivered',hasImage:false,notes:row.notes},check)
        if (!choice || !check()) return
        // The reservation survives a failed cleanup. Never re-offer it from the live run.
        this.holdingInitial.add(record)
        const off = target.onChange(() => {
          if (this.disposed || this.isLeaving) { off(); return }
          const handed = identified(target)?.find(r => r.id === row.id && r.attempt >= nextAttempt && r.handed)
          if (handed?.evidence !== 'received') {
            if (target.phase.kind === 'ended') off()
            return
          }
          off()
          this.cleanReceipt(record.id, () => this.settleFirst(run, row.id))
        })
        stop = () => choice.cancel()
        await choice.send()
        if (!target.deliveries.some(r=>r.id===row.id && r.attempt===nextAttempt)) off()
      }
      return {cancel,send,cancelBeforeHandoff}
    }

    // A draft is edited in the original copy, never in the separate draft store.
    const opened = new WeakSet<object>()
    const openRecoveryDraft = async (item: Recovery, tab: object, record: AiRunRecord, owns: () => boolean) => {
      const { runId } = item.owner
      const active = this.selected.get(runId)
      const run = this.runs.get(record.id)
      const target = run?.chat
      const saved = this.copyOf(item.owner)
      if (!active || active.tab !== tab || active.record !== record || opened.has(active) ||
          !target || !run.resumedChat || !saved?.draft || !saved.place ||
          JSON.stringify(item) !== JSON.stringify(saved)) return
      const storage = view.host?.app
      const thread = this.deps.chatThreads?.find(saved.owner.host, saved.owner.sessionId)
      if (!storage || !thread || thread.id !== runId) return
      const { folder, cwd } = saved.place
      let expected = saved
      let valid = true
      let busy = false
      const cancel = () => { valid = false }
      const selected = () => {
        try {
          valid = valid && attached() && current() === tab && this.shownBy.get(tab) === screen &&
            this.selected.get(runId) === active && active.valid() && owns() && run.chat === target &&
            this.getVaultBasePath() === folder && run.cwd === cwd && record.cwd === cwd && target['deps'].cwd === cwd &&
            target['client']?.currentSessionId === saved.owner.sessionId && !this.pendingClose.has(runId) &&
            !this.receiptCleanup.has(copyKey(saved.owner)) && !readDraft(storage, threadKey(thread.host, thread.sessionId)).text
        } catch { cancel() }
        return valid
      }
      const currentVersion = () => {
        valid = selected() && this.currentRows()?.some(r => JSON.stringify(r) === JSON.stringify(expected)) === true
        return valid
      }
      if (!currentVersion() || !await this.checkRecoveryTarget(expected) || !currentVersion() || opened.has(active)) return
      opened.add(active)
      const read = () => currentVersion() ? expected.draft : undefined
      const save = async (text: string) => {
        if (busy || !text.trim() || !currentVersion()) return false
        busy = true
        try {
          if (!await this.checkRecoveryTarget(expected) || !currentVersion()) return false
          if (text === expected.draft) return true
          const next = { ...expected, revision: expected.revision + 1, draft: text }
          if (this.deps.sessionState?.writeClosed?.(next) !== 'saved') return false
          expected = next
          return currentVersion()
        } finally { busy = false }
      }
      const send = async (text: string, confirmedTextOnly = false) => {
        if (busy || !text.trim() || !currentVersion() ||
            (expected.draftHadAttachments !== false && confirmedTextOnly !== true)) return false
        busy = true
        try {
          const id = window.crypto.randomUUID()
          const row: Recovery['rows'][number] = { id, text, attempt: 1, hasImage: false, intent: 'closed',
            evidence: 'notDelivered', ...(expected.owner.taskPath ? {taskPrompt: false} : {}) }
          const choice = this.prepareRecovery(runId, expected.revision, id, 1, undefined, { row, saved: expected, selected })
          if (!choice?.send) return false
          await choice.send()
          return target.deliveries.some(d => d.id === id && d.attempt === 2 && d.handed)
        } finally { cancel() }
      }
      return { read, save, send, cancel }
    }

    // Also those that are finished or gone, which the pane does not know.
    const projects = () => this.deps.sessionState?.readBeforeFirst?.()?.flatMap(({ owner: { project } }) => project ?? []) ?? []
    return { select, begin, bindTask, projects, pending, recover, prepareFirst, openRecoveryDraft, release: () => { forgetInitial(); forget(); epoch++; items = new WeakMap(); release() },
      dispose: () => { forgetInitial(); forget(); lifetime.retired = true; release() } }

  }

  draftGrant(tab: object, grant: object): object | undefined {
    for (const active of this.selected.values()) {
      if (active.grant !== grant || active.tab !== tab) continue
      try {
        if (active.valid()) return active.generation
      } catch { /* An unreadable owner is not a grant. */ }
      active.revoke()
      return
    }
    return
  }

  private static readonly busyThreads = new Map<string, Set<ChatConversation>>()
  // The past chat that a conversation goes on with, and the note it was of at that time.
  private readonly resumedOrigins = new WeakMap<ChatConversation, { thread: ChatThread; file?: TFile }>()
  private readonly pendingClose = new Map<string, Recovery>()
  private readonly closedRuns = new Set<string>()
  // The runs that ended, for a tab that still has the chat of one and asks again to keep its words.
  private readonly endedRuns = new WeakMap<ChatConversation, InternalRun>()
  private readonly stoppedPast = new Set<InternalRun>()
  /** Every chat that ■ of its run ended: what waits in one is on screen, and Obsidian may end before it is in a copy. */
  private readonly stopped = new Set<InternalRun>()
  private goesBack?: string
  private readonly sources = new Map<string, { chat: ChatConversation; thread?: ChatThread; earlier?: Set<string> }>()
  private readonly proofs = new WeakMap<AiStreamEvent, Receipt>()
  private readonly owners = new WeakMap<InternalRun, Owner>()
  private cancelChoice?: () => void

  private ownerOf(run: InternalRun): Owner {
    const { id, host, origin, sessionId, taskPath, taskId } = run.record
    return { runId: id, tabId: id, host, surface: origin?.bot ? 'bot' : 'right',
      project: origin?.project, bot: origin?.bot, taskPath: taskPath || undefined, taskId, sessionId }
  }

  private rememberPast(run: InternalRun, thread?: ChatThread): void {
    const { chat, record } = run
    if (!chat || !run.resumedChat || !thread || thread.bot || this.resumedOrigins.has(chat)) return
    const file = this.cardFiles.get(record) ??
      (thread.task === undefined ? undefined : this.deps.app.vault.getAbstractFileByPath?.(thread.task))
    this.resumedOrigins.set(chat, { thread, file: file instanceof TFile ? file : undefined })
    const folder = this.getVaultBasePath()
    if (!folder || !record.cwd || this.recoveryFolders.has(thread)) return
    this.recoveryFolders.set(thread, { id: thread.id, host: thread.host, session: thread.sessionId, folder, cwd: record.cwd })
  }

  /** Whose words are kept when a chat is closed: its own, or those of the past chat it goes on with. */
  private ownerAtClose(run: InternalRun): Owner {
    const past = run.chat && this.resumedOrigins.get(run.chat)
    if (!past) return this.ownerOf(run)
    const { thread, file } = past
    return { ...this.ownerOf(run), runId: thread.id, tabId: thread.id, project: thread.project, taskPath: thread.task,
      taskId: thread.task !== undefined && file ? this.readTaskId(file) : undefined }
  }

  // The task index may finish after the manager starts. A deferred lookup
  // must still prove the original file, even if a copy has the same task id.
  private readonly deferredCards = new Map<string, ChatThread>()

  /** Check the prompt's owner before stopping the task timer for a thread close. */
  canKeepThreadPrompt(owner: Owner): boolean {
    return this.original(owner)
  }

  rememberCheckedQueue(chat: ChatConversation): void {
    const thread = this.resumedOrigins.get(chat)?.thread
    if (!thread?.task || thread.bot || !chat.queue.length) return
    const copy = this.copyOf({ runId: thread.id, sessionId: thread.sessionId })
    const source = copy && this.sources.get(copyKey(copy.owner))
    if (copy?.place && source?.thread === thread && chat.deliveries.some(row => chat.transferredFrom(row) === source.chat &&
        copy.rows.some(saved => saved.id === row.id && saved.attempt === row.attempt && saved.taskPrompt === false))) {
      this.deps.chatThreads?.rememberCard(thread, this.issuedCardKey(copy.owner, thread, copy.place))
    }
  }

  private original(owner: Owner, closed = false): boolean {
    if (owner.surface !== 'right' || owner.bot !== undefined) return false
    const deferred = this.deferredCards.get(copyKey(owner))
    if (deferred && (!owner.taskPath || this.deps.chatThreads?.find(owner.host, owner.sessionId) !== deferred)) return false
    const thread = this.deps.chatThreads?.find(owner.host, owner.sessionId)
    const origin = closed && thread?.checkedCard && this.recoveryFolders.get(thread)
    const file = owner.taskPath && this.deps.app.vault.getAbstractFileByPath?.(owner.taskPath)
    const noteId = file instanceof TFile ? this.readTaskId(file) : undefined
    const detached = origin && owner.taskPath && owner.taskId && origin.folder === this.getVaultBasePath() &&
      thread.host === owner.host && thread.sessionId === owner.sessionId &&
      thread.checkedCard === this.issuedCardKey(owner, thread, origin) && (file === null || (noteId && noteId !== owner.taskId)) &&
      this.deps.listTaskNotes?.().every(note => this.readTaskId(note) !== owner.taskId) &&
      !this.isHeldByAnotherNote({ taskPath: owner.taskPath, taskId: owner.taskId })
    if (owner.taskPath && !detached) {
      if (!(file instanceof TFile) || !owner.taskId || noteId !== owner.taskId) return false
      const meta = this.deps.app.metadataCache.getFileCache(file)?.frontmatter
      // A ready index can also point to a replacement with identical metadata.
      if (deferred || closed) {
        const card = deferred ?? this.deps.chatThreads?.find(owner.host, owner.sessionId)
        if (!card) return false
        // The AI and the folder are those of the chat, whatever the note says now.
        const place = this.recoveryFolders.get(card)
        if (!place || place.folder !== this.getVaultBasePath() || file.path !== owner.taskPath ||
            this.isHeldByAnotherNote({taskPath:owner.taskPath,taskId:owner.taskId})) return false
        if (!this.isOnlyTaskNote(file, owner.taskId) ||
            !this.isCardOf(file, copyKey(owner), this.issuedCardKey(owner, card, place))) return false
      }
      // The chat stays in the project it was started in, wherever its task goes.
      if (this.chatOriginOf(file, meta).bot !== owner.bot) return false
    }
    if (!owner.sessionId) return !owner.taskPath
    if (this.deps.chatThreads && (!thread || thread.id !== owner.runId || thread.project !== owner.project ||
        thread.task !== owner.taskPath || thread.bot !== owner.bot)) return false
    return this.deps.sessionState?.matchesThread?.(owner) === true
  }

  private capture(run: InternalRun): void {
    // The tab of a chat gone on with keeps what waits. What only may have arrived is not a reason to keep that tab.
    const { chat, record } = run
    if (!chat || run.exited || this.closedRuns.has(record.id) || this.pendingClose.has(record.id)) return
    if (!run.resumedChat || (chat.queue.length && chat.queue.every(draft => draft.deliveryWarning))) {
      this.prepareChatClose(this.ownerOf(run), undefined, 'stopped')
      return
    }
    // A resumed project thread may have no history of a prompt still awaiting its first reply.
    const thread = this.resumedOrigins.get(chat)?.thread
    if (chat.queue.length || !thread?.project || thread.task || thread.bot || thread.goal || thread.role === 'coordinator' || record.taskPath) return
    const left = chat.deliveries.filter(row => row.evidence !== 'received')
    if (!left.length || !left.every(row => row.handed && row.evidence === 'unknown')) return
    this.prepareChatClose({ ...this.ownerAtClose(run), runId: record.id }, undefined, 'stopped')
  }

  /** Only the tab of a past chat that was stopped keeps what waits, and it goes with Obsidian. */
  private captureStopped(isWindowGone = false): void {
    this.retryReceiptCleanup()
    for (const { view } of (this.deps.app as App).workspace?.getLeavesOfType?.(VIEW_TYPE_AI_CHAT) ?? []) {
      try { (view as Partial<Pick<import('../ui/chat/ChatView').ChatView, 'keepUnnumbered'>>).keepUnnumbered?.(true) } catch { /* Each stays where it was. */ }
    }
    for (const run of this.runs.values()) {
      try { this.keepWithCopy(run) } catch { /* Each stays where it was. */ }
    }
    for (const run of this.stoppedPast) {
      const { chat, record } = run
      // While the pane stays, what is on screen of it goes back to its box, and to that alone.
      this.goesBack = isWindowGone ? undefined : chat?.unsentId
      try {
        if (chat?.queue.length || this.pendingClose.has(record.id) || (isWindowGone && chat?.undelivered)) this.prepareChatClose({ ...this.ownerAtClose(run), runId: record.id }, undefined, 'stopped', chat)
      } catch { /* Each stays where it was. */ }
      this.goesBack = undefined
    }
  }

  /** Its pane closes: nothing looks at the tab after this. `onlyUnsaved`: what ■ could not keep, and nothing else. */
  keepStopped(chat: ChatConversation, onlyUnsaved = false): 'saved' | 'unsaved' | 'unavailable' | undefined {
    const run = [...this.stoppedPast].find((each) => each.chat === chat)
    if (!run || !(this.pendingClose.has(run.record.id) || (!onlyUnsaved && chat.queue.length))) return
    return this.prepareChatClose({ ...this.ownerAtClose(run), runId: run.record.id }, undefined, 'stopped', chat)
  }

  /** ■ kept what waited. What was written after it goes to the same copy. */
  private addToCopy(asked: Owner, text = '', hadAttachments?: boolean, written?: ChatDraft & { id: string }): 'saved' | 'unsaved' | 'unavailable' {
    // The copy of a past chat has the number of that, not of the run or the tab that went on with it.
    const { id = asked.runId } = this.deps.chatThreads?.find(asked.host, asked.sessionId) ?? {}
    const input = { ...asked, runId: id, tabId: id }
    const copy = this.disposed || this.isLeaving ? undefined : this.copyOf(input)
    if (!copy || (Object.keys({ ...copy.owner, ...input }) as (keyof Owner)[]).some(key => copy.owner[key] !== input[key] &&
      (input.taskPath || !key.startsWith('task')))) return 'unavailable'
    if (written) this.sources.get(copyKey(input))?.earlier?.add(written.id)
    if (written && !copy.rows.some(({ id }) => id === written.id)) return this.deps.sessionState?.writeClosed?.({ ...copy,
      revision: copy.revision + 1, rows: [...copy.rows, rowOfWritten(written, copy.owner.taskPath)] }) ?? 'unavailable'
    if (!text || copy.draft === text) return 'saved'
    return this.deps.sessionState?.writeClosed?.({ ...copy, revision: copy.revision + 1, draft: [copy.draft, text].filter(Boolean).join('\n'),
      draftHadAttachments: copy.draftHadAttachments || hadAttachments ? true : copy.draft ? copy.draftHadAttachments : hadAttachments }) ?? 'unavailable'
  }

  /**
   * Its AI has no conversation of that number, and took no message of the chat:
   * the copy becomes one without a number, which a new chat is sent from.
   */
  async copyWithoutNumber(item: Recovery, box?: string): Promise<string | undefined> {
    const { host, sessionId, project, taskPath, taskId } = item.owner
    const history = this.deps.sessionHistory
    const store = this.deps.sessionState
    if (!item.blank || !sessionId || !history) return
    // A conversation that cannot be read now is still there: what waits stays with it.
    if (!await history.isMissing(host, sessionId)) return
    if (this.disposed || this.isLeaving || history !== this.deps.sessionHistory || this.liveRunOf(item.owner.runId, sessionId) ||
        !this.currentRows()?.some(each => JSON.stringify(each) === JSON.stringify(item))) return
    const owner: Owner = { runId: window.crypto.randomUUID(), tabId: window.crypto.randomUUID(), host, surface: 'right', project, taskPath, taskId }
    const file = taskPath && this.deps.app.vault.getAbstractFileByPath?.(taskPath)
    if (taskPath && !(file instanceof TFile && this.cardFile(owner, file))) return
    const app = this.deps.app as App
    const written = box === undefined ? undefined : readDraft(app, box)
    const next: BeforeFirst = { owner, unissued: true, revision: 1, draft: [item.draft, written?.text].filter(Boolean).join('\n') || undefined, rows: item.rows.map(row =>
      ({ ...row, hasImage: !!row.hasImage, attempt: 1, evidence: 'notDelivered', intent: 'closed', unconfirmed: row.evidence === 'unknown' || undefined, stopped: row.intent === 'stopped' || undefined })), ...this.elsewhere(item.place?.cwd) }
    // One is there already when the copy with the number could not be let go of before.
    const earlier = store?.readBeforeFirst?.()?.find(e => !e.targetRun && e.rows.some(({ id }) => item.rows.some(row => row.id === id)))
    if (earlier && JSON.stringify([earlier.rows, earlier.draft]) !== JSON.stringify([next.rows, next.draft])) {
      // Another pane had the chat too, and left what waited in it once more: that stays in the first one, and the rest is in this one.
      const isThere = (row: Recovery['rows'][number]) => earlier.rows.some(each => each.id === row.id && (each.unconfirmed || row.evidence !== 'unknown'))
      const rest = { ...item, revision: item.revision + 1, rows: item.rows.filter(row => !isThere(row)), draft: item.draft === earlier.draft ? undefined : item.draft }
      if (rest.rows.length === item.rows.length || store?.writeClosed?.(rest.rows.length || rest.draft ? rest : goneOf(item.owner, rest.revision)) !== 'saved') return
      return rest.rows.length || rest.draft ? this.copyWithoutNumber(rest, box) : earlier.owner.runId
    }
    if (!earlier && store?.saveBeforeFirst?.(next) !== 'saved') return
    if (store?.writeClosed?.(goneOf(item.owner, item.revision + 1)) !== 'saved') return
    if (written?.text) writeDraft(app, { ...written, text: '' }, written)
    return (earlier ?? next).owner.runId
  }

  /** Whether the chats that its AI shows are without this one: it is gone, or cannot be read now. */
  async isUnlisted({ owner: { host, sessionId }, place }: Recovery): Promise<boolean> {
    const history = this.deps.sessionHistory
    if (!sessionId || !history) return false
    const only = new Set([sessionArchiveKey(host, sessionId)])
    await history.refresh()
    for (const archived of [false, true]) if ((await history.page({ folder: place?.folder ?? '', only, archived, limit: 1 })).items.length) return false
    return !await history.unlisted(host, sessionId)
  }

  /** The messages of a chat that went to a copy, and may have been sent from there. The chat can outlive its manager. */
  private static readonly copied = new WeakMap<ChatConversation, Set<string>>()

  wasCopied(chat: ChatConversation, id: string): boolean {
    return AiTaskManager.copied.get(chat)?.has(id) === true
  }

  /** The AI of the chat was stopped before it had a number: what was written in it is kept without one, or in the copy that its run left. */
  keepWithoutNumber({ runId, host, project, taskPath, taskId, cwd, isStopped }: Pick<Owner, 'runId' | 'host' | 'project' | 'taskPath' | 'taskId'> & { cwd?: string; isStopped?: boolean }, ...drafts: ChatDraft[]): 'saved' | 'unsaved' | 'unavailable' {
    const copy = this.closedRuns.has(runId) && this.deps.sessionState?.readClosed?.()?.find((e): e is Recovery => 'owner' in e && e.owner.runId === runId)
    if (copy) return this.addToCopy(copy.owner, '', undefined, { ...joinDrafts(drafts)!, id: window.crypto.randomUUID() })
    const owner: Owner = { runId: window.crypto.randomUUID(), tabId: window.crypto.randomUUID(), host, surface: 'right', project, taskPath, taskId }
    const outcome = this.deps.sessionState?.saveBeforeFirst?.({ owner, unissued: true, revision: 1,
      rows: drafts.map(draft => ({ ...rowOfWritten({ ...draft, id: window.crypto.randomUUID() }, taskPath), ...(isStopped ? { stopped: true } : {}) })), ...this.elsewhere(cwd) }) ?? 'unavailable'
    if (outcome === 'saved') this.closedRuns.add(runId)
    return outcome
  }

  /** The copy with a number that this one was made from, while it is still there. */
  private numberedCopyOf({ rows }: BeforeFirst): Recovery | undefined {
    return this.deps.sessionState?.readClosed?.()?.find((e): e is Recovery => 'owner' in e && e.blank === true &&
      e.rows.some(({ id }) => rows.some(row => row.id === id)))
  }

  prepareChatClose(input: Owner, draft?: string, detail?: boolean | 'stopped' | 'closed', ended?: ChatConversation, written?: ChatDraft & { id: string }): 'saved' | 'unsaved' | 'unavailable' {
    let draftHadAttachments = draft && typeof detail === 'boolean' ? detail : undefined
    const { runId } = input
    if (this.closedRuns.has(runId)) return this.addToCopy(input, draft, draftHadAttachments, written)
    const run = this.runs.get(runId) ?? (ended && this.endedRuns.get(ended))
    const chat = run?.chat
    const store = this.deps.sessionState
    if (this.disposed || !store?.writeClosed || !run || !chat) return 'unavailable'
    // The tab of a past chat keeps what ■ left until × is pressed on it.
    const intent = detail === 'stopped' || run.record.status === 'stopped' ? 'stopped' : 'closed'
    // Before issuance only the original ticket may hold the queue and draft.
    const pending = this.pendingClose.get(runId)
    // One that nobody knows to have arrived gives up its number when it ends. What ■ could not keep was of that number.
    if (!run.record.sessionId || (chat.sessionId !== run.record.sessionId && !(pending && run.exited && !chat.sessionId))) return 'unavailable'
    const past = this.resumedOrigins.get(chat)
    let owner = this.ownerAtClose(run)
    const asRun = JSON.stringify(owner)
    const thread = this.deps.chatThreads?.find(owner.host, owner.sessionId)
    const sameRun = () => JSON.stringify(this.ownerAtClose(run)) === asRun &&
      (!past || this.deps.chatThreads?.find(owner.host, owner.sessionId) === past.thread)
    // The view knows a past chat by the run that goes on with it, which need not be the task's own.
    const mismatch = past ? input.surface !== 'right' || !input.tabId || input.host !== owner.host || input.bot !== undefined ||
      input.project !== owner.project || input.sessionId !== owner.sessionId ||
      (input.taskPath !== undefined && input.taskPath !== owner.taskPath) ||
      (input.taskId !== undefined && input.taskId !== owner.taskId) :
      Object.entries(owner).some(([key, value]) => input[key as keyof Owner] !== value)
    const entries = store.readClosed?.()
    if (!entries || mismatch || !sameRun() || (run.resumedChat && (!past || this.isLeaving ||
        store.readBeforeFirst?.()?.some(e => e.owner.runId === owner.runId || e.targetRun === owner.runId) !== false))) return 'unavailable'
    // What an earlier close left of the same chat stays beside what this one leaves.
    const entry = entries.find(e => copyKey('owner' in e ? e.owner : e) === copyKey(owner))
    // What the copy that this chat was sent from still has goes with it. That copy is let go of only after that.
    const left = past ? undefined : this.leftOf(runId)
    const leftRows = left?.rows.map(withNumber) ?? []
    const saved = entry && 'owner' in entry ? entry : undefined
    // Closing a checked chat can leave the exact transferred rows in their original copy.
    if (past && saved && thread?.checkedCard && !this.original(saved.owner) && !draft && !written && !pending && !chat.undeliveredEach[0] &&
        chat.queue.length && this.original(saved.owner, true) && chat.queue.every(d => bound(chat, d)) &&
        identified(chat)?.every(r => (r.handed && r.evidence === 'received') || (chat.transferredFrom(r) &&
          saved.rows.some(row => row.id === r.id && row.attempt === r.attempt && row.text === r.text &&
            row.hasImage === (r.images > 0) && (row.evidence === 'unknown' || !r.handed))))) return 'saved'
    // A chat sent from the copy of a task's chat has no task of its own: the copy has.
    const card = saved?.owner ?? left?.owner
    if (card && !past) owner = { ...owner, taskPath: card.taskPath, taskId: card.taskId }
    const prior: Recovery | undefined = saved ?? (left && { owner, revision: 0, rows: leftRows, draft: left.draft })
    if (prior && ((saved && !this.original(saved.owner, true)) || (Object.keys({ ...owner, ...prior.owner }) as (keyof Owner)[])
      .some(key => prior.owner[key] !== owner[key]))) return 'unavailable'
    const earlier = new Set(prior?.rows.map(({ id }) => id).filter(id => !identified(chat)?.some(row => row.id === id)))
    const boxId = written?.id ?? (pending && this.boxRows.get(pending))
    if (boxId) earlier.add(boxId)
    const source = { chat, thread, earlier }
    if (prior?.draft) {
      draftHadAttachments = prior.draftHadAttachments || draftHadAttachments ? true : prior.draftHadAttachments
      draft = !draft || draft === prior.draft ? prior.draft : prior.draft + '\n' + draft
    }
    if (pending && run.exited && run.record.status === 'stopped') {
      // The chat may have gone on, and left a copy of its own by now.
      const isBehind = !!entry && entry.revision >= pending.revision
      if ((!isBehind && (draft !== pending.draft || draftHadAttachments !== pending.draftHadAttachments)) || !this.original(owner, true) ||
          chat.host !== owner.host || (past && !this.isLastKeep && this.liveRunOf(owner.runId, owner.sessionId)) ||
          JSON.stringify(pending.owner) !== JSON.stringify(prior?.owner ?? owner)) return 'unavailable'
      // The person may have removed some of it meanwhile, or taken it back to the box.
      const now = identified(chat)
      if (now) pending.rows = pending.rows.filter(({ id }) => earlier.has(id) || now.some(row => row.id === id))
      if (!pending.rows.length && !pending.draft) {
        this.pendingClose.delete(runId)
        return 'unavailable'
      }
      const value: Recovery = !isBehind ? pending : { ...pending, revision: entry.revision + 1,
        rows: [...pending.rows.filter(({ id }) => !saved?.rows.some(row => row.id === id)), ...saved?.rows ?? []],
        draft: [...new Set([pending.draft, saved?.draft])].filter(Boolean).join('\n') || undefined,
        draftHadAttachments: pending.draftHadAttachments || saved?.draftHadAttachments }
      if (this.drawn) { this.drawn.copy = value; return 'unsaved' }
      const result = store.writeClosed(value)
      if (result === 'saved') {
        this.closedRuns.add(runId)
        this.pendingClose.delete(runId)
        this.sources.set(copyKey(owner), source)
        AiTaskManager.copied.set(chat, new Set(pending.rows.map(({ id }) => id)))
        this.letGoOfFirst(run.record)
        this.notifyPersisted(run)
      }
      return result
    }
    const hasEnded = run.exited && chat === ended
    if ((run.exited && !hasEnded) ||
        run.record.mode !== 'chat' || (!past && !run.record.origin) || (run.record.status !== 'running' && !hasEnded) ||
        (draft !== undefined && typeof draft !== 'string')) return 'unavailable'
    if (chat.host !== owner.host || chat.sessionId !== owner.sessionId || !this.original(owner) ||
        (owner.sessionId && !(hasEnded && this.isLastKeep) &&
          this.liveRunOf(owner.runId, owner.sessionId) !== (hasEnded ? undefined : run.record))) return 'unavailable'
    const deliveries = identified(chat)
    if (!deliveries) return 'unavailable'
    const rows: Recovery['rows'][number][] = deliveries.flatMap(r => {
      if ((r.evidence === 'received' && r.handed) || r.id === this.goesBack) return []
      // A rejected steer returns the exact message to the queue. An outstanding
      // steer, a warning or a different attempt cannot establish non-delivery.
      const refused = r.handed && (r.evidence === 'notDelivered' || r.evidence === 'queued') &&
        chat.queue.some(draft => !draft.deliveryWarning && bound(chat, draft) === r)
      const evidence = r.evidence === 'received' || (r.handed && r.evidence !== 'authRefused' && !refused)
        ? 'unknown' as const : r.evidence
      // The first conversation owns the symbol even after a queue transfer.
      const source = chat['messages'].get(r.message)?.origin ? chat.transferredFrom(r) : chat
      // The task's own request is never put down as one that waits.
      const mark = owner.taskPath && (source || chat.queue.some(draft => draft.isLeft && bound(chat, draft) === r)) ? {taskPrompt: source?.isTaskPrompt(r.message) ?? false} : {}
      return [{ id: r.id, attempt: r.attempt, text: r.text, hasImage: r.images > 0, ...notesOf(chat['messages'].get(r.message)?.draft), ...mark, evidence, intent: r.intent === 'active' || (hasEnded && r.intent === 'closed') ? intent : r.intent }]
    })
    if (written) rows.push(rowOfWritten(written, owner.taskPath))
    if (!rows.length && !draft) return 'unavailable'
    const place = this.creationPlace(owner, run, left ? this.cardFile(left.owner) : undefined)
    // Without its place a copy could never be opened again.
    if (!place) return 'unavailable'
    const value: Recovery = { owner: prior?.owner ?? owner, revision: (entry?.revision ?? 0) + 1,
      // One that was handed over from the copy stays where it was in it.
      rows: [...prior?.rows.flatMap(row => earlier.has(row.id) ? [row] : rows.filter(({ id }) => id === row.id).map(now => ({ ...row, ...now }))) ?? [],
        ...rows.filter(({ id }) => !prior?.rows.some(row => row.id === id))],
      draft, draftHadAttachments, place,
      // Whether it is is looked at when the copy is opened.
      blank: chat.mayBeUnknown || undefined }
    if (pending && JSON.stringify(pending) !== JSON.stringify(value)) return 'unavailable'
    if (this.drawn) { this.drawn.copy = value; return 'unsaved' }
    this.pendingClose.set(runId, value)
    if (written) this.boxRows.set(value, written.id)
    const result = store.writeClosed(value)
    if (result === 'saved') {
      this.closedRuns.add(runId)
      this.pendingClose.delete(runId)
      this.sources.set(copyKey(owner), source)
      AiTaskManager.copied.set(chat, new Set(value.rows.map(({ id }) => id)))
      this.letGoOfFirst(run.record)
      // A reply can arrive after the snapshot but before the original turn stops.
      if (rows.some(r => r.evidence === 'unknown')) {
        const off = chat.onChange(() => {
          if (chat.phase.kind === 'ended') off()
          const delivered = identified(chat)?.filter(r => r.handed && r.evidence === 'received')
          const left = (all: Recovery['rows']) => all.filter(r => !delivered?.some(d => d.id === r.id && d.attempt === r.attempt &&
            d.text === r.text && r.hasImage === (d.images > 0)))
          if (left(rows).length === rows.length) return
          off()
          this.cleanReceipt(copyKey(owner), () => {
            if (this.disposed || this.sources.get(copyKey(owner))?.chat !== chat || chat.sessionId !== owner.sessionId ||
                !this.original(owner, true) || !sameRun()) return
            const saved = store.readClosed?.()
            if (!saved) return false
            const kept = saved.find(e => 'owner' in e && copyKey(e.owner) === copyKey(owner))
            if (!kept || !('owner' in kept)) return
            const rest = left(kept.rows)
            if (rest.length === kept.rows.length) return
            const revision = kept.revision + 1
            const next = rest.length || kept.draft ? { ...kept, rows: rest, revision } : goneOf(owner, revision)
            if (store.writeClosed?.(next) !== 'saved') return false
          })
        })
      }
    }
    return result
  }

  // A stopped run leaves the run list. Keep its creation facts on the original
  // thread, never on a continuation that merely has the same session id.
  private readonly recoveryFolders = new WeakMap<ChatThread, {
    id: string; host: AiTaskHost; session: string; folder: string; cwd: string; taskId?: string; path?: string
  }>()

  private rememberRecoveryFolder(thread: ChatThread, record: AiRunRecord): void {
    const folder = this.getVaultBasePath()
    if (!folder || !record.cwd || record.mode !== 'chat' || thread.id !== record.id ||
        thread.host !== record.host || thread.sessionId !== record.sessionId ||
        // Interrupted snapshots retain the task and cwd, but not record.origin.
        // original() checks the persisted owner and thread project on each read.
        (record.origin && thread.project !== record.origin.project) ||
        thread.task !== (record.taskPath || record.origin?.task) ||
        thread.bot) return
    this.recoveryFolders.set(thread, { id: record.id, host: record.host, session: record.sessionId,
      folder, cwd: record.cwd, taskId: record.taskId })
  }

  private issuedCardKey(owner: Owner, thread: ChatThread, place: {folder: string; cwd: string}): string {
    return JSON.stringify([owner.runId, owner.tabId, owner.host, owner.sessionId, owner.taskId,
      thread.startedAt, place.folder, place.cwd])
  }

  private creationPlace(owner: Owner, run: InternalRun, file = this.cardFiles.get(run.record)): Recovery['place'] {
    const past = run.chat && this.resumedOrigins.get(run.chat)
    if (past) file = past.file
    else if (!file && owner.taskPath) {
      // One that goes on after Obsidian was closed on it was not started from its note here.
      const now = this.deps.app.vault.getAbstractFileByPath?.(owner.taskPath)
      if (now instanceof TFile) file = now
    }
    const thread = this.deps.chatThreads?.find(owner.host, owner.sessionId)
    const origin = thread && this.recoveryFolders.get(thread)
    if (!origin || origin.id !== owner.runId || origin.host !== owner.host || origin.session !== owner.sessionId ||
        origin.folder !== this.getVaultBasePath() || origin.cwd !== run.cwd || run.record.cwd !== run.cwd ||
        run.chat?.['deps'].cwd !== run.cwd || (origin.taskId && origin.taskId !== owner.taskId)) return
    // Another note came to its place while Obsidian was open: the words are not that one's.
    if (file && owner.taskPath && this.deps.app.vault.getAbstractFileByPath?.(owner.taskPath) !== file) return
    if (file && owner.taskPath && owner.taskId && file.path === owner.taskPath &&
        !this.drawn && (past || thread?.startedAt === run.record.startedAt)) {
      this.isCardOf(file, copyKey(owner), this.issuedCardKey(owner, thread, origin), true)
    }
    if (!this.drawn) AiTaskManager.copiedNow.add(copyKey(owner))
    return { folder: origin.folder, cwd: origin.cwd }
  }

  // prepareFirst opens a blank chat. Its snapshot drops origin, but the
  // transferred card still has its marked original and the exact thread.
  private interruptedCard(entry: Recovery, thread: ChatThread, snapshot: AiRunSessionSnapshot): boolean {
    const { owner, place, rows } = entry
    const { record } = snapshot
    const init = record.events.filter(e => e.kind === 'init')
    return record.mode === 'chat' && (wasActiveBeforeRestore(record.status) || record.status === 'interrupted') &&
      !snapshot.receiptOwner && !record.viewClosed && !record.origin && record.taskPath === '' && !record.taskId &&
      record.host === owner.host && record.sessionId === owner.sessionId && record.startedAt === thread.startedAt &&
      init[init.length - 1]?.sessionId === owner.sessionId && !!place && record.cwd === place.cwd &&
      !!owner.taskPath && !!owner.taskId && owner.tabId === record.id &&
      owner.surface === 'right' && !owner.bot && owner.taskPath === thread.task && owner.project === thread.project &&
      rows.filter(row => row.taskPrompt === true).length <= 1 && this.deps.sessionState?.matchesThread?.(owner) === true
  }

  // Obsidian went away with the first message of a copy with its AI, and nothing
  // could be written then: what is left of that copy goes on with the chat.
  private moveSentCopies(): void {
    const store = this.deps.sessionState
    const folder = this.getVaultBasePath()
    for (const left of store?.readBeforeFirst?.() ?? []) {
      const { host, taskPath, taskId } = left.owner
      const thread = left.targetRun && this.deps.chatThreads?.list().find(({ id }) => id === left.targetRun)
      if (!thread || !folder || left.botId || thread.bot || thread.host !== host || thread.task !== taskPath ||
          store?.readClosed?.()?.some(e => ('owner' in e ? e.owner.runId : e.runId) === thread.id) !== false) continue
      const { id, project, sessionId } = thread
      const value: Recovery = { owner: { runId: id, tabId: id, host, surface: 'right', project, taskPath, taskId, sessionId }, revision: 1,
        rows: left.rows.map(row => row.intent === 'unverified' ? { ...withNumber(row), evidence: 'unknown', intent: 'closed' } : withNumber(row)),
        draft: left.draft, place: { folder, cwd: left.cwd ?? folder }, blank: true }
      if (store?.writeClosed?.(value) === 'saved') store.changeBeforeFirst?.(left)
    }
  }

  // Only at startup, bind a stopped owner's saved evidence to the actual thread.
  // A surviving snapshot has its own independent proof and must agree.
  private restoreClosedPlaces(snapshots: AiRunSessionSnapshot[]): void {
    for (const entry of this.deps.sessionState?.readClosed?.() ?? []) {
      if (!('owner' in entry) || !entry.place?.cwd || entry.place.folder !== this.getVaultBasePath()) continue
      const { owner, place } = entry
      const thread = this.deps.chatThreads?.find(owner.host, owner.sessionId)
      if (!owner.sessionId || !thread || thread.bot || thread.id !== owner.runId) continue
      // The run that was cut off may be of the other number of this thread.
      const matching = snapshots.filter(s => s.record.id === thread.id && (!s.record.sessionId || s.record.sessionId === owner.sessionId))
      // currentRows checks the live task and project via original() on every access.
      if (matching.length) {
        if (matching.length !== 1 || !this.interruptedCard(entry, thread, matching[0])) continue
      } else if (!this.original(owner)) {
        if (!owner.taskPath || !owner.taskId || owner.tabId !== owner.runId || owner.surface !== 'right' ||
            owner.bot || thread.task !== owner.taskPath || thread.project !== owner.project ||
            !this.deps.sessionState?.matchesThread?.(owner)) continue
        this.deferredCards.set(copyKey(owner), thread)
      }
      this.recoveryFolders.set(thread, { id: thread.id, host: thread.host, session: thread.sessionId,
        folder: place.folder, cwd: place.cwd, taskId: owner.taskId })
    }
  }

  // Listing all recoveries also cancels a pending choice. A read-back must not.
  async checkRecoveryTarget(item: Recovery): Promise<AgentSessionListItem | undefined> {
    try {
      const { host, sessionId, runId, tabId } = item.owner
      const thread = this.deps.chatThreads?.find(host, sessionId)
      const origin = thread && this.recoveryFolders.get(thread)
      const history = this.deps.sessionHistory
      if (!origin || !thread || !history || item.place?.folder !== origin.folder || item.place.cwd !== origin.cwd ||
          origin.id !== runId || tabId !== runId ||
          origin.host !== host || origin.session !== sessionId ||
          (origin.taskId && origin.taskId !== item.owner.taskId)) return
      const snapshot = JSON.stringify(item)
      const current = () => {
        const source = this.sources.get(copyKey(item.owner))
        return !this.disposed && !this.isLeaving && history === this.deps.sessionHistory &&
          this.getVaultBasePath() === origin.folder && this.deps.chatThreads?.find(host, sessionId) === thread &&
          thread.host === host && thread.sessionId === sessionId && this.recoveryFolders.get(thread) === origin &&
          (!source || (source.thread === thread && source.chat['deps'].cwd === origin.cwd)) &&
          snapshot === JSON.stringify(item) && this.currentRows()?.some(r => JSON.stringify(r) === snapshot)
      }
      if (!current()) return
      await history.refresh()
      const only = new Set([sessionArchiveKey(host, sessionId)])
      const { items } = await history.page({ folder: origin.folder, only, limit: 2 })
      const found = items[0] ?? await history.unlisted(host, sessionId)
      if (items.length > 1 || !found || found.host !== host || found.id !== sessionId || !found.path ||
          found.cwd !== origin.cwd || found.archived || !await history.canResume(found) || !current() ||
          (origin.path !== undefined && origin.path !== found.path)) return
      origin.path = found.path
      return found
    } catch { return }
  }

  private currentRows(): Recovery[] | undefined {
    const entries = this.deps.sessionState?.readClosed?.()
    if (!entries) return
    for (const entry of entries) {
      if ('owner' in entry) continue
      this.sources.delete(copyKey(entry))
      if (entry.sessionId && (this.runs.get(entry.runId)?.record.sessionId ?? entry.sessionId) !== entry.sessionId) continue
      // All of its copy was sent, and it goes on: what waits in it later is kept as well.
      const run = this.runs.get(entry.runId)
      if (run && !run.exited) continue
      this.pendingClose.delete(entry.runId)
      this.closedRuns.add(entry.runId)
    }
    return entries.flatMap(entry => {
      if (!('owner' in entry)) return []
      const { owner } = entry
      return this.original(owner, true) ? [entry] : []
    })
  }

  // Only failed local writes are retried. No consent or send operation is retained.
  private readonly receiptCleanup = new Map<string, () => false | void>()

  private cleanReceipt(runId: string, clean: () => false | void): void {
    let isDone = false
    try { isDone = clean() !== false } catch { /* It is tried again, and stops no other. */ }
    if (isDone) this.receiptCleanup.delete(runId)
    else this.receiptCleanup.set(runId, clean)
  }

  /** A copy that could not be written to when its note or project was renamed goes there now, and no copy goes anywhere else. */
  private finishRenames(): boolean {
    const store = this.deps.sessionState
    if (!store?.renames?.length) return false
    let left = store.renames
    for (; left.length; left = left.slice(1)) {
      const [{ from, to, runIds }] = left
      if (store.moveCopies?.(copy => runIds.includes(copy.owner.runId) ? movedCopy(copy, from, to) : copy) === false) break
    }
    if (left.length === store.renames.length) return false
    store.renames = left
    return true
  }

  private retryReceiptCleanup(): void {
    if (this.disposed || this.isLeaving) return
    if (this.finishRenames()) this.persistSessionStateNow()
    for (const [id, clean] of this.receiptCleanup) this.cleanReceipt(id, clean)
    // After restart the receipt is gone: a copy whose words are all in the one of the chat is let go of then.
    const store = this.deps.sessionState
    for (const left of store?.readBeforeFirst?.() ?? []) if (this.isMoved(left)) store?.changeBeforeFirst?.(left)
  }

  /** What is still in the copy that the first message of this run was sent from. */
  private leftOf(runId: string): BeforeFirst | undefined {
    const left = this.deps.sessionState?.readBeforeFirst?.()?.filter(e => e.targetRun === runId)
    return left?.length === 1 ? left[0] : undefined
  }

  /** The row of a copy that could not be written which came from the box: the chat does not know it. */
  private readonly boxRows = new WeakMap<Recovery, string>()
  /** Set while a copy is only drawn, not written. */
  private drawn?: { copy?: Recovery | BeforeFirst }
  /** Those of an earlier start that could not be written yet. */
  private unplaced: readonly KeptCopy[] = []
  private readonly keptWaiting = new WeakMap<ChatConversation, string>()

  /** Obsidian can end without a word: what waits is on this device as soon as it is another, or its AI is about to get it. */
  private keepWaiting({ chat, record }: InternalRun): boolean | undefined {
    if (record.origin?.role === 'coordinator' || !chat || this.disposed || this.isLeaving) return
    const now = JSON.stringify([chat.waiting.map(({ id, isUnknown, shown }) => [id, isUnknown, shown]), chat.queue.some(({ isHeld }) => isHeld), chat.mayBeUnknown, chat.sessionId])
    if (now === (this.keptWaiting.get(chat) ?? '[[],false,true]')) return
    this.keptWaiting.set(chat, now)
    const saved = this.persistSessionStateNow()
    // What waits is on this device already. This is for its chat to be found.
    if (this.isWithBot(record)) return saved
    if (saved) this.leaveOldNumber(chat)
    else if (!this.closedRuns.has(record.id) && !this.pendingClose.has(record.id) && chat.queue.some(({ isHeld }) => isHeld)) {
      new Notice(t('aiChat.unsent.notSaved', 'Not saved. Copy your text before leaving this pane.'))
    }
    return saved && !!this.deps.sessionState
  }

  /** A chat that its AI had nothing of goes on under another number. What it took along is saved with that, and is in no copy of the one before. */
  private leaveOldNumber({ host, sessionId, waiting }: ChatConversation): void {
    if (!sessionId || !waiting.length) return
    const ids = new Set(waiting.map(({ id }) => id))
    for (const copy of this.deps.sessionState?.readClosed?.() ?? []) {
      if (!('owner' in copy) || copy.owner.host !== host || copy.owner.sessionId === sessionId || !copy.rows.some(({ id }) => ids.has(id))) continue
      const rows = copy.rows.filter(({ id }) => !ids.has(id))
      const revision = copy.revision + 1
      this.deps.sessionState?.writeClosed?.(rows.length || copy.draft ? { ...copy, rows, revision } : goneOf(copy.owner, revision))
    }
  }

  /** What waits in it and is in no copy. */
  private waitingOf({ chat, record }: InternalRun): readonly Waiting[] | undefined {
    if (record.origin?.role === 'coordinator') return
    // Of a Bot only what an earlier release left here. It stays until its message is over.
    if (!chat || this.disposed || this.isLeaving || this.isWithBot(record)) return record.waiting
    const waiting = this.closedRuns.has(record.id) ? [] : chat.waiting.filter(({ id }) => !this.wasCopied(chat, id))
    const kept = waiting.length ? [...this.deps.sessionState?.readClosed?.() ?? [], ...this.deps.sessionState?.readBeforeFirst?.() ?? []] : []
    const rows = waiting.filter(({ id }) => !kept.some(each => 'owner' in each && (!each.owner.sessionId || each.owner.sessionId === chat.sessionId) && each.rows.some(row => row.id === id))).map((draft): Waiting => ({
      id: draft.id, attempt: draft.attempt, text: draft.text, evidence: draft.isUnknown ? 'unknown' : 'notDelivered', intent: 'stopped',
      ...(draft.hadImages || draft.attachments.some(({ kind }) => kind === 'image') ? { hasImage: true } : {}), ...notesOf(draft), ...(draft.shown ? { shown: true } : {}) }))
    return rows.length ? rows : undefined
  }

  /** Of a run that an earlier release left, only the list of the chats may know it. */
  private botOf({ mode, host, sessionId, origin }: AiRunRecord): string | undefined {
    if (mode !== 'chat' || origin?.role === 'coordinator') return undefined
    return origin?.bot ?? this.deps.chatThreads?.find(host, sessionId)?.bot
  }

  /** Its AI did not know of the chat before Obsidian was gone: what was written in it is all that tells that it is with a Bot. */
  private readonly knownByWords = new WeakSet<AiRunRecord>()

  isWithBot(record: AiRunRecord): boolean {
    return this.botOf(record) !== undefined || this.knownByWords.has(record)
  }

  /** The Bots of this vault were read: those chats are with one of them again. */
  botsKnown(): void {
    for (const { record } of this.runs.values()) {
      const room = this.knownByWords.has(record) ? roomOfWordsIn(this.deps.app as App, record.id) : undefined
      if (room === undefined || record.origin?.bot === room) continue
      // Its tab has the same one.
      Object.assign(record.origin ??= {}, { bot: room })
      this.notifyChange(record)
    }
  }

  private ownerOfWords(record: AiRunRecord): BotWordOwner {
    const room = this.botOf(record)
    if (room === undefined) return botWords(this.deps.app as App).all().find(({ chat }) => chat.id === record.id)?.bot ?? { room: '' }
    const thread = this.deps.chatThreads?.find(record.host, record.sessionId)
    return { room, at: thread ? thread.startedAt : record.startedAt }
  }

  private wordsOf({ record }: InternalRun): WrittenWords | undefined {
    if (!this.isWithBot(record) || record.host === 'shell') return undefined
    const { host } = record
    return botChatWords(this.deps.app as App, (isGiven) => {
      const { chat } = this.runs.get(record.id) ?? {}
      const sessionId = chat?.sessionId ?? record.sessionId
      // Before its AI was given anything, nothing leads to the chat by that number.
      return { id: this.deps.chatThreads?.find(host, sessionId)?.id ?? record.id, host, ...(sessionId && (isGiven || !chat?.isBlank) ? { sessionId } : {}) }
    }, () => this.ownerOfWords(record))
  }

  /** The messages that an earlier release left, and that are over now, are not in its places any more. */
  private withoutOver(snapshots: AiRunSessionSnapshot[]): BotWord[] {
    const store = this.deps.sessionState
    const over = snapshots.some(({ record }) => this.isWithBot(record)) || this.unplaced.some(({ copy }) => copy.owner.bot)
      ? botWords(this.deps.app as App).all().filter(({ state }) => state.kind === 'done') : []
    if (!store || !over.length) return []
    const isOverRow = ({ id }: Row): boolean => over.some(({ from }) => from?.rowId === id)
    for (const { record } of snapshots) {
      const left = record.waiting?.filter((row) => !isOverRow(row))
      record.waiting = left?.length ? left : undefined
      if (over.some(({ from }) => from?.kind === 'undelivered' && from.runId === record.id)) record.undelivered = undefined
      const run = this.runs.get(record.id)
      if (run) Object.assign(run.record, { waiting: record.waiting, undelivered: record.undelivered })
    }
    const unplaced = this.unplaced.flatMap((each) => {
      const rows = each.copy.rows.filter((row) => !isOverRow(row))
      return rows.length === each.copy.rows.length ? [each] : rows.length || each.copy.draft ? [{ ...each, copy: { ...each.copy, rows } }] : []
    })
    store.copies = [...unplaced, ...(store.copies ?? []).filter((each) => !this.unplaced.includes(each))]
    this.unplaced = unplaced
    return over
  }

  /** What an earlier release left with the runs of the Bots, for as long as it is not with the words to them on this device. */
  private leftWithRuns: KeptCopy[] = []

  /** Of that, what would be gone with the run: it was let go of, or there is no room for it. Every save comes through here. */
  private keepLeftWithRuns(snapshots: AiRunSessionSnapshot[], store: NonNullable<AiTaskManagerDeps['sessionState']>): void {
    const words = botWords(this.deps.app as App)
    this.leftWithRuns = this.leftWithRuns.filter(({ copy }) => copy.rows.some(({ id }) => !words.isKept(id)))
    if (!this.leftWithRuns.length) return
    let saved: { runs?: { record: AiRunRecord }[] } = {}
    const trial = new AiRunSessionStateStore({ loadLocalStorage: () => null, saveLocalStorage: (_key, value) => void (saved = value as typeof saved) }, { putOnDisk: () => undefined })
    const copies = store.copies ?? []
    trial.copies = [...copies, ...this.leftWithRuns]
    trial.renames = store.renames ?? []
    trial.saveNow(snapshots.map((snapshot) => ({ ...snapshot, record: { ...snapshot.record } })))
    const there = new Set((saved.runs ?? []).flatMap(({ record }) => rowsLeftIn(record).map(({ id }) => id)))
    store.copies = [...copies, ...this.leftWithRuns.flatMap(({ runId, copy }) => {
      const rows = copy.rows.filter(({ id }) => !there.has(id) && !words.isKept(id))
      return rows.length ? [{ runId, copy: { ...copy, rows } }] : []
    })]
  }

  /** Before anything can become of the runs. Whose the words are is known later, and they are in their chats until then. */
  private takeLeftToBots(snapshots: AiRunSessionSnapshot[]): void {
    this.leftWithRuns = snapshots.flatMap(({ record }): KeptCopy[] => {
      const bot = this.botOf(record)
      const rows = bot === undefined ? [] : rowsLeftIn(record)
      const owner = { runId: record.id, tabId: record.id, surface: 'bot' as const, host: record.host, bot, sessionId: record.sessionId }
      return rows.length ? [{ runId: record.id, copy: { owner, revision: 1, rows } }] : []
    })
    if (this.leftWithRuns.length || this.deps.sessionState?.copies?.some(({ copy }) => copy.owner.bot)) takeWordsBefore(this.deps.app as App)
  }

  /** The copy that leaving would write for this chat now, where its record alone could not lead back to its words. */
  private drawCopy(run: InternalRun): KeptCopy[] {
    const { chat, record } = run
    if (record.origin?.role === 'coordinator' || this.isWithBot(record)) return []
    const rows = this.waitingOf(run)
    const isStopped = this.stopped.has(run) && record.status === 'stopped'
    // Its AI may have nothing of a chat that it did not answer in, and a stopped run has no record.
    if (!chat || this.disposed || this.isLeaving || this.closedRuns.has(record.id) ||
        (isStopped && !rows && !this.pendingClose.has(record.id) && !chat.mayBeUnknown)) return []
    const drawn: { copy?: Recovery | BeforeFirst } = this.drawn = {}
    const isLast = this.isLastKeep
    try {
      if (!isStopped) this.keepWithCopy(run)
      else if (record.sessionId) {
        this.isLastKeep = true
        this.prepareChatClose({ ...this.ownerAtClose(run), runId: record.id }, undefined, 'stopped', chat)
      } else {
        const { taskPath: was, taskId, ...rest } = this.ownerOf(run)
        const taskPath = run.movedTo || was
        drawn.copy = { owner: { ...rest, runId: window.crypto.randomUUID(), tabId: window.crypto.randomUUID(), taskPath, taskId }, unissued: true, revision: 1,
          rows: (rows ?? []).map(row => ({ ...rowOfWritten({ text: row.text, attachments: row.notes ?? [], id: row.id }, taskPath), hasImage: !!row.hasImage, stopped: true })), ...this.elsewhere(record.cwd) }
      }
    } catch { /* It stays as it was. */ } finally {
      this.drawn = undefined
      this.isLastKeep = isLast
    }
    // No copy can be made of it yet. Its words are kept all the same.
    const copy = drawn.copy ?? (isStopped && rows ? { owner: this.ownerAtClose(run), revision: 1, rows: rows.map(({ shown: _, ...row }) => row) } : undefined)
    return copy ? [{ runId: record.id, copy }] : []
  }

  /** Obsidian ended before these were written. One that is there already is not written again. Returns whether it is there now. */
  private placeCopy({ copy }: KeptCopy, isCutOff: boolean, isPlacedNow: boolean): boolean {
    const store = this.deps.sessionState
    const closed = store?.readClosed?.()
    const first = store?.readBeforeFirst?.()
    if (!closed || !first || copy.owner.bot) return false
    const { runId } = copy.owner
    const rows = copy.rows.filter(({ id }) => ![...closed, ...first].some(e => 'owner' in e && !('targetRun' in e && e.targetRun === runId) && e.rows.some(row => row.id === id)))
    if (!rows.length && !copy.draft) return true
    if ('unissued' in copy) return store?.saveBeforeFirst?.({ ...copy, rows: copy.rows.filter(row => rows.includes(row)) }) === 'saved'
    const { sessionId, host } = copy.owner
    if (!('place' in copy) || !copy.place || !sessionId) return false
    const entry = closed.find(e => copyKey('owner' in e ? e.owner : e) === copyKey(copy.owner))
    const isOlder = !!entry && entry.revision >= copy.revision
    if (isOlder && !('owner' in entry)) return true
    const app = this.deps.app as App
    // Nobody could go on with that chat: what was being written in it goes along.
    const box = isCutOff && copy.blank ? readDraft(app, threadKey(host, sessionId)) : undefined
    const drafts = [entry && 'owner' in entry && isOlder ? entry.draft : undefined, copy.draft, box?.text]
    // Another run of the same chat may have left one too. Nobody knows what became of these since: they are not said to be unsent.
    const all = isOlder && 'owner' in entry ? { ...entry, revision: entry.revision + 1, rows: [...entry.rows, ...rows.map(row => ({ ...row, evidence: isPlacedNow ? row.evidence : 'unknown' as const }))] } : copy
    if (store?.writeClosed?.({ ...all, draft: [...new Set(drafts)].filter(Boolean).join('\n') || undefined }) !== 'saved') return false
    if (box?.text) writeDraft(app, { ...box, text: '' }, box)
    return true
  }

  private placeCopies(snapshots: AiRunSessionSnapshot[]): boolean {
    const kept = this.deps.sessionState?.copies ?? []
    const placed = new Set<string>()
    this.unplaced = kept.filter(each => {
      const cutOff = snapshots.find(({ record }) => record.id === each.runId)?.record
      if (!this.placeCopy(each, !!cutOff, placed.has(copyKey(each.copy.owner)))) return !cutOff || !!each.copy.owner.bot
      placed.add(copyKey(each.copy.owner))
      if (cutOff) {
        cutOff.waiting = undefined
        // As when it is closed: the copy has what its AI may not have.
        cutOff.events = messagesOf(cutOff.events).flatMap(list => (list[0]?.kind === 'user-text' && !(list[0] as LocalUser).receipt ? list.filter(({ kind }) => kind === 'init') : list))
      }
      return false
    })
    return kept.length > 0
  }

  /** Obsidian is closed: the row of a copy stands for its chat then, so all that waits there has to be in it. */
  private keepWithCopy(run: InternalRun): void {
    const { record, chat } = run
    if (record.origin?.role === 'coordinator') return
    // The record of the run would show it as said, with no way to send it again.
    const isUncertain = !!(this.drawn ? chat?.waiting.some(({ isUnknown }) => isUnknown) : chat?.queue.some(({ deliveryWarning }) => deliveryWarning))
    if (!chat || run.exited || (run.resumedChat && !chat.isUnknown && !isUncertain) || this.closedRuns.has(record.id)) return
    if (this.keepUnstarted(run)) return
    const isWaiting = identified(chat)?.some(({ handed, evidence }) => !handed || evidence !== 'received')
    // Nobody could go on with the chat of a number that its AI has nothing of.
    // The task asks its own request again by itself.
    const isRefused = !!chat.sessionId && chat.mayBeUnknown &&
      identified(chat)?.some(({ evidence, message }) => evidence !== 'received' && !chat.isTaskPrompt(message)) === true
    if (!this.leftOf(record.id) && !(isWaiting && (isRefused || isUncertain || this.copyOf(this.ownerOf(run))))) return
    const app = this.deps.app as App
    const box = isRefused && chat.sessionId && !this.drawn ? readDraft(app, threadKey(record.host, chat.sessionId)) : undefined
    if (this.prepareChatClose({ ...this.ownerAtClose(run), runId: record.id }, box?.text) === 'saved' && box?.text) writeDraft(app, { ...box, text: '' }, box)
  }

  /** Without a number nothing goes on with the chat, and its AI got none of it: the copy starts one. A task asks again by itself. */
  private keepUnstarted({ record, chat }: InternalRun): boolean {
    if (!chat?.queue.length || record.sessionId || record.taskPath || record.origin?.bot || this.leftOf(record.id) || chat.deliveries.some(({ handed }) => handed)) return false
    const owner: Owner = { runId: window.crypto.randomUUID(), tabId: window.crypto.randomUUID(), host: record.host, surface: 'right', project: record.origin?.project }
    const rows = chat.queue.map(draft => rowOfWritten({ ...draft, id: bound(chat, draft)?.id ?? window.crypto.randomUUID() }))
    const copy: BeforeFirst = { owner, unissued: true, revision: 1, rows, ...this.elsewhere(record.cwd) }
    if (this.drawn) { this.drawn.copy = copy; return true }
    if (this.deps.sessionState?.saveBeforeFirst?.(copy) !== 'saved') return false
    this.closedRuns.add(record.id)
    chat.takeUndelivered()
    return true
  }

  /** The first message of a copy arrived: the chat keeps what is left of that copy as its own. */
  private settleFirst(run: InternalRun, received: string): false | void {
    const { record } = run
    const left = this.leftOf(record.id)
    const store = this.deps.sessionState
    if (!left && !store?.readBeforeFirst?.()) return false
    // A chat that was closed took it along. That copy is let go of with the rest, and never from here: this is one of them.
    if (!left || this.closedRuns.has(record.id) || this.pendingClose.has(record.id)) {
      this.holdingInitial.delete(record)
      return
    }
    const owner = { ...this.ownerOf(run), taskPath: left.owner.taskPath, taskId: left.owner.taskId }
    const rows = left.rows.filter(({ id }) => id !== received).map(withNumber)
    if ((rows.length || left.draft) && !this.isMoved(left)) {
      const place = this.original(owner) && this.creationPlace(owner, run, this.cardFile(left.owner))
      if (!place) return
      if (store?.writeClosed?.({ owner, revision: 1, rows, draft: left.draft, place }) !== 'saved') return false
    }
    if (!store?.changeBeforeFirst?.(left)) return false
    this.holdingInitial.delete(record)
  }

  /** The copy of the chat has all of it. Nothing leaves that one before this one is gone. */
  private isMoved({ targetRun, rows, draft }: BeforeFirst): boolean {
    return !!targetRun && this.deps.sessionState?.readClosed?.()?.some(e => 'owner' in e && e.owner.runId === targetRun &&
      rows.every(row => row.intent === 'unverified' || e.rows.some(({ id }) => id === row.id)) &&
      (!draft || e.draft === draft || e.draft?.startsWith(draft + '\n'))) === true
  }

  private letGoOfFirst(record: AiRunRecord): void {
    this.holdingInitial.delete(record)
    this.retryReceiptCleanup()
  }

  private copyOf(owner: { runId: string; sessionId?: string }): Recovery | undefined {
    return this.currentRows()?.find(r => copyKey(r.owner) === copyKey(owner))
  }

  private busyWith({ runId, sessionId }: Owner): ChatConversation[] {
    return [...AiTaskManager.busyThreads.get(runId) ?? []].filter(chat => chat.sessionId === sessionId)
  }

  /** `isDrawn`: a screen is drawn again, at any moment. What the person is choosing goes on, and checks the copy itself. */
  chatRecoveries(isDrawn = false): readonly Recovery[] {
    if (!isDrawn) this.cancelChoice?.()
    this.retryReceiptCleanup()
    const rows = this.currentRows()
    if (!rows) throw new Error('Cannot read saved chat recoveries')
    return rows
  }

  chatRecovery(runId: string, sessionId?: string, isDrawn = false): Recovery | undefined {
    const isIt = ({ owner }: Recovery) => owner.runId === runId && (sessionId === undefined || owner.sessionId === sessionId)
    const stored = this.chatRecoveries(isDrawn).find(isIt)
    const pending = this.pendingClose.get(runId)
    return stored ?? (pending && isIt(pending) && this.original(pending.owner, true) ? JSON.parse(JSON.stringify(pending)) as Recovery : undefined)
  }

  /** What the AI of a closed chat never got, for the box of that chat. `remove` says whether it is no longer here. */
  unsentOf(host: AiTaskHost, sessionId: string): (ChatDraft & { alone: boolean; remove(): boolean }) | undefined {
    const thread = this.deps.chatThreads?.find(host, sessionId)
    const store = this.deps.sessionState
    const id = { runId: thread?.id ?? '', sessionId }
    if (!thread || this.disposed || this.isLeaving || this.pendingClose.has(thread.id) || this.receiptCleanup.has(copyKey(id)) ||
        this.liveRunOf(thread.id, sessionId) || store?.readBeforeFirst?.()?.some(e => e.targetRun === thread.id) !== false) return
    const copy = this.copyOf(id)
    // A copy that cannot be checked is for reading only.
    if (!copy?.place) return
    // What was left by ■ is sent one at a time: two are not joined, but stay in the copy, whose row leads to them.
    const waiting = copy.rows.filter(row => row.evidence !== 'unknown' && !row.taskPrompt && (row.text.trim() || row.notes?.length))
    const alone = waiting.some(row => row.intent === 'stopped')
    // One with a picture goes out from the box alone. With nothing else left, the first of them is put there.
    if (alone && waiting.length + (copy.draft?.trim() ? 1 : 0) > 1 && (copy.draft?.trim() || !waiting.every(row => row.hasImage))) return
    const goes = new Set(copy.rows.filter(row => row.evidence !== 'unknown' && row.intent !== 'unverified' && row.hasImage !== undefined &&
      (!row.hasImage || row.text || row.notes?.length) &&
      (!copy.owner.taskPath || row.taskPrompt === false) && store.canOfferRetry?.(copy.owner, row) === true).slice(0, alone ? 1 : undefined))
    const draft = copy.draftHadAttachments === false ? copy.draft : undefined
    const text = [...[...goes].map(row => row.text), draft ?? ''].filter(Boolean).join('\n')
    const attachments = [...goes].flatMap(row => row.notes ?? [])
    if (!text && !attachments.length) return
    return { text, attachments, hadImages: [...goes].some(row => row.hasImage), alone, remove: () => {
      const revision = copy.revision + 1
      const rows = copy.rows.filter(row => !goes.has(row))
      const { draft: left, draftHadAttachments, ...rest } = copy
      const kept = left && draft === undefined ? { draft: left, draftHadAttachments } : {}
      return store.writeClosed?.(rows.length || kept.draft ? { ...rest, ...kept, rows, revision } : goneOf(copy.owner, revision)) === 'saved' ||
        this.copyOf(copy.owner)?.revision !== copy.revision
    } }
  }

  /** The person is done with one message that may have arrived. It goes from this device; the chat and its AI keep what they have. */
  removeUnconfirmed(runId: string, id: string): boolean {
    this.cancelChoice?.()
    const store = this.deps.sessionState
    const entries = store?.readClosed?.()
    const entry = entries?.find(e => 'owner' in e && e.owner.runId === runId && e.rows.some(row => row.id === id))
    const owner = entry && 'owner' in entry ? entry.owner : undefined
    if (!entries || this.disposed || this.isLeaving || this.pendingClose.has(runId) || (owner && this.receiptCleanup.has(copyKey(owner))) ||
        store?.readBeforeFirst?.()?.some(e => e.targetRun === runId || e.rows.some(row => row.id === id)) !== false) return false
    const chats = [owner && this.sources.get(copyKey(owner))?.chat, ...[...this.runs.values()].map(({ chat }) => chat)]
    if (owner) {
      const copy = this.copyOf(owner)
      if (!copy) return false
      const rows = copy.rows.filter(row => row.id !== id)
      const revision = copy.revision + 1
      if (store?.writeClosed?.(rows.length || copy.draft ? { ...copy, rows, revision } : goneOf(owner, revision)) !== 'saved') return false
    }
    // It is nowhere left to be handed on from.
    for (const chat of chats) {
      const draft = chat?.queue.find(each => bound(chat, each)?.id === id)
      if (draft) chat?.unqueue(draft.id)
    }
    return true
  }

  discardChatRecovery(runId: string, revision: number, sessionId?: string): boolean {
    this.cancelChoice?.()
    this.retryReceiptCleanup()
    const before = this.deps.sessionState?.readBeforeFirst?.()
    const copy = this.currentRows()?.find(r => r.owner.runId === runId && r.revision === revision && (sessionId === undefined || r.owner.sessionId === sessionId))
    if (this.disposed || this.isLeaving || this.pendingClose.has(runId) || (copy && this.busyWith(copy.owner).length) ||
        (this.deps.sessionState?.readBeforeFirst && (!before || before.some(e => e.targetRun === runId))) ||
        !copy) return false
    const deleted = this.deps.sessionState?.writeClosed?.(goneOf(copy.owner, revision + 1)) === 'saved'
    if (deleted) {
      this.receiptCleanup.delete(copyKey(copy.owner))
      this.sources.delete(copyKey(copy.owner))
      this.selected.get(runId)?.revoke()
    }
    return deleted
  }

  // Only a genuinely unsaved live queue can use the ordinary send path.
  prepareTransferredResend(target: ChatConversation, view: ChatConversation['deliveries'][number], owns: () => boolean):
    ReturnType<ChatConversation['prepareResend']> | null {
    const from = target.transferredFrom(view)
    if (!from || from.isTaskPrompt(view.message) || !owns() || this.disposed || this.isLeaving || view.evidence === 'received' ||
        !target.queue.some(draft => bound(target, draft) === view)) return
    const thread = this.deps.chatThreads?.find(target.host, target.sessionId)
    if (!thread) return
    const runId = thread.id
    const key = copyKey({ runId, sessionId: target.sessionId })
    // Finish an earlier acknowledged row before advancing this copy's revision.
    const clean = this.receiptCleanup.get(key)
    if (clean) this.cleanReceipt(key, clean)
    const entries = this.deps.sessionState?.readClosed?.()
    const before = this.deps.sessionState?.readBeforeFirst?.()
    if (!entries || !before || this.receiptCleanup.has(key) || this.pendingClose.has(runId) ||
        before.some(e => e.targetRun === runId || e.rows.some(r => r.id === view.id))) return
    const source = this.sources.get(key)
    const saved = entries.find(e => copyKey('owner' in e ? e.owner : e) === key)
    if (saved && !('owner' in saved)) return
    if (source?.chat !== from) {
      // A later continuation may have added its own unsaved messages.
      if ((saved || source || this.closedRuns.has(runId)) && this.resumedOrigins.get(from)?.thread !== thread) return
      if ([...this.sources.values()].some(s => s.chat === from) ||
          [...this.pendingClose.values()].some(r => r.rows.some(row => row.id === view.id)) ||
          entries.some(e => 'owner' in e && e.rows.some(row => row.id === view.id))) return
      return null
    }
    if (!saved || source.thread !== thread) return
    return this.prepareRecovery(runId, saved.revision, view.id, view.attempt, { target, view, owns, saved })
  }

  prepareChatRecoveryResend(runId: string, revision: number, id: string, attempt: number):
    ReturnType<ChatConversation['prepareResend']> {
    return this.prepareRecovery(runId, revision, id, attempt)
  }

  private prepareRecovery(runId: string, revision: number, id: string, attempt: number,
    moved?: { target: ChatConversation; view: ChatConversation['deliveries'][number]; owns(): boolean; saved: Recovery },
    edit?: { row: Recovery['rows'][number]; saved: Recovery; selected(): boolean }):
    ReturnType<ChatConversation['prepareResend']> {
    this.cancelChoice?.()
    const recovery = this.currentRows()?.find(r => r.owner.runId === runId && r.revision === revision &&
      (edit ? copyKey(r.owner) === copyKey(edit.saved.owner) : r.rows.some(row => row.id === id && row.attempt === attempt)))
    const key = recovery && copyKey(recovery.owner)
    const closedLast = key ? this.sources.get(key) : undefined
    // A row that an earlier close left is not in that one.
    const source = edit || !closedLast?.earlier?.has(id) ? closedLast : undefined
    if (edit && (moved || JSON.stringify(edit.saved) !== JSON.stringify(recovery) || recovery?.rows.some(r => r.id === id))) return
    const stored = edit?.row ?? recovery?.rows.find(r => r.id === id && r.attempt === attempt)
    if (!recovery || !key || !stored || stored.intent === 'unverified' || this.pendingClose.has(runId) || this.receiptCleanup.has(key) || this.leftOf(runId)) return
    const { owner } = recovery
    if (owner.taskPath && stored.taskPrompt !== false) return
    const thread = this.deps.chatThreads?.find(owner.host, owner.sessionId)
    if (!owner.sessionId || !thread || (source && source.thread !== thread)) return
    const holding = edit ? undefined : moved?.target ?? source?.chat
    const row = holding && identified(holding)?.find(r => r.id === id && r.attempt === attempt)
    if (moved && (!source || row !== moved.view || JSON.stringify(moved.saved) !== JSON.stringify(recovery) ||
        moved.target.transferredFrom(row) !== source.chat || stored.text !== row.text ||
        stored.hasImage !== (row.images > 0))) return
    if (source && !edit && (!row || row.evidence === 'received' || row.evidence === 'queued' ||
        (stored.evidence !== row.evidence && !(stored.evidence === 'queued' && row.evidence === 'notDelivered')))) return
    const destination = () => [...this.runs.values()].filter(r => !r.exited && r.chat &&
      r.record.status === 'running' && r.record.host === owner.host && r.chat.host === owner.host &&
      r.record.sessionId === owner.sessionId && r.chat.sessionId === owner.sessionId)
    const [run, other] = destination()
    const target = run?.chat
    if (!target || other || (moved && target !== moved.target) || (target !== source?.chat && ((!run.resumedChat && run.record.id !== runId) || run.record.origin?.bot !== owner.bot ||
        (run.record.origin?.project !== undefined && run.record.origin.project !== owner.project)))) return
    let valid = true
    let used = false
    const active = this.selected.get(runId)
    if (target !== source?.chat && (!active || active.record !== run.record)) return
    if ((!source || edit) && (stored.hasImage !== false ||
        owner.surface !== 'right' || (!run.resumedChat && run.record.id !== runId) || target.phase.kind !== 'idle' ||
        target['client']?.currentSessionId !== owner.sessionId || target.deliveries.some(r => r.id === id))) return
    const origin = this.recoveryFolders.get(thread)
    const viaHistory = !moved && target !== source?.chat
    let expected = recovery
    const owns = () => {
      const live = destination()
      const saved = this.copyOf(owner)
      const busy = this.busyWith(owner)
      valid = valid && !!origin && recovery.place?.folder === origin.folder && recovery.place.cwd === origin.cwd &&
        origin.id === runId && origin.host === owner.host &&
        origin.session === owner.sessionId && origin.folder === this.getVaultBasePath() &&
        run.cwd === origin.cwd && run.record.cwd === origin.cwd && target['deps'].cwd === origin.cwd &&
        (!source || source.chat['deps'].cwd === origin.cwd) &&
        (!edit || edit.selected()) && (!moved || moved.owns()) && !this.disposed && !this.isLeaving && live.length === 1 && live[0] === run &&
        (!busy.length || (used && busy.length === 1 && busy[0] === target)) &&
        this.deps.sessionState?.canOfferRetry?.(owner, stored) === true &&
        run.chat === target && this.sources.get(key) === closedLast && (!source || source.chat.sessionId === owner.sessionId) &&
        (!active || this.draftGrant(active.tab, active.grant) === active.generation) &&
        this.deps.chatThreads?.find(owner.host, owner.sessionId) === thread &&
        JSON.stringify(saved) === JSON.stringify(expected)
      return valid
    }
    if (!owns()) return
    // Implemented by the separate conversation increment. Missing support is a refusal.
    const restored = target as ChatConversation & {
      prepareRestoredResend?(value: Pick<typeof stored & object, 'id' | 'text' | 'attempt' | 'evidence' | 'notes'>,
        check: () => boolean): ReturnType<ChatConversation['prepareResend']>
    }
    const choice = holding && row ? holding.prepareResend(row, target, owns) :
      restored.prepareRestoredResend?.({ id, attempt, text: stored.text, notes: stored.notes, source: edit ? 'user' : undefined,
        evidence: stored.evidence === 'queued' ? 'notDelivered' : stored.evidence }, owns)
    if (!choice || (stored.evidence === 'unknown' ? !choice.confirmDuplicate || !choice.warning || typeof choice.send !== 'undefined' :
      !choice.send || typeof choice.confirmDuplicate !== 'undefined')) return
    const observed = holding ?? target
    const stopWatching = observed.onChange(() => {
      const latest = identified(observed)?.find(r => r.id === id)
      if (!valid || used || !latest || latest.attempt !== attempt || latest.evidence !== 'received' || !latest.handed) return
      if (owns()) {
        const rows = recovery.rows.filter(r => r.id !== id)
        this.deps.sessionState?.writeClosed?.(rows.length || recovery.draft
          ? { ...recovery, rows, revision: revision + 1 } : goneOf(owner, revision + 1))
      }
      cancel()
    })
    const cancel = () => { valid = false; stopWatching(); choice.cancel() }
    this.cancelChoice = cancel
    const once = async () => {
      if (used || !owns() || (holding && !identified(holding)?.some(r => r === row))) { if (!used) cancel(); return }
      used = true
      if (viaHistory && (!await this.checkRecoveryTarget(expected) || !owns() ||
          (holding && !identified(holding)?.some(r => r === row)))) { cancel(); return }
      stopWatching()
      // A durable reservation also blocks automatic replay after an uncertain cleanup.
      const reservation = { ...stored, attempt: attempt + 1, evidence: 'unknown' as const, intent: 'unverified' as const }
      const reserved: Recovery = { ...recovery, revision: revision + 1, ...(edit ?
        { draft: undefined, draftHadAttachments: undefined, rows: [...recovery.rows, reservation] } :
        { rows: recovery.rows.map(r => r.id === id ? reservation : r) }) }
      if (this.deps.sessionState?.writeClosed?.(reserved) !== 'saved') { cancel(); return }
      expected = reserved
      // Nothing was handed over yet: the message is as it was before it was pressed.
      const giveBack = () => {
        cancel()
        this.cleanReceipt(key, () => {
          const entries = this.deps.sessionState?.readClosed?.()
          if (!entries) return false
          const now = entries.find((e): e is Recovery => 'owner' in e && copyKey(e.owner) === key)
          if (!now?.rows.some(r => JSON.stringify(r) === JSON.stringify(reservation))) return
          const back: Recovery = { ...now, revision: now.revision + 1, ...(edit ?
            { draft: recovery.draft, draftHadAttachments: recovery.draftHadAttachments, rows: now.rows.filter(r => r.id !== id) } :
            { rows: now.rows.map(r => r.id === id ? stored : r) }) }
          if (this.deps.sessionState?.writeClosed?.(back) !== 'saved') return false
        })
      }
      if (!owns() || (viaHistory && (!await this.checkRecoveryTarget(expected) || !owns()))) { giveBack(); return }
      const off = target.onChange(() => {
        if (this.disposed || target.phase.kind === 'ended') { off(); return }
        const next = identified(target)?.find(r => r.id === id && r.attempt === attempt + 1)
        if (!next || next.evidence !== 'received' || !next.handed || target['client']?.currentSessionId !== owner.sessionId) return
        off()
        this.cleanReceipt(key, () => {
          if (!this.original(owner, true) || this.runs.get(run.record.id) !== run || run.chat !== target ||
              target.sessionId !== owner.sessionId || this.sources.get(key) !== closedLast ||
              this.deps.chatThreads?.find(owner.host, owner.sessionId) !== thread ||
              !identified(target)?.includes(next)) return
          const entries = this.deps.sessionState?.readClosed?.()
          if (!entries) return false
          if (!entries.some(e => JSON.stringify(e) === JSON.stringify(reserved))) return
          const rows = reserved.rows.filter(r => r.id !== id)
          const updated = rows.length || reserved.draft ? { ...reserved, rows, revision: revision + 2 } :
            goneOf(owner, revision + 2)
          if (this.deps.sessionState?.writeClosed?.(updated) !== 'saved') return false
        })
      })
      await (choice.confirmDuplicate ?? choice.send)?.()
      if (identified(target)?.some(r => r.id === id && r.attempt === attempt + 1)) return
      off()
      giveBack()
    }
    return choice.confirmDuplicate ? { cancel, warning: choice.warning, confirmDuplicate: once } : { cancel, send: once }
  }

  /** The conversation of a chat run; undefined for one an earlier release ran. */
  getConversation(runId: string): ChatConversation | undefined {
    const internal = this.runs.get(runId)
    if (!internal || internal.record.mode !== 'chat') return undefined
    if (!internal.chat && this.deps.chat && internal.record.host !== 'shell') {
      const words = this.wordsOf(internal)
      // Restored after Obsidian closed: only what was kept of it.
      internal.chat = this.deps.chat.createConversation({
        host: internal.record.host,
        cwd: internal.cwd ?? '',
        sessionId: internal.record.sessionId,
        chosenModes: this.chosenModes,
        onWaiting: () => this.keepWaiting(internal),
        words,
      })
      const { events, waiting = [], undelivered, requestHeld, host, sessionId, id } = internal.record
      if (words) {
        const rows = botWordsWaiting(this.deps.app as App, this.deps.chatThreads?.find(host, sessionId)?.id ?? id)
        internal.chat.showEvents(withoutWaiting(events, [...rows.flatMap(({ isUnknown, draft }) => (isUnknown ? [] : draft.text)), ...waiting.flatMap(({ evidence, text }) => (evidence === 'notDelivered' ? text : [])), undelivered?.text ?? '']), undefined, requestHeld)
        internal.chat.showWaiting(rows)
      } else internal.chat.showEvents(events, undelivered, requestHeld, waiting)
      internal.chat.onChange(() => this.keepWaiting(internal))
    }
    return internal.chat
  }

  /**
   * A past conversation to read. It belongs to no run: a run is started when
   * something is sent. One is open at a time. Its agent is started only when
   * `found` does not hold what was said.
   */
  viewConversation(options: { host: AiTaskHost; sessionId: string; cwd: string }, found: PastRecord | null = null): ChatConversation {
    this.throwIfDisposed()
    const { chat } = this.deps
    if (!chat) throw new Error('Chats are not available')
    const isViewed = this.viewed?.host === options.host && this.viewed.sessionId === options.sessionId
    if (this.viewed && isViewed && this.pastChats.isShown(this.viewed, found)) return this.viewed
    // What it showed stays until its agent has said it again.
    const before = this.takeViewed(options.host, options.sessionId)
    this.viewed?.end()
    const thread = this.deps.chatThreads?.find(options.host, options.sessionId)
    this.viewed = chat.createConversation({
      ...options, words: thread?.bot === undefined ? undefined : botChatWords(this.deps.app as App, () => ({ id: thread.id, host: options.host, sessionId: options.sessionId }), () => ({ room: thread.bot ?? '', at: thread.startedAt })), mode: found?.mode ?? this.pastChats.modeWithoutRecord({ host: options.host, id: options.sessionId }), chosenModes: this.chosenModes, ...before,
    })
    this.pastChats.open(this.viewed, found)
    return this.viewed
  }

  /** What viewConversation can show without starting the agent. */
  readPastChat(session: PastSession): Promise<PastRecord | null> {
    return this.pastChats.read(session)
  }

  /** The permission a past chat goes on in, for one that is on screen without its record. */
  nextModeOf(session: Parameters<PastChats['modeOf']>[0]): Promise<NextMode> {
    return this.pastChats.modeOf(session)
  }

  /**
   * The permission the person chose last in the chat of a task, which the task goes on in when it starts again in that
   * chat. Full access is left to the task, which has the consent for it. Undefined: as the task starts otherwise.
   */
  taskModeOf(host: AiTaskHost, sessionId: string): ChatChoice | undefined {
    const chosen = this.chosenModes.chosenIn(host, sessionId)
    return chosen?.value === getAcpAgent(host).modes?.['skip-permissions'] ? undefined : chosen
  }

  /** The one of a past chat that is opened again without anyone having seen one, such as the one of a task. */
  private async findMode(run: InternalRun, { host, sessionId, args, before }: { host: AiTaskHost; sessionId: string; args: readonly string[]; before?: NextMode }): Promise<ChatChoice> {
    const { taskPath } = run.record
    // A task that starts again in its own chat has the one it starts with.
    const own = taskPath && args.length ? chatLaunchSettings(host, args).mode : undefined
    if (own !== undefined) return { value: own, name: own }
    const session = await this.findPast(host, sessionId).catch(() => undefined)
    return this.pastChats.modeOf(session ?? { host, id: sessionId }, before ?? this.modeBefore(run, host, sessionId))
  }

  /** Where the record tells of none: what the chat was in while Obsidian was open, or what the note of its task asks for. */
  private modeBefore(run: InternalRun, host: AiTaskHost, sessionId: string): ChatChoice | undefined {
    const before = [...this.runs.values()].reverse().find(({ chat, record }) => chat && chat !== run.chat && record.host === host && chat.sessionId === sessionId)
    if (before?.chat?.nextMode) return before.chat.nextMode
    const file = run.record.taskPath && this.deps.app.vault.getAbstractFileByPath?.(run.record.taskPath)
    const note = file instanceof TFile ? readAiTaskConfig(this.deps.app.metadataCache.getFileCache(file)?.frontmatter) : null
    const mode = note?.host === host ? chatLaunchSettings(host, resolveAiTaskRunArgs(host, note.args, { allowSkipPermissions: false }).args).mode : undefined
    return mode === undefined ? undefined : { value: mode, name: mode }
  }

  private async findPast(host: AiRunRecord['host'], sessionId: string): Promise<AgentSessionListItem | undefined> {
    const source = this.getSessionHistory()
    if (!source) return undefined
    const only = new Set([sessionArchiveKey(host, sessionId)])
    const find = async () => {
      for (const archived of [false, true]) {
        const { items } = await source.history.page({ folder: source.folder, only, archived, limit: 1 })
        if (items[0]) return items[0]
      }
      return undefined
    }
    const found = await find()
    if (found) return found
    await source.history.refresh()
    return find()
  }

  /**
   * Obsidian was closed on this chat: it shows what was kept of its run, and
   * then also what its AI has in its own file. No AI is started for it.
   */
  async readInterrupted(runId: string): Promise<void> {
    const run = this.runs.get(runId)
    if (!run || !this.getSessionHistory() || run.record.status !== 'interrupted') return
    const { host, sessionId } = run.record
    const chat = this.getConversation(runId)
    if (!chat?.isUntouched || !sessionId) return
    const isCurrent = (): boolean => !this.disposed && !this.isLeaving && this.runs.get(runId) === run && run.chat === chat &&
      chat.sessionId === sessionId && ![...this.runs.values()].some(({ exited, chat: other, record }) =>
        !exited && record.host === host && other?.sessionId === sessionId)
    try {
      const session = await this.findPast(host, sessionId)
      if (session && isCurrent()) await this.pastChats.addTo(chat, session, isCurrent)
    } catch (error) {
      this.deps.log?.('warn', '[AiTaskManager] Failed to read the file of a chat', error)
    }
  }

  closeViewedConversation(viewed = this.viewed): void {
    if (viewed !== this.viewed) return
    this.viewed?.end()
    this.viewed = null
  }

  /** What the viewed conversation shows, for the one that goes on with it. */
  private takeViewed(host: AiTaskHost, sessionId: string): Pick<ChatConversationDeps, 'shown' | 'recheckShown'> {
    const { viewed } = this
    if (viewed?.host !== host || viewed.sessionId !== sessionId) return {}
    this.closeViewedConversation()
    return { shown: viewed.items, recheckShown: this.pastChats.recheckOf(viewed) }
  }

  /**
   * Dispatch one headless attempt. Only a failure that proves the OS/shell
   * could not launch the command, before any event was emitted, is eligible
   * for the single forced-refresh retry.
   */
  private dispatchHeadlessAttempt(
    internal: InternalRun,
    host: AiTaskHost,
    launch: NormalizedBinaryLaunch,
    prompt: string,
    resumeSessionId: string | undefined,
    attempt: 0 | 1,
    initialPick?: InitialPick,
  ): AiRunProcessHandle {
    let emittedEvent = false
    try {
      return this.deps.dispatchers[host].start(
        {
          binaryPath: launch.binaryPath,
          binaryArgsPrefix: launch.binaryArgsPrefix
            ? [...launch.binaryArgsPrefix]
            : undefined,
          envPatch: { ...launch.binaryEnvPatch, ...buildAiRunEnv(internal.record) },
          prompt,
          cwd: internal.cwd,
          extraArgs: [...(initialPick?.extraArgs ?? internal.extraArgs)],
          resumeSessionId,
        },
        {
          onEvent: (event) => {
            emittedEvent = true
            this.handleEvent(internal, event)
          },
          onExit: (outcome) => {
            if (
              attempt === 0 &&
              !emittedEvent &&
              isRecoverableLaunchOutcome(outcome)
            ) {
              void this.retryHeadlessLaunch(
                internal,
                host,
                prompt,
                resumeSessionId,
                outcome,
                initialPick,
              )
              return
            }
            this.handleExit(internal, outcome)
          },
        },
      )
    } catch (error) {
      const outcome = toLaunchFailureOutcome(error)
      if (attempt === 0 && isRecoverableLaunchOutcome(outcome)) {
        // Defer until startPreparedRunCore/followUp has installed the proxy
        // handle and completed its initial starting -> running publication.
        // Calling an async retry directly would mutate back to `starting`
        // before the caller's post-dispatch block, causing that block to
        // publish the no-op proxy as the live process.
        void Promise.resolve().then(() =>
          this.retryHeadlessLaunch(
            internal,
            host,
            prompt,
            resumeSessionId,
            outcome,
            initialPick,
          ),
        )
        return {
          stop: () => undefined,
          forceKill: () => undefined,
        }
      }
      throw error
    }
  }

  private async retryHeadlessLaunch(
    internal: InternalRun,
    host: AiTaskHost,
    prompt: string,
    resumeSessionId: string | undefined,
    firstFailure: AiRunExitOutcome,
    initialPick?: InitialPick,
  ): Promise<void> {
    const record = internal.record
    if (
      this.disposed ||
      internal.exited ||
      this.runs.get(record.id) !== internal
    ) {
      return
    }
    internal.relaunching = true
    record.status = 'starting'
    record.pid = undefined
    record.errorMessage = undefined
    this.notifyChange(record)
    this.deps.binaryLocator.invalidateCache?.(host)

    let launch: NormalizedBinaryLaunch
    try {
      const resolution = await this.deps.binaryLocator.resolve(host, {
        forceRefresh: true,
      })
      launch = normalizeBinaryResolution(resolution)
      assertAiRunLaunchSize({
        binaryPath: launch.binaryPath,
        binaryArgsPrefix: launch.binaryArgsPrefix,
        extraArgs: initialPick?.extraArgs ?? internal.extraArgs,
        prompt,
      })
    } catch (error) {
      if (!internal.exited && this.runs.get(record.id) === internal) {
        this.handleExit(internal, {
          ...firstFailure,
          errorMessage:
            error instanceof Error ? error.message : String(error),
        })
      }
      return
    }

    if (
      this.disposed ||
      internal.exited ||
      this.runs.get(record.id) !== internal
    ) {
      return
    }
    if (isStoppingRun(record)) {
      this.handleExit(internal, {
        status: 'stopped',
        exitCode: firstFailure.exitCode,
        signal: firstFailure.signal,
      })
      return
    }

    try {
      initialPick?.check()
      internal.relaunching = false
      internal.handle = this.dispatchHeadlessAttempt(
        internal,
        host,
        launch,
        prompt,
        resumeSessionId,
        1,
        initialPick,
      )
    } catch (error) {
      this.handleExit(internal, toLaunchFailureOutcome(error))
      return
    }
    if (!internal.exited && record.status === 'starting') {
      record.pid = internal.handle.pid
      record.status = 'running'
      this.notifyChange(record)
    }
  }

  /** Whether startShellSession can run here (drives the pane's split and +). */
  supportsShellSessions(): boolean {
    const terminal = this.deps.terminal
    return (
      terminal !== undefined &&
      terminal.shellSessionsSupported !== false &&
      terminal.isSupported() &&
      typeof terminal.getShellPath === 'function'
    )
  }

  getTerminalWindowsPty(): { backend: 'conpty'; buildNumber?: number } | undefined {
    return this.deps.terminal?.windowsPty
  }

  getTerminalUnavailableReason(): string | undefined {
    const terminal = this.deps.terminal
    if (!terminal || terminal.isSupported()) return undefined
    return terminal.getUnavailableReason?.()
  }

  /**
   * Start a plain login-shell terminal session (host 'shell'). Synchronous
   * by design — no note read and no binary resolution happen — so the split
   * UI can show the session the moment the split lands. The record shares
   * the regular run lifecycle (status transitions, stop, dispose zombie
   * guard, terminal data fan-out) but is never a task run: see the class
   * doc. Throws AiShellUnavailableError where shell sessions cannot run.
   */
  startShellSession(options: AiShellSessionOptions = {}): AiRunRecord {
    this.throwIfDisposed()
    const terminal = this.deps.terminal
    if (
      !this.supportsShellSessions() ||
      !terminal ||
      typeof terminal.getShellPath !== 'function'
    ) {
      throw new AiShellUnavailableError()
    }
    const shellPath = terminal.getShellPath()
    const name = options.name?.trim()

    const record: AiRunRecord = {
      id: this.createRunId(),
      taskPath: '',
      taskName: name !== undefined && name.length > 0 ? name : DEFAULT_SHELL_SESSION_NAME,
      terminalBotId: options.terminalBotId,
      cwd: options.cwd ?? this.getVaultBasePath(),
      parentRunId: options.parentRunId,
      host: 'shell',
      labelSource: 'program',
      status: 'starting',
      mode: 'terminal',
      startedAt: Date.now(),
      events: [],
    }
    // Same contract as startRun: the grid and transcript path are stamped
    // BEFORE the first notifyChange so the pane opens its ONE-SHOT xterm
    // view with the exact PTY grid the session spawns at.
    record.transcriptPath = terminal.makeTempFilePath(`taskchute-${record.id}`)
    record.rows = options.rows ?? DEFAULT_TERMINAL_ROWS
    record.cols = options.cols ?? DEFAULT_TERMINAL_COLS

    const internal: InternalRun = {
      record,
      shellPath,
      handle: null,
      terminalHandle: null,
      exited: false,
      terminalData: { chunks: [], totalLength: 0 },
      terminalListeners: new Set(),
      cwd: record.cwd,
      extraArgs: [],
      unlogged: bufferOf([]),
      mayHaveUnknownNote: false,
      persistQueue: Promise.resolve(),
      consumedTranscriptPaths: new Set(),
      exitPersisted: false,
    }
    this.runs.set(record.id, internal)
    this.persistSessionStateNow()
    this.notifyChange(record)

    try {
      const terminalHandle = terminal.dispatcher.start(
        {
          sessionId: record.id,
          mayReplaceBroker: () => this.isOnlyLiveTerminal(internal),
          binaryPath: shellPath,
          prompt: '',
          cwd: internal.cwd,
          extraArgs: [...(terminal.getShellArgs?.() ?? SHELL_SESSION_ARGS)],
          rows: record.rows ?? DEFAULT_TERMINAL_ROWS,
          cols: record.cols ?? DEFAULT_TERMINAL_COLS,
          transcriptPath: record.transcriptPath ?? '',
        },
        {
          onData: (chunk, modes) => this.handleTerminalData(internal, chunk, modes),
          onExit: (outcome) => this.handleExit(internal, outcome),
          onAttached: (pid, transcriptPath) =>
            this.handleTerminalAttached(internal, pid, transcriptPath),
          onUnavailable: (transcriptPath) =>
            this.markTerminalUnavailable(
              internal,
              undefined,
              transcriptPath,
            ),
          onConnectionLost: () =>
            this.setTerminalNotice(internal, terminalConnectionLostNotice()),
          onInputDropped: () =>
            this.setTerminalNotice(internal, terminalInputDroppedNotice()),
        },
      )
      record.terminalSessionId = terminalHandle.sessionId
      internal.handle = this.bindTerminal(internal, terminalHandle, terminal.dispatcher)
    } catch (error) {
      internal.exited = true
      record.status = 'failed'
      record.endedAt = Date.now()
      record.errorMessage = error instanceof Error ? error.message : String(error)
      this.notifyChange(record)
      // The lifecycle contract still ends with 'persisted' (transcript
      // cleanup only — shell sessions never write a note).
      this.queueExitPersist(internal)
      throw error
    }

    if (!internal.exited && record.status === 'starting') {
      record.pid = internal.handle.pid
      record.status = 'running'
      this.notifyChange(record)
    }
    return record
  }

  /** What runs in a shell session right now; null when that cannot be told. */
  async probeShell(runId: string): Promise<ShellForegroundSample | null> {
    const transcriptPath = this.runs.get(runId)?.record.transcriptPath
    if (!transcriptPath) return null
    try {
      return (await this.deps.terminal?.probeShellForeground?.([transcriptPath]))?.get(transcriptPath) ?? null
    } catch (error) {
      this.deps.log?.('warn', '[AiTaskManager] Could not tell what runs in a terminal', error)
      return null
    }
  }

  /** The session history, and the folder whose sessions it lists (the vault's). */
  getModelCatalog(): AiModelCatalog | undefined {
    return this.deps.modelCatalog
  }

  getSessionHistory(): { history: AgentSessionHistory; folder: string } | undefined {
    const folder = this.getVaultBasePath()
    if (!this.deps.sessionHistory || folder === undefined) return undefined
    return { history: this.deps.sessionHistory, folder }
  }

  /** Whether a past agent session can be resumed here: it always opens in a terminal. */
  supportsSessionResume(): boolean {
    return this.deps.chat !== undefined || this.deps.terminal !== undefined && this.deps.terminal.isSupported()
  }

  /** Waits for the Windows ConPTY probe, so supportsSessionResume() gives its real answer. */
  async settleSessionResumeSupport(): Promise<void> {
    await this.ensureTerminalSupportSettled('terminal')
  }

  /** Waits for the Windows ConPTY probe, so supportsShellSessions() gives its real answer. */
  async settleShellSessionSupport(): Promise<void> {
    await this.ensureTerminalSupportSettled('terminal')
  }

  /**
   * Resume a past agent session (from the session history) in a new terminal
   * tab, in the folder it ran in. Like a shell session, the run belongs to no
   * task: no log note, no task state. Like a + terminal, it joins the tab set
   * of `parentRunId`, when given. The CLI is run with its own resume
   * arguments (`claude --resume <id>` and the like), so the conversation
   * continues where it left off. The caller checks the session still exists
   * first: a CLI asked for a missing id may not fail (see AgentSessionHistory).
   */
  async resumeAgentSession(options: AiSessionResumeOptions): Promise<AiRunRecord> {
    this.throwIfDisposed()
    if (this.deps.chat) {
      const bot = this.deps.chatThreads?.find(options.host, options.sessionId)?.bot
      return this.launchChatSession(options, {
        args: [],
        prompt: '',
        sessionId: options.sessionId,
        mode: options.mode,
        before: options.before,
        // A Bot is told how things are now.
        ...(bot === undefined ? {} : { withInstructions: true, origin: { bot } }),
      })
    }
    const terminal = this.deps.terminal
    const resumeArgs = getAiAgent(options.host).sessions?.resumeArgs(options.sessionId)
    await this.ensureTerminalSupportSettled('terminal')
    if (!terminal || !this.supportsSessionResume() || !resumeArgs) {
      throw new AiShellUnavailableError()
    }
    return this.launchAgentSession(options, [...resumeArgs], '')
  }

  /**
   * Start a new agent session with a first prompt, in a terminal tab of its
   * own. Like a resumed session it belongs to no task: no log note, no task
   * state, no timer.
   */
  async startAgentSession(options: AiAgentSessionOptions): Promise<AiRunRecord> {
    this.throwIfDisposed()
    if (this.deps.chat) {
      const { project, bot } = options
      const record = this.launchChatSession(options, {
        args: options.extraArgs ?? [],
        prompt: options.prompt,
        withInstructions: project !== undefined || bot !== undefined,
        origin: { ...(project === undefined ? {} : { project }), ...(bot === undefined ? {} : { bot }) },
      })
      // Which note they are from is shown before the first message.
      if (project !== undefined) await this.readInstructions(record)
      return record
    }
    await this.ensureTerminalSupportSettled('terminal')
    if (!this.deps.terminal || !this.supportsSessionResume()) {
      throw new AiShellUnavailableError()
    }
    return this.launchAgentSession(options, [...(options.extraArgs ?? [])], options.prompt)
  }

  /**
   * Asks an agent one thing and gives its answer. It belongs to no run and no
   * list, and the agent can change nothing. Rejects with an AiAskError when
   * there is no answer.
   */
  async ask(options: AiAskOptions): Promise<string> {
    this.throwIfDisposed()
    const { chat } = this.deps
    if (!chat) throw new Error('Chats are not available')
    if (this.isLeaving) throw new AiAskError('stopped')
    const { signal, message, ...rest } = options
    if (!getAcpAgent(rest.host).replyOnly) throw new AiAskError('host')
    const conversation = chat.createConversation({ ...rest, cwd: chat.quietFolder(), isReplyOnly: true, isOnce: true })
    this.asking.add(conversation)
    try {
      return await answerOf(conversation, message, signal)
    } finally {
      this.asking.delete(conversation)
      conversation.end()
    }
  }

  /** A retained runtime without this entry point cannot honor a pick. */
  async startPickedAgentSession(options: AiAgentSessionOptions & { current: () => boolean }): Promise<AiRunRecord> {
    this.throwIfDisposed()
    if (this.deps.chat) {
      if (!options.current()) throw new AiPickCancelledError()
      return this.launchChatSession(options, { args: options.extraArgs ?? [], prompt: options.prompt })
    }
    await this.ensureTerminalSupportSettled('terminal')
    if (!this.deps.terminal || !this.supportsSessionResume()) throw new AiShellUnavailableError()
    return this.launchAgentSession(options, [...(options.extraArgs ?? [])], options.prompt, options.current)
  }

  openCoordinator(input: { id: string; project: string; host: 'claude' | 'codex'; sessionId?: string }): ChatConversation | undefined {
    const { id, project, host, sessionId } = input
    const cwd = this.getVaultBasePath()
    const threads = this.deps.chatThreads
    if (this.disposed || this.isLeaving || !this.deps.chat || !threads || !cwd || !id.trim() ||
        (host !== 'claude' && host !== 'codex') || !project.endsWith('.md')) return
    const file = this.deps.app.vault.getAbstractFileByPath?.(project)
    if (!(file instanceof TFile)) return
    const thread = threads.find(host, sessionId)
    if (sessionId !== undefined && (!thread || thread.id !== id || thread.role !== 'coordinator' ||
        thread.project !== project || thread.bot || thread.task || thread.goal)) return
    if (threads.list().some(other => other.id === id && other !== thread)) return
    const run = this.runs.get(id)
    const shown = run?.chat?.recordShown
    if (run) {
      const { record, chat } = run
      if (record.origin?.role !== 'coordinator' || record.origin.project !== project || record.host !== host ||
          record.cwd !== cwd || (sessionId && record.sessionId !== sessionId)) return
      const replaced = chat?.phase.kind === 'idle' && run.coordinatorProject !== file
      if (!replaced && !run.exited && chat && chat.phase.kind !== 'ended' && chat.phase.kind !== 'interrupted') return chat
      chat?.end()
    }
    this.launchChatSession({ host, cwd, name: project }, {
      args: defaultChatSessionArgs(host), prompt: '', sessionId, withInstructions: !sessionId, shown,
      origin: { role: 'coordinator', project },
    }, id)
    return this.runs.get(id)?.chat
  }

  /** A conversation tied to no task: no log note, no timer. */
  private launchChatSession(
    options: { host: AiTaskHost; cwd: string; name: string; isScheduled?: boolean },
    { origin, ...chat }: { args: readonly string[]; prompt: string; sessionId?: string; mode?: NextMode; before?: NextMode; withInstructions?: boolean; origin?: ChatOrigin; shown?: readonly ChatItem[] },
    coordinatorId?: string,
  ): AiRunRecord {
    const record: AiRunRecord = {
      id: coordinatorId ?? this.createRunId(),
      taskPath: '',
      ...(origin ? { origin } : {}),
      taskName: options.name,
      cwd: options.cwd,
      host: options.host,
      status: 'starting',
      mode: 'chat',
      startedAt: Date.now(),
      events: coordinatorId ? this.runs.get(coordinatorId)?.record.events.slice() ?? [] : [],
    }
    const internal = finishedRun(record, chat.args)
    internal.exited = false
    internal.exitPersisted = false
    // Before anyone can find it in the list.
    if (options.isScheduled) this.scheduledRuns.add(record)
    this.runs.set(record.id, internal)
    if (!chat.sessionId) this.unissuedRuns.add(record)
    this.startChat(internal, { host: options.host, ...chat })
    record.status = 'running'
    this.persistSessionStateNow()
    this.notifyChange(record)
    return record
  }

  /** Starts the agent CLI for a session tied to no task (resumed or new). */
  private async launchAgentSession(
    options: { host: AiTaskHost; cwd: string; name: string; cols?: number; rows?: number; parentRunId?: string },
    extraArgs: string[],
    prompt: string,
    current?: () => boolean,
  ): Promise<AiRunRecord> {
    const terminal = this.deps.terminal
    if (!terminal) throw new AiShellUnavailableError()
    const resolution = await this.deps.binaryLocator.resolve(options.host)
    const { binaryPath, binaryArgsPrefix, binaryEnvPatch, terminalCommand } =
      normalizeBinaryResolution(resolution)
    this.throwIfDisposed()
    assertAiRunLaunchSize({ binaryPath, binaryArgsPrefix, extraArgs, prompt })

    // The run to join may have closed while the binary was resolved; a
    // session that joined it would sit in a tab set nobody can show.
    const parentRunId =
      options.parentRunId !== undefined && this.runs.has(options.parentRunId)
        ? options.parentRunId
        : undefined

    if (current && !current()) throw new AiPickCancelledError()
    const record: AiRunRecord = {
      id: this.createRunId(),
      taskPath: '',
      taskName: options.name,
      cwd: options.cwd,
      ...(parentRunId === undefined ? {} : { parentRunId }),
      host: 'shell',
      labelSource: 'name',
      status: 'starting',
      mode: 'terminal',
      startedAt: Date.now(),
      events: [],
    }
    record.transcriptPath = terminal.makeTempFilePath(`taskchute-${record.id}`)
    record.rows = options.rows ?? DEFAULT_TERMINAL_ROWS
    record.cols = options.cols ?? DEFAULT_TERMINAL_COLS

    const internal: InternalRun = {
      record,
      handle: null,
      terminalHandle: null,
      exited: false,
      terminalData: { chunks: [], totalLength: 0 },
      terminalListeners: new Set(),
      cwd: record.cwd,
      extraArgs: current ? [...getAiAgent(options.host).execModes[DEFAULT_AI_EXEC_MODE]] : [...extraArgs],
      unlogged: bufferOf([]),
      mayHaveUnknownNote: false,
      persistQueue: Promise.resolve(),
      consumedTranscriptPaths: new Set(),
      exitPersisted: false,
    }
    this.runs.set(record.id, internal)
    this.persistSessionStateNow()
    this.notifyChange(record)

    try {
      const command = getAiAgent(options.host).command
      const terminalHandle = terminal.dispatcher.start(
        {
          host: options.host,
          sessionId: record.id,
          mayReplaceBroker: () => this.isOnlyLiveTerminal(internal),
          binaryPath,
          binaryArgsPrefix: binaryArgsPrefix ? [...binaryArgsPrefix] : undefined,
          ...(binaryEnvPatch === undefined ? {} : { envPatch: binaryEnvPatch }),
          ...(terminalCommand === options.host ? { terminalCommand: command } : {}),
          terminalFallbackCommand: command,
          prompt,
          cwd: options.cwd,
          extraArgs: [...extraArgs],
          launchInShell: true,
          rows: record.rows,
          cols: record.cols,
          transcriptPath: record.transcriptPath,
        },
        {
          onData: (chunk, modes) => this.handleTerminalData(internal, chunk, modes),
          onExit: (outcome) => this.handleExit(internal, outcome),
          onAttached: (pid, transcriptPath) =>
            this.handleTerminalAttached(internal, pid, transcriptPath),
          onUnavailable: (transcriptPath) =>
            this.markTerminalUnavailable(internal, undefined, transcriptPath),
          onConnectionLost: () =>
            this.setTerminalNotice(internal, terminalConnectionLostNotice()),
          onInputDropped: () =>
            this.setTerminalNotice(internal, terminalInputDroppedNotice()),
        },
      )
      record.terminalSessionId = terminalHandle.sessionId
      internal.handle = this.bindTerminal(internal, terminalHandle, terminal.dispatcher)
    } catch (error) {
      internal.exited = true
      record.status = 'failed'
      record.endedAt = Date.now()
      record.errorMessage = error instanceof Error ? error.message : String(error)
      this.notifyChange(record)
      this.queueExitPersist(internal)
      throw error
    }

    if (!internal.exited && record.status === 'starting') {
      record.pid = internal.handle.pid
      record.status = 'running'
      this.notifyChange(record)
    }
    return record
  }

  /**
   * Send a follow-up prompt to a finished run by resuming its CLI session.
   * The answer goes into the SAME record, as a new turn with a run id and a
   * log note of its own. Rejects when the run is unknown, still
   * active, has no session id, another run is active for the task, or the
   * run gets released (view closed) during one of the async windows below
   * (see throwIfReleased).
   */
  async followUp(runId: string, prompt: string): Promise<AiRunRecord> {
    this.throwIfDisposed()
    const internal = this.runs.get(runId)
    if (!internal) throw new AiRunNotFoundError(runId)
    const record = internal.record
    const host = record.host
    if (record.mode !== 'headless' || host === 'shell') {
      // Terminal sessions (shell sessions are always terminal-mode) take
      // input directly (sendTerminalInput); there is no headless resume
      // path for them. The host check also narrows `host` to the CLI hosts
      // for the dispatcher lookup below.
      throw new AiTerminalFollowUpError(runId)
    }
    const owner: TaskRunOwner = { taskPath: internal.movedTo ?? record.taskPath, taskId: record.taskId }
    const { taskPath } = owner
    if (
      this.pendingStarts.has(taskPath) ||
      this.preparedStartReservations.has(taskPath) ||
      !internal.exited ||
      ACTIVE_STATUSES.has(record.status) ||
      this.getActiveRunForTask(taskPath)
    ) {
      throw new AiRunAlreadyActiveError(taskPath)
    }
    if (this.isHeldByAnotherNote(owner)) throw new AiRunAlreadyActiveError(taskPath, true)
    const sessionId = record.sessionId
    if (sessionId === undefined || sessionId.length === 0) {
      throw new AiSessionUnavailableError(runId)
    }
    const text = prompt.trim()
    if (text.length === 0) {
      throw new Error('Follow-up prompt is empty')
    }

    this.pendingStarts.set(taskPath, owner)
    try {
      // Wait for the previous turn's log persist: until then its events are
      // not known to be in a note.
      await internal.persistQueue
      await this.adoptUnknownNote(internal)
      if (this.ledger) await this.ledger.ready()
      this.throwIfDisposed()
      this.throwIfReleased(runId, internal)
      // Resolve the binary BEFORE mutating the record so a missing binary
      // leaves the run in its finished state and the follow-up retryable.
      const binaryResolution = await this.deps.binaryLocator.resolve(host)
      const {
        binaryPath,
        binaryArgsPrefix,
        binaryEnvPatch,
      } = normalizeBinaryResolution(binaryResolution)
      this.throwIfDisposed()
      this.throwIfReleased(runId, internal)
      assertAiRunLaunchSize({
        binaryPath,
        binaryArgsPrefix,
        extraArgs: internal.extraArgs,
        prompt: text,
      })

      const userEvent: AiStreamEvent = { kind: 'user-text', text: capEventText(text) }
      this.appendEvent(record, userEvent)
      appendBoundedEvent(internal.unlogged, userEvent)
      const turns = record.turns ?? firstTurn(record)
      internal.previousCliReport = turns.cli
      internal.cliResult = undefined
      record.taskPath = owner.taskPath
      internal.movedTo = undefined
      record.status = 'starting'
      record.resumedAt = Date.now()
      record.turns = nextTurn(turns, this.createRunId(), record.resumedAt)
      record.endedAt = undefined
      record.exitCode = undefined
      record.errorMessage = undefined
      internal.exited = false
      internal.exitPersisted = false
      this.notifyChange(record)

      try {
        internal.handle = this.dispatchHeadlessAttempt(
          internal,
          host,
          {
            binaryPath,
            binaryArgsPrefix,
            binaryEnvPatch,
          },
          text,
          sessionId,
          0,
        )
      } catch (error) {
        internal.exited = true
        // Roll back the user-text event so a successful retry does not
        // render the prompt twice in the pane and the transcript.
        for (const events of [record.events, internal.unlogged.events]) {
          const userEventIndex = events.lastIndexOf(userEvent)
          if (userEventIndex >= 0) events.splice(userEventIndex, 1)
        }
        record.status = 'failed'
        record.endedAt = Date.now()
        record.errorMessage = error instanceof Error ? error.message : String(error)
        this.notifyChange(record)
        // This turn's exit also ends with 'persisted': it gets a note that
        // says it failed and why, without the rolled-back user text.
        this.queueExitPersist(internal)
        throw error
      }

      if (!internal.exited && record.status === 'starting') {
        record.pid = internal.handle.pid
        record.status = 'running'
        this.notifyChange(record)
      }
      // Honour a stop that was requested while this follow-up was still in
      // its async window (persist + binary resolution above).
      if (this.stopRequestedDuringStart.has(owner.taskPath)) {
        this.stopRun(record.id)
      }
      return record
    } finally {
      this.pendingStarts.delete(owner.taskPath)
      this.stopRequestedDuringStart.delete(owner.taskPath)
    }
  }

  /** Request a graceful stop (SIGTERM, then SIGKILL after the grace period) */
  stopRun(runId: string): void {
    const internal = this.runs.get(runId)
    if (!internal || internal.exited || !internal.handle) return
    if (!ACTIVE_STATUSES.has(internal.record.status)) return
    if (internal.record.origin?.role === 'coordinator') {
      internal.chat?.end()
      internal.exited = true
      internal.record.status = 'interrupted'
      internal.record.endedAt = Date.now()
      this.persistSessionStateNow()
      this.notifyChange(internal.record)
      return
    }
    this.capture(internal)
    const isUnsaved = this.pendingClose.has(runId)
    if (isUnsaved) new Notice(t('aiChat.unsent.notSaved', 'Not saved. Copy your text before leaving this pane.'))
    // These are kept once more when the pane or Obsidian closes.
    if (internal.resumedChat || isUnsaved) this.stoppedPast.add(internal)
    if (internal.chat) this.stopped.add(internal)
    internal.chat?.stopRequest()
    internal.record.status = 'stopping'
    this.notifyChange(internal.record)
    internal.handle.stop()
  }

  getRuns(): AiRunRecord[] {
    return Array.from(this.runs.values(), (internal) => internal.record)
  }

  getRun(runId: string): AiRunRecord | undefined {
    return this.runs.get(runId)?.record
  }

  /** Whether terminals run in a broker that restartTerminals() can replace (LEV-405). */
  canRestartTerminals(): boolean {
    return (
      !this.disposed &&
      this.deps.chat === undefined &&
      typeof this.deps.terminal?.dispatcher.replaceBroker === 'function'
    )
  }

  /** Terminals a restartTerminals() would end. */
  countLiveTerminals(): number {
    return this.liveTerminalRuns().length
  }

  /** AI tasks among them; the restart flow stops their timers first. */
  countLiveTerminalTasks(): number {
    return this.liveTerminalRuns().filter((internal) => internal.record.host !== 'shell').length
  }

  /**
   * End every terminal and have the next one start on a new broker
   * (LEV-405). The broker outlives reloads and plugin updates, so this is the
   * way out when it can no longer start terminals: a Node.js upgrade removed
   * the binary it runs on, or it runs an older release's code.
   */
  async restartTerminals(): Promise<void> {
    const dispatcher = this.deps.terminal?.dispatcher
    if (this.disposed || typeof dispatcher?.replaceBroker !== 'function') {
      throw new Error('Terminals cannot be restarted here')
    }
    const targets = this.liveTerminalRuns()
    for (const internal of targets) this.stopRun(internal.record.id)
    await this.waitForRunsToExit(targets)
    await dispatcher.replaceBroker()
  }

  /**
   * Whether a new broker would end no terminal but this one (LEV-405). This
   * manager outlives a plugin hot reload, so it knows the terminals still on
   * the previous broker client too.
   */
  private isOnlyLiveTerminal(internal: InternalRun): boolean {
    return this.liveTerminalRuns().every((other) => other === internal)
  }

  private liveTerminalRuns(): InternalRun[] {
    return Array.from(this.runs.values()).filter(
      (internal) => internal.record.mode === 'terminal' && !internal.exited,
    )
  }

  /**
   * Wait for runs asked to stop. Ones still running after the grace period
   * are force-killed; past a further limit this gives up and lets the caller
   * find out (replaceBroker refuses while sessions remain).
   */
  private waitForRunsToExit(targets: InternalRun[]): Promise<void> {
    if (targets.every((internal) => internal.exited)) return Promise.resolve()
    return new Promise<void>((resolve) => {
      let settled = false
      const timers: number[] = []
      const finish = (): void => {
        if (settled) return
        settled = true
        for (const timer of timers) this.timer.clearTimeout(timer)
        this.listeners.delete(onChange)
        resolve()
      }
      const onChange: AiRunChangeListener = () => {
        if (targets.every((internal) => internal.exited)) finish()
      }
      this.listeners.add(onChange)
      timers.push(
        this.timer.setTimeout(() => {
          for (const internal of targets) {
            if (internal.exited) continue
            try {
              internal.handle?.forceKill?.()
            } catch (error) {
              this.deps.log?.('warn', '[AiTaskManager] Force kill for a terminal restart failed', error)
            }
          }
        }, DISPOSE_FORCE_KILL_MS),
        this.timer.setTimeout(finish, DISPOSE_FORCE_KILL_MS + RESTART_EXIT_LIMIT_MS),
      )
    })
  }

  /**
   * Whether the current final status has completed its log/transcript chain.
   * The pane uses this during mount so a final-status update followed by a
   * view remount cannot dispose the snapshot source while persistence is
   * still awaiting it.
   */
  isRunExitPersisted(runId: string): boolean {
    return this.runs.get(runId)?.exitPersisted === true
  }

  async listWorkspaceDirectory(
    rootPath: string,
    directoryPath?: string,
  ): Promise<WorkspaceDirectoryListing> {
    const workspaceFiles = this.requireWorkspaceFiles()
    return await workspaceFiles.listDirectory(rootPath, directoryPath)
  }

  async readWorkspaceFile(
    rootPath: string,
    filePath: string,
  ): Promise<WorkspaceFileDocument> {
    const workspaceFiles = this.requireWorkspaceFiles()
    return await workspaceFiles.readFile(rootPath, filePath)
  }

  async writeWorkspaceFile(
    rootPath: string,
    filePath: string,
    content: string,
    expectedVersion: WorkspaceFileVersion,
  ): Promise<WorkspaceFileDocument> {
    const workspaceFiles = this.requireWorkspaceFiles()
    return await workspaceFiles.writeFile(
      rootPath,
      filePath,
      content,
      expectedVersion,
    )
  }

  /**
   * Drop a FINISHED run's record from the manager. The pane calls this when
   * a run's view closes for good (× on a finished run, the stopped-run
   * auto-close on 'persisted', a rolled-back shell spawn) so a later view
   * remount does not resurrect the closed run and the record's buffers
   * become collectable. Active (not yet exited) runs are never released;
   * unknown ids are a no-op. The pending persist chain is unaffected — it
   * captured its InternalRun reference when the exit was queued.
   *
   * A run with terminals still open beside it (their parentRunId) is kept,
   * marked viewClosed, as the row those terminals are shown from; releasing
   * the last of them releases it too.
   */
  releaseRun(runId: string): void {
    if (this.pendingClose.has(runId) || this.retryInitial.has(runId)) return
    const internal = this.runs.get(runId)
    if (!internal) return
    if (!internal.exited || ACTIVE_STATUSES.has(internal.record.status)) return
    if (this.hasChildRuns(runId)) {
      if (internal.record.viewClosed) return
      internal.record.viewClosed = true
      this.persistSessionStateNow()
      return
    }
    internal.terminalListeners.clear()
    if (internal.chat) this.endedRuns.set(internal.chat, internal)
    this.runs.delete(runId)
    this.shellForeground.untrack(runId)
    this.shellTitles.forget(runId)
    this.persistSessionStateNow()
    const parentRunId = internal.record.parentRunId
    if (
      parentRunId !== undefined &&
      this.runs.get(parentRunId)?.record.viewClosed === true
    ) {
      this.releaseRun(parentRunId)
    }
  }

  /** Whether any run was opened beside `runId` (+, split, or resumed). */
  private hasChildRuns(runId: string): boolean {
    for (const internal of this.runs.values()) {
      if (internal.record.parentRunId === runId) return true
    }
    return false
  }

  /**
   * Stop whatever is (or is about to be) running for the task: stops the
   * registered active run, and when the only activity is an in-flight
   * startRun()/followUp() (the async window before the run registers), the
   * stop is queued and executed right after the dispatch lands. Returns
   * false, and does nothing, when the task has neither. Preferred entry point
   * for play/stop coupling.
   *
   * `evenIfRenamed` also reaches an AI whose note got this name outside
   * Obsidian. Only for a stop the user asked for: such a note can lose its
   * timer, and clearing that up must not end the AI.
   *
   * `belongsToOtherRow` spares the AI that another row of the note started.
   * `startedAt` is absent while that AI is still starting.
   */
  requestStopForTask(
    taskPath: string,
    { evenIfRenamed = false, belongsToOtherRow }: {
      evenIfRenamed?: boolean
      belongsToOtherRow?: (owner: { instanceId?: string; startedAt?: number }) => boolean
    } = {},
  ): boolean {
    const isOwn = (owner: TaskRunOwner) =>
      owner.taskPath === taskPath ||
      (evenIfRenamed && this.deps.isOwnedByTaskNote?.(owner, taskPath) === true)
    const activeRun =
      this.getActiveRunForTask(taskPath) ??
      this.getRuns().find(
        (record) => record.host !== 'shell' && holdsTask(record) && isOwn(record),
      )
    if (activeRun) {
      if (belongsToOtherRow?.(activeRun)) return false
      this.stopRun(activeRun.id)
      return true
    }
    const starting = [
      ...this.pendingStarts.values(),
      ...this.preparedStartReservations.values(),
    ].find(isOwn)
    if (starting && belongsToOtherRow?.({ instanceId: starting.instanceId })) return false
    // The start looks for the request under the path it began with.
    if (starting) this.stopRequestedDuringStart.add(starting.taskPath)
    return starting !== undefined
  }

  /**
   * Subscribe to a terminal run's raw output. The bounded replay buffer is
   * delivered synchronously on subscribe (one concatenated chunk) so a
   * re-rendered pane can restore the screen; live chunks follow. Unknown run
   * ids get a no-op disposer.
   */
  onTerminalData(runId: string, listener: AiTerminalDataListener): () => void {
    const internal = this.runs.get(runId)
    if (!internal || this.disposed) return () => undefined

    internal.terminalListeners.add(listener)
    const buffered = internal.terminalData
    if (buffered && buffered.totalLength > 0) {
      try {
        const tail = buffered.chunks.join('')
        const prefix = codexReplayPrefix(buffered.codexModes, tail)
        listener(prefix + tail)
        if (prefix) this.redrawCodex(internal)
      } catch (error) {
        this.deps.log?.('warn', '[AiTaskManager] Terminal replay listener failed', error)
      }
    }
    return () => {
      internal.terminalListeners.delete(listener)
      if (!internal.terminalListeners.size) internal.redraw?.finish()
    }
  }

  /**
   * Relay keyboard input to an active terminal run. Silent no-op for
   * unknown, finished, or headless runs (the pane simply has nowhere to
   * type into).
   */
  sendTerminalInput(runId: string, data: string): void {
    const internal = this.runs.get(runId)
    if (!internal || internal.exited || !internal.terminalHandle) return
    if (!ACTIVE_STATUSES.has(internal.record.status)) return
    internal.terminalHandle.write(data)
  }

  /** Keep the live OS PTY grid synchronized with xterm's fitted dimensions. */
  resizeTerminal(runId: string, cols: number, rows: number): void {
    const internal = this.runs.get(runId)
    if (!internal || internal.exited) return
    if (internal.record.mode !== 'terminal') return
    if (!ACTIVE_STATUSES.has(internal.record.status)) return
    internal.record.cols = cols
    internal.record.rows = rows
    // The pane opens synchronously from the first `starting` notification,
    // just before the dispatcher returns a terminal handle. Preserve that
    // exact first fit on the record so startPreparedRunCore spawns the PTY
    // with it; once a handle exists, resize the live PTY as usual.
    if (!internal.redraw || internal.redraw.waitingForFrame) {
      internal.terminalHandle?.resize?.(cols, rows)
    }
    this.scheduleSessionStatePersist()
  }

  getActiveRunForTask(taskPath: string): AiRunRecord | undefined {
    for (const internal of this.runs.values()) {
      // Shell sessions belong to no task note: they must never surface as a
      // task's active run (row chip, play/stop coupling, composer gating).
      if (internal.record.host === 'shell') continue
      if (
        internal.record.taskPath === taskPath &&
        holdsTask(internal.record)
      ) {
        return internal.record
      }
    }
    return undefined
  }

  /** Whether an AI of the task is at work, or still on its way with no run yet. */
  hasTaskRunLifecycle(taskPath: string): boolean {
    return (
      this.pendingStarts.has(taskPath) ||
      this.preparedStartReservations.has(taskPath) ||
      this.getActiveRunForTask(taskPath) !== undefined
    )
  }

  /**
   * Register the SINGLE snapshot provider used to read a terminal run's live
   * xterm buffer when its log note is composed at exit (preferred over the
   * ANSI-stripped PTY transcript file, which is TUI redraw garbage). A later
   * registration becomes active; unregistering it restores the most recently
   * registered provider that is still mounted. Registrations are represented
   * by distinct tokens so a stale disposer (or the same callback registered
   * twice) can remove only its own entry without clobbering a newer provider.
   */
  registerTerminalSnapshotProvider(provider: AiTerminalSnapshotProvider): () => void {
    const registration = { provider }
    this.terminalSnapshotProviders.push(registration)
    let unregistered = false
    return () => {
      if (unregistered) return
      unregistered = true
      const index = this.terminalSnapshotProviders.indexOf(registration)
      if (index >= 0) this.terminalSnapshotProviders.splice(index, 1)
    }
  }

  /** Drop cached binary locations (call when the path overrides change) */
  invalidateBinaryCache(): void {
    this.deps.binaryLocator.invalidateCache?.()
  }

  /** Subscribe to run changes. Returns a disposer that removes the listener. */
  onChange(listener: AiRunChangeListener): () => void {
    if (this.disposed) return () => undefined
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * Renderer replacement is not an app quit. Persist live broker identities
   * and close only this renderer's IPC transport; non-persistent processes
   * are stopped because no future renderer can safely own their callbacks.
   */
  persistSessionStateForRendererReload(): void {
    if (this.disposed) return
    this.persistSessionStateNow()
  }

  /**
   * Obsidian emits workspace `quit` for both a genuine application exit and
   * its normal renderer reload command. Ask the external broker to reap its
   * sessions after a short reconnect window instead of killing them
   * synchronously in the renderer. A new authenticated renderer cancels the
   * deadline; a real exit leaves the broker to perform bounded cleanup.
   *
   * Older/non-persistent dispatchers cannot provide that contract. The
   * caller deliberately treats the missing method as best-effort persistence
   * rather than an immediate stop, because an immediate stop would recreate
   * the reload data-loss bug this boundary exists to prevent.
   */
  async scheduleTerminalShutdownAfterGrace(
    graceMs: number,
    rendererLeaseToken?: string,
    rendererLeaseOwnerId?: string,
    rendererLeaseGeneration?: number,
  ): Promise<void> {
    if (this.disposed) return
    const dispatcher = this.deps.terminal?.dispatcher
    if (
      dispatcher?.isPersistent !== true ||
      typeof dispatcher.scheduleShutdownAfterGrace !== 'function'
    ) {
      return
    }
    try {
      if (rendererLeaseToken === undefined) {
        await dispatcher.scheduleShutdownAfterGrace(graceMs)
      } else {
        await dispatcher.scheduleShutdownAfterGrace(
          graceMs,
          rendererLeaseToken,
          rendererLeaseOwnerId,
          rendererLeaseGeneration,
        )
      }
    } catch (error) {
      // A broker from the previous plugin bundle may not know the new
      // protocol yet. Its existing clientless TTL remains the safe fallback.
      this.deps.log?.(
        'warn',
        '[AiTaskManager] Failed to arm terminal shutdown grace; using broker TTL',
        error,
      )
    }
  }

  /**
   * Reverse an ambiguous workspace-quit deadline after the renderer remains
   * alive long enough to prove the close was canceled. Old dispatchers do
   * not expose this protocol; feature detection keeps a retained manager
   * from the immediately preceding bundle compatible during hot upgrade.
   */
  async cancelTerminalShutdownAfterGrace(
    rendererLeaseToken?: string,
    rendererLeaseOwnerId?: string,
    rendererLeaseGeneration?: number,
  ): Promise<void> {
    if (this.disposed) return
    const dispatcher = this.deps.terminal?.dispatcher
    if (
      dispatcher?.isPersistent !== true ||
      typeof dispatcher.cancelDeferredShutdown !== 'function'
    ) {
      return
    }
    try {
      if (rendererLeaseToken === undefined) {
        await dispatcher.cancelDeferredShutdown()
      } else {
        await dispatcher.cancelDeferredShutdown(
          rendererLeaseToken,
          rendererLeaseOwnerId,
          rendererLeaseGeneration,
        )
      }
    } catch (error) {
      this.deps.log?.(
        'warn',
        '[AiTaskManager] Failed to cancel terminal shutdown grace',
        error,
      )
    }
  }

  async setTerminalRendererLeaseToken(
    rendererLeaseToken: string,
    rendererLeaseOwnerId?: string,
    rendererLeaseGeneration?: number,
  ): Promise<void> {
    if (this.disposed) return
    // The broker takes frames only under the newest lease, so every client a
    // live run still writes through moves to it, not just this instance's.
    const dispatchers = new Set<AiTerminalDispatcher>()
    if (this.deps.terminal) dispatchers.add(this.deps.terminal.dispatcher)
    for (const run of this.runs.values()) {
      if (!run.exited && run.terminalDispatcher) dispatchers.add(run.terminalDispatcher)
    }
    await Promise.all(
      [...dispatchers]
        .filter((dispatcher) => dispatcher.isPersistent === true)
        .map(async (dispatcher) => {
          await dispatcher.setRendererLeaseToken?.(
            rendererLeaseToken,
            rendererLeaseOwnerId,
            rendererLeaseGeneration,
          )
        }),
    )
  }

  /**
   * Stop only renderer-owned processes and wait through their force-kill
   * deadline. Terminal sessions owned by the external broker remain live for
   * renderer reload/restart and are reattached by the next manager.
   *
   * This method is invoked only after non-cancelable `pagehide` commits a
   * renderer transition. The earlier workspace `quit` event is ambiguous and
   * may represent a canceled close attempt, where stopping a headless run
   * would be data loss. NodeProcessGateway's synchronous renderer-exit reaper
   * is the last-resort path when Electron omits pagehide or tears down before
   * this bounded force-kill timer completes.
   */
  stopNonPersistentRunsForRendererTransitionAndWait(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    if (this.nonPersistentTransitionCleanup) {
      return this.nonPersistentTransitionCleanup
    }

    this.ledger?.close()
    // First, so that what a chat was just saying is kept too.
    this.leaveChats()
    this.persistSessionStateNow()
    const persistentTerminal =
      this.deps.terminal?.dispatcher.isPersistent === true
    const targets = Array.from(this.runs.values()).filter(
      (internal) =>
        !internal.exited &&
        internal.handle !== null &&
        internal.record.mode !== 'chat' &&
        !(internal.record.mode === 'terminal' && persistentTerminal),
    )
    if (targets.length === 0) return Promise.resolve()

    let finish: ((forceKill: boolean) => void) | null = null
    const completion = new Promise<void>((resolve) => {
      let settled = false
      let timerHandle: number | null = null
      const onChange: AiRunChangeListener = () => {
        if (targets.every((internal) => internal.exited)) {
          finish?.(false)
        }
      }
      finish = (forceKill) => {
        if (settled) return
        settled = true
        if (timerHandle !== null && !forceKill) {
          this.timer.clearTimeout(timerHandle)
        }
        this.listeners.delete(onChange)
        if (forceKill) {
          for (const internal of targets) {
            if (internal.exited || !internal.handle) continue
            try {
              internal.handle.forceKill?.()
            } catch (error) {
              this.deps.log?.(
                'warn',
                '[AiTaskManager] Renderer-transition force kill failed',
                error,
              )
            }
          }
        }
        resolve()
      }
      this.listeners.add(onChange)
      try {
        timerHandle = this.timer.setTimeout(
          () => finish?.(true),
          DISPOSE_FORCE_KILL_MS,
        )
      } catch (error) {
        this.deps.log?.(
          'warn',
          '[AiTaskManager] Renderer-transition timer failed',
          error,
        )
      }

      for (const internal of targets) {
        try {
          internal.handle?.stop()
        } catch (error) {
          this.deps.log?.(
            'warn',
            '[AiTaskManager] Failed to stop renderer-owned run',
            error,
          )
        }
      }
      if (targets.every((internal) => internal.exited)) {
        finish(false)
      } else if (timerHandle === null) {
        finish(true)
      }
    })
    const tracked = completion.finally(() => {
      if (this.nonPersistentTransitionCleanup === tracked) {
        this.nonPersistentTransitionCleanup = null
      }
    })
    this.nonPersistentTransitionCleanup = tracked
    return tracked
  }

  prepareForRendererReload(): void {
    if (this.disposed) return
    this.ledger?.close()
    this.leaveChats()
    this.persistSessionStateNow()
    const persistentTerminal =
      this.deps.terminal?.dispatcher.isPersistent === true
    for (const internal of this.runs.values()) {
      internal.redraw?.finish()
      internal.terminalListeners.clear()
      if (internal.exited || !internal.handle || internal.record.mode === 'chat') continue
      if (internal.record.mode === 'terminal' && persistentTerminal) continue
      try {
        internal.handle.stop()
      } catch (error) {
        this.deps.log?.(
          'warn',
          '[AiTaskManager] Failed to stop non-persistent run on renderer reload',
          error,
        )
      }
    }
    try {
      this.deps.terminal?.dispatcher.detach?.()
    } catch (error) {
      this.deps.log?.(
        'warn',
        '[AiTaskManager] Failed to detach terminal broker',
        error,
      )
    }
    this.listeners.clear()
    this.terminalSnapshotProviders.length = 0
  }

  /**
   * Ends the agents of the chats without ending their runs: the next window
   * finds the runs cut off, and their conversations can be gone on with.
   */
  /** The window goes away: nothing asked now could be answered. */
  private isLeaving = false
  /** What a stopped chat left is kept now or never, also where another run goes on with that chat. */
  private isLastKeep = false

  private leaveChats(): void {
    // Renderer reload retires the manager before the view. Only a successful
    // ticket write suppresses the ordinary interrupted-run snapshot below.
    for (const { record } of this.runs.values()) {
      try { this.beforeLeave.get(record)?.() } catch { /* keep the existing fallback */ }
      this.beforeLeave.delete(record)
    }
    this.isLastKeep = true
    this.captureStopped(true)
    this.isLeaving = true
    this.receiptCleanup.clear()
    this.closeViewedConversation()
    this.cancelChoice?.()
    for (const run of this.runs.values()) {
      const { chat, record } = run
      chat?.end()
      // The record of the run leads back to its chat once Obsidian was started again: its words stay there.
      if (chat && !this.closedRuns.has(record.id)) this.keepQueued(chat, record)
    }
  }

  /** What still waits goes back to the box when the chat goes on, unless the copy of an earlier run has it. */
  private keepQueued(chat: ChatConversation, record: AiRunRecord): void {
    if (record.origin?.role === 'coordinator') return chat.end()
    if (this.isWithBot(record)) return chat.finishReply()
    const thread = this.deps.chatThreads?.find(record.host, record.sessionId)
    try {
      const rows = thread && thread.id !== record.id ? this.chatRecovery(thread.id, record.sessionId)?.rows : undefined
      for (const draft of rows ? chat.queue : []) {
        const delivery = bound(chat, draft)
        if (delivery && chat.transferredFrom(delivery) && rows?.some(({ id }) => id === delivery.id)) chat.unqueue(draft.id)
      }
    } catch { /* Unreadable: rather twice than not at all. */ }
    record.undelivered = chat.keepQueued()
    record.waiting = undefined
  }

  /** Stop every active run. Idempotent; see disposeAndWait for app quit. */
  dispose(): void {
    this.isLastKeep = true
    this.captureStopped()
    for (const conversation of [...this.asking]) conversation.end()
    if (this.disposed) return
    for (const { chat, record } of this.runs.values()) {
      if (chat && !this.closedRuns.has(record.id)) this.keepQueued(chat, record)
    }
    this.disposed = true
    this.ledger?.switchOff()
    const unstarted = [...this.runs.values()].filter((internal) => internal.relaunching && !internal.exited)
    this.ledger?.ended(unstarted.map(({ record }) => currentRunId(record)))
    this.viewed?.end()
    if (this.renameRef) this.deps.app.vault.offref?.(this.renameRef)
    this.preparedStartReservations.clear()
    this.stopRequestedDuringStart.clear()
    this.shellForeground.dispose()
    this.shellTitles.clear()

    // Persist the pre-stop statuses first. Exit callbacks may race the
    // SIGTERM sweep below, but once disposed they must not overwrite these
    // snapshots with `stopped`; the next manager restores them safely as
    // interrupted and preserves their replay/history in the pane.
    this.persistSessionStateNow()

    const activeHandles: AiRunProcessHandle[] = []
    for (const internal of this.runs.values()) {
      internal.redraw?.finish()
      internal.terminalListeners.clear()
      if (internal.exited || !internal.handle) continue
      activeHandles.push(internal.handle)
      try {
        internal.handle.stop()
      } catch (error) {
        this.deps.log?.('warn', '[AiTaskManager] Failed to stop run on dispose', error)
      }
    }

    let handleStopCompletion: Promise<void>
    if (activeHandles.length > 0) {
      const forceKillHandles = () => {
        for (const handle of activeHandles) {
          try {
            handle.forceKill?.()
          } catch (error) {
            this.deps.log?.('warn', '[AiTaskManager] Force kill failed', error)
          }
        }
      }
      handleStopCompletion = new Promise<void>((resolve) => {
        try {
          this.timer.setTimeout(() => {
            forceKillHandles()
            resolve()
          }, DISPOSE_FORCE_KILL_MS)
        } catch (error) {
          this.deps.log?.('warn', '[AiTaskManager] Dispose timer failed', error)
          forceKillHandles()
          resolve()
        }
      })
    } else {
      handleStopCompletion = Promise.resolve()
    }

    let terminalShutdownCompletion = Promise.resolve()
    try {
      terminalShutdownCompletion = Promise.resolve(
        this.deps.terminal?.dispatcher.shutdown?.(this.onSessionsEnded),
      ).catch((error: unknown) => {
        this.disposeError =
          error instanceof Error ? error : new Error(String(error))
        this.disposeShutdownFailed = true
        this.deps.log?.(
          'warn',
          '[AiTaskManager] Terminal broker shutdown failed',
          error,
        )
      })
    } catch (error) {
      this.disposeError =
        error instanceof Error ? error : new Error(String(error))
      this.disposeShutdownFailed = true
      this.deps.log?.(
        'warn',
        '[AiTaskManager] Terminal broker shutdown failed',
        error,
      )
    }
    this.disposeCompletion = Promise.all([
      handleStopCompletion,
      terminalShutdownCompletion,
    ]).then(() => {
      if (this.disposeError !== null) throw this.disposeError
    })
    // Runtime lease expiry can call dispose() without awaiting. Attach a
    // passive rejection observer so a truthful broker-shutdown failure does
    // not become an unhandled rejection; disposeAndWait() still awaits the
    // original promise and receives the same failure after force-kill cleanup.
    void this.disposeCompletion.catch(() => undefined).then(() => {
      if (!this.deps.terminal?.dispatcher.isPersistent) return
      this.ledger?.stopWatchingTerminals()
      for (const internal of this.runs.values()) this.reportCliLog(internal)
    })

    this.listeners.clear()
    this.terminalSnapshotProviders.length = 0
  }

  /**
   * Dispose and resolve only after the SIGKILL escalation has run. Obsidian's
   * workspace quit event can register this Promise in its Tasks collection,
   * keeping the renderer alive long enough for the grace timer to fire.
   */
  async disposeAndWait(): Promise<void> {
    this.dispose()
    // Do not hide the first truthful failure with an automatic tight retry.
    // A later caller (notably workspace quit after settings OFF) gets a fresh
    // authenticated shutdown attempt instead of reusing a rejected Promise.
    if (this.disposeShutdownFailed) {
      const originalCleanup = (
        this.disposeCompletion ?? Promise.resolve()
      ).catch(() => undefined)
      let retryError: unknown
      const observedRetry = this.retryTerminalShutdown().catch((error: unknown) => {
        retryError = error
      })
      // Promise.all would fail fast on the retry and let Obsidian finish quit
      // before the original SIGKILL deadline. Observe the retry rejection,
      // wait for both branches, then report it.
      await Promise.all([originalCleanup, observedRetry])
      if (retryError !== undefined) {
        throw retryError instanceof Error
          ? retryError
          : new Error(
            typeof retryError === 'string'
              ? retryError
              : 'Terminal shutdown retry failed',
          )
      }
      return
    }
    await (this.disposeCompletion ?? Promise.resolve())
  }

  /**
   * The broker confirmed that these sessions' processes are gone. The only
   * sign of it: after dispose() no terminal reports its exit, and shutdown()
   * also settles when the broker had died and left them running.
   */
  private readonly onSessionsEnded = (sessionIds: readonly string[]): void => {
    const ended = [...this.runs.values()].filter(({ record }) =>
      sessionIds.includes(record.terminalSessionId ?? ''))
    this.ledger?.ended(ended.map(({ record }) => currentRunId(record)))
    for (const internal of ended) this.reportCliLog(internal)
  }

  /** The ledger waits for the log of a CLI that had ended before its shell was cut off. */
  private reportCliLog(internal: InternalRun): void {
    const { ledger } = this
    if (!ledger?.awaitsLog(currentRunId(internal.record))) return
    void internal.persistQueue.then(async () =>
      ledger.logged(currentRunId(internal.record), await this.cliLogWasSaved(internal)))
  }

  private retryTerminalShutdown(): Promise<void> {
    if (this.disposeShutdownRetry) return this.disposeShutdownRetry
    let retry: Promise<void>
    try {
      retry = Promise.resolve(
        this.deps.terminal?.dispatcher.shutdown?.(this.onSessionsEnded),
      )
    } catch (error) {
      retry = Promise.reject(
        error instanceof Error ? error : new Error(String(error)),
      )
    }
    const tracked = retry
      .then(() => {
        this.disposeError = null
        this.disposeShutdownFailed = false
      })
      .catch((error: unknown) => {
        this.disposeError =
          error instanceof Error ? error : new Error(String(error))
        this.disposeShutdownFailed = true
        throw this.disposeError
      })
      .finally(() => {
        if (this.disposeShutdownRetry === tracked) {
          this.disposeShutdownRetry = null
        }
      })
    this.disposeShutdownRetry = tracked
    void tracked.catch(() => undefined)
    return tracked
  }

  private redrawCodex(internal: InternalRun): void {
    const { record, terminalHandle } = internal
    if (record.host !== 'codex' || internal.exited || internal.redraw || !terminalHandle?.resize) return
    const cols = record.cols ?? DEFAULT_TERMINAL_COLS
    const rows = record.rows ?? DEFAULT_TERMINAL_ROWS
    internal.redraw = requestCodexRedraw(
      this.timer,
      cols,
      rows,
      (width, height) => terminalHandle.resize?.(width, height),
      () => [record.cols ?? cols, record.rows ?? rows],
      () => { internal.redraw = undefined },
    )
  }

  /** The CLI exit file of a new endsWithProcess run, or undefined (it then ends with its shell). */
  private createCliExitFile(runId: string): string | undefined {
    const files = this.deps.terminal?.cliExitFile
    if (!files) return undefined
    const path = files.path(runId)
    return files.create(path) ? path : undefined
  }

  /** The bootstrap's marker says the CLI ended; the file says when. Replays count too. */
  private noticeCliExitMarker(internal: InternalRun, chunk: string): void {
    if (!internal.cliExitFile || internal.record[CLI_ENDED_AT] !== undefined) return
    const seen = (internal.cliMarkerTail ?? '') + chunk
    internal.cliMarkerTail = seen.slice(-(CLI_EXIT_MARKER.length - 1))
    if (seen.includes(CLI_EXIT_MARKER)) void this.readCliExit(internal)
  }

  /**
   * Records once when an endsWithProcess run's CLI ended (LEV-607), and
   * writes its note then, as of that end. The run stays active as a shell.
   */
  private async readCliExit(internal: InternalRun): Promise<void> {
    const path = internal.cliExitFile
    const files = this.deps.terminal?.cliExitFile
    if (!path || !files) return
    let text: string
    try {
      text = await files.read(path)
    } catch {
      return
    }
    const exit = parseCliExit(text)
    const { record } = internal
    if (!exit || internal.cliExitFile !== path || internal.exited || this.disposed) return
    internal.cliExitFile = undefined
    record[CLI_ENDED_AT] = Math.min(Math.max(exit.endedAt, record.startedAt), Date.now())
    void files.remove(path)
    this.persistSessionStateNow()
    this.notifyChange(record)
    const cliEnd = {
      status: exit.exitCode === 0 ? 'succeeded' : 'failed',
      endedAt: record[CLI_ENDED_AT],
      exitCode: exit.exitCode,
    } as const
    internal.persistQueue = internal.persistQueue.then(() => this.persistTerminalRunLog(internal, cliEnd))
  }

  /**
   * Buffer a raw terminal chunk (bounded ring, whole-chunk eviction) and fan
   * it out to subscribers. Terminal output deliberately bypasses
   * record.events and onChange: the pane consumes it via onTerminalData.
   */
  private handleTerminalData(internal: InternalRun, chunk: string, modes?: string): void {
    if (chunk.length === 0) return
    this.noticeCliExitMarker(internal, chunk)
    // An attach replay repeats frames painted before the redraw. Only live
    // output shows whether Codex has painted at the requested size.
    if (modes === undefined) internal.redraw?.observe(chunk)
    const codex = internal.record.host === 'codex'
    const attached = codex && modes !== undefined
    const buffer = attached ? { chunks: [] as string[], totalLength: 0, codexModes: modes }
      : internal.terminalData ?? { chunks: [], totalLength: 0 }
    internal.terminalData = buffer
    // From an empty buffer every mode change is seen, so none can be missed.
    if (codex && buffer.codexModes === undefined && buffer.totalLength === 0) buffer.codexModes = ''

    // Oversized single chunk: keep only its tail.
    const trimmed =
      chunk.length > TERMINAL_DATA_BUFFER_LIMIT
        ? chunk.slice(chunk.length - TERMINAL_DATA_BUFFER_LIMIT)
        : chunk
    buffer.chunks.push(trimmed)
    buffer.totalLength += trimmed.length
    while (buffer.totalLength > TERMINAL_DATA_BUFFER_LIMIT && buffer.chunks.length > 1) {
      const evicted = buffer.chunks.shift()
      buffer.totalLength -= evicted?.length ?? 0
      if (codex && evicted) buffer.codexModes = advanceCodexModes(buffer.codexModes ?? '', evicted)
    }
    if (codex && trimmed.length < chunk.length) {
      buffer.codexModes = advanceCodexModes(buffer.codexModes ?? '', chunk.slice(0, -trimmed.length))
    }
    // Output-only churn (TUI spinners emit chunks continuously) uses the lazy
    // idle tier; status-driven saves keep the prompt default, and saveNow on
    // renderer reload still captures this buffer synchronously either way.
    this.scheduleSessionStatePersist(AI_RUN_SESSION_SAVE_IDLE_DELAY_MS)
    this.trackShellTitle(internal, chunk)

    const prefix = attached ? codexReplayPrefix(modes, chunk) : ''
    for (const listener of Array.from(internal.terminalListeners)) {
      try {
        listener(prefix + chunk)
      } catch (error) {
        this.deps.log?.('warn', '[AiTaskManager] Terminal data listener failed', error)
      }
    }
    if (prefix && internal.terminalListeners.size) this.redrawCodex(internal)
  }

  /** Feed a shell session's output to its title parser; relabel the tab on change. */
  private trackShellTitle(internal: InternalRun, chunk: string): void {
    const record = internal.record
    if (record.host !== 'shell' || internal.exited) return
    const probeAvailable = typeof this.deps.terminal?.probeShellForeground === 'function'
    const { changed, pollSoon } = this.shellTitles.handleOutput(
      record,
      chunk,
      probeAvailable,
      internal.shellPath,
    )
    // A program with a new name is often one that just started. Spinner
    // frames that clean to the same title do not ask again.
    if (pollSoon) this.shellForeground.pollSoon()
    if (changed) this.notifyChange(record)
  }

  /**
   * Watch a shell session's foreground from the moment its transcript path is
   * known until it stops being active; every status change passes through
   * notifyChange, so this is the one place that starts and stops it.
   */
  private syncShellForegroundTracking(record: AiRunRecord): void {
    if (record.host !== 'shell') return
    const internal = this.runs.get(record.id)
    const active =
      internal !== undefined &&
      internal.record === record &&
      !internal.exited &&
      ACTIVE_STATUSES.has(record.status)
    const watchable =
      active &&
      record.mode === 'terminal' &&
      typeof record.transcriptPath === 'string' &&
      record.transcriptPath.length > 0 &&
      typeof this.deps.terminal?.probeShellForeground === 'function'
    if (watchable) {
      this.shellForeground.track(record.id, record.transcriptPath as string)
      return
    }
    this.shellForeground.untrack(record.id)
    // An ended session runs nothing: its tab goes back to its own name.
    if (!active) clearShellTerminalName(record, this.shellTitles)
  }

  private handleEvent(internal: InternalRun, event: AiStreamEvent): void {
    if (
      event.kind === 'init' &&
      typeof event.sessionId === 'string' &&
      event.sessionId.length > 0
    ) {
      // Keep the LATEST session id: resuming a claude session mints a new
      // one, and the next follow-up must chain from it.
      this.unissuedRuns.delete(internal.record)
      internal.record.sessionId = event.sessionId
    }
    const { turns } = internal.record
    if (turns && event.kind === 'init' && event.cliVersion !== undefined) {
      turns.cli = { version: event.cliVersion }
    }
    if (event.kind === 'result') internal.cliResult = event
    const kept = eventOfCurrentTurn(internal.record, event)
    this.appendEvent(internal.record, kept)
    appendBoundedEvent(internal.unlogged, kept)
    this.notifyChange(internal.record)
  }

  /**
   * Every way a run gets a terminal goes through here, so no run loses track
   * of the dispatcher its handle writes through. The caller assigns the result
   * to run.handle, where the assignment keeps it narrowed to non-null.
   */
  private bindTerminal(
    internal: InternalRun,
    terminalHandle: TerminalRunHandle,
    dispatcher: AiTerminalDispatcher,
  ): TerminalRunHandle {
    internal.terminalHandle = terminalHandle
    internal.terminalDispatcher = dispatcher
    return terminalHandle
  }

  /**
   * The persistent terminal broker reports the wrapper PID asynchronously
   * after spawn/reattach. Keep it on the same run record so TaskChute remains
   * coupled to the exact live process across renderer replacement.
   */
  private handleTerminalAttached(
    internal: InternalRun,
    pid: number | undefined,
    transcriptPath: string | undefined,
  ): void {
    if (
      this.disposed ||
      internal.exited ||
      this.runs.get(internal.record.id) !== internal
    ) {
      return
    }
    if (typeof pid === 'number' && Number.isInteger(pid) && pid > 0) {
      internal.record.pid = pid
    }
    if (
      typeof transcriptPath === 'string' &&
      transcriptPath.length > 0 &&
      transcriptPath.length <= 8 * 1024
    ) {
      internal.record.transcriptPath = transcriptPath
    }
    if (internal.record.status === 'starting') {
      internal.record.status = 'running'
    }
    // The CLI may have ended while no window listened: its file still says so.
    if (internal.cliExitFile) void this.readCliExit(internal)
    // A reconnect attaches without resending the last size. If the resize
    // that ended a Codex redraw was lost with the broker, send it again.
    const { record, terminalHandle, redraw } = internal
    if (record.host === 'codex' && terminalHandle && record.cols && record.rows && (!redraw || redraw.waitingForFrame)) {
      terminalHandle.resize?.(record.cols, record.rows)
    }
    this.notifyChange(internal.record)
  }

  /** Bounded append into the record's event buffer (see appendBoundedEvent) */
  private appendEvent(record: AiRunRecord, event: AiStreamEvent): void {
    const buffer: BoundedEventBuffer = {
      events: record.events,
      omittedCount: record.omittedEventCount ?? 0,
    }
    appendBoundedEvent(buffer, event)
    if (buffer.omittedCount > 0) {
      record.omittedEventCount = buffer.omittedCount
    }
  }

  private handleExit(internal: InternalRun, outcome: AiRunExitOutcome): void {
    if (internal.exited) return
    internal.redraw?.finish()
    internal.exited = true
    internal.relaunching = false
    internal.exitPersisted = false

    const record = internal.record
    // Every exit replaces the notice: a lost connection or dropped input
    // belongs to the live session, not to a run that then ended normally.
    // A failure of the terminal machinery itself says why, so the failed tab
    // does not just show an empty screen.
    record.terminalNotice =
      outcome.terminalFailure !== undefined && record.mode === 'terminal'
        ? terminalFailureNotice(outcome.terminalFailure, outcome.errorMessage)
        : undefined
    record.status = outcome.status
    record.endedAt = Date.now()
    record.exitCode = outcome.exitCode
    if (outcome.errorMessage !== undefined) {
      record.errorMessage = outcome.errorMessage
    }
    this.notifyChange(record)
    this.queueExitPersist(internal)
  }

  /**
   * Tell the user something about a live terminal's machinery. It goes on
   * the record for the pane to show; the broker client already limits how
   * often each kind can fire.
   */
  private setTerminalNotice(
    internal: InternalRun,
    notice: NonNullable<AiRunRecord['terminalNotice']>,
  ): void {
    if (this.disposed || internal.exited || internal.record.mode !== 'terminal') {
      return
    }
    internal.record.terminalNotice = notice
    this.notifyChange(internal.record)
  }

  /**
   * Chain the run-exit persist onto the run's queue and end it with the
   * 'persisted' notification. Shared by child-process exits (handleExit) and
   * the dispatch-throw catch paths in startRun/followUp, so EVERY exit ends
   * with 'persisted'. After dispose the note is skipped, but a terminal
   * run's transcript temp file must still not be left in the OS tmpdir.
   */
  private queueExitPersist(internal: InternalRun): void {
    const record = internal.record
    internal.exitPersisted = false
    if (internal.cliExitFile) {
      const path = internal.cliExitFile
      internal.cliExitFile = undefined
      void this.deps.terminal?.cliExitFile?.remove(path)
    }
    if (this.disposed) {
      this.cleanUpTranscript(internal)
      this.reportCliLog(internal)
      return
    }
    if (record.host === 'shell' || record.taskPath === '') {
      // Shell sessions (and conversations of no task) leave NO note and never prune; only the PTY
      // transcript temp file is consumed before the closing notification.
      internal.persistQueue = internal.persistQueue
        .then(() => this.discardTranscript(internal))
        .then(() => {
          this.dropStoppedReplayBuffer(internal)
          this.notifyPersisted(internal)
        })
      return
    }
    if (record.mode === 'terminal' && record[CLI_ENDED_AT] !== undefined) {
      // Its note was written when the CLI ended; the shell after it leaves none.
      const transcriptPath = record.transcriptPath
      internal.persistQueue = internal.persistQueue
        .then(async () => {
          this.ledger?.logged(record.id, await this.cliLogWasSaved(internal))
          if (transcriptPath !== undefined) await this.deps.terminal?.readAndDeleteFile(transcriptPath).catch(() => '')
        })
        .then(() => {
          this.dropStoppedReplayBuffer(internal)
          this.notifyPersisted(internal)
        })
      return
    }
    if (record.mode === 'terminal') {
      internal.persistQueue = internal.persistQueue
        .then(() => this.persistTerminalRunLog(internal))
        .then(() => {
          this.dropStoppedReplayBuffer(internal)
          this.notifyPersisted(internal)
        })
      return
    }
    if (record.turns) {
      const version = record.turns.cli?.version
      record.turns.cli = reportOfEndedTurn(version, internal.cliResult, record.exitCode, record.status === 'stopped')
    }
    internal.persistQueue = internal.persistQueue
      .then(() => this.persistTurnLog(internal))
      .then(() => this.notifyPersisted(internal))
  }

  private async cliLogWasSaved({ record, cliLogSaved }: InternalRun): Promise<boolean> {
    if (cliLogSaved !== undefined) return cliLogSaved
    if (record.logNotePath !== undefined) return true
    // A reload can capture the session after the note was created but before its path came back.
    try {
      await this.ledger?.whenVaultListed()
      return Boolean(await this.deps.logWriter.findRunLog?.(record))
    } catch (error) {
      this.deps.log?.('warn', '[AiTaskManager] Failed to look for a run log', error)
      return false
    }
  }

  /**
   * End-of-persist-chain notification (see AiRunChangeType). The pane closes
   * a stopped run's tab on this event — never on the status update — so the
   * terminal snapshot consumed by the persist above always found its adapter
   * alive. Skipped after dispose (listeners are cleared there anyway).
   */
  private notifyPersisted(internal: InternalRun): void {
    if (this.disposed || this.pendingClose.has(internal.record.id)) return
    internal.exitPersisted = true
    this.notifyChange(internal.record, 'persisted')
    // The conversation itself stays in the agent's own history.
    if (internal.record.mode === 'chat' && internal.record.status === 'stopped') this.releaseRun(internal.record.id)
  }

  /**
   * Free a STOPPED run's terminal replay buffer at the end of its persist
   * chain: the pane never re-shows stopped runs (their view auto-closed on
   * 'persisted'), so the buffered output could never be replayed again and
   * would sit as dead memory (up to TERMINAL_DATA_BUFFER_LIMIT per run).
   * Succeeded/failed runs keep their buffer — a pane remount re-creates
   * their views and restores the screen from it.
   */
  private dropStoppedReplayBuffer(internal: InternalRun): void {
    if (internal.record.status === 'stopped') {
      internal.terminalData = null
    }
  }

  /** Best-effort removal of a terminal run's transcript temp file */
  private cleanUpTranscript(internal: InternalRun): void {
    const transcriptPath = internal.record.transcriptPath
    if (transcriptPath === undefined || !this.deps.terminal) return
    if (!this.claimTranscriptPath(internal, transcriptPath)) return
    void this.deps.terminal.readAndDeleteFile(transcriptPath).catch(() => undefined)
  }

  /**
   * Awaitable transcript consumption used by the shell-session persist
   * chain (ordering matters there: cleanup completes before 'persisted').
   * Never rejects.
   */
  private async discardTranscript(internal: InternalRun): Promise<void> {
    const transcriptPath = internal.record.transcriptPath
    if (transcriptPath === undefined || !this.deps.terminal) return
    if (!this.claimTranscriptPath(internal, transcriptPath)) return
    try {
      await this.deps.terminal.readAndDeleteFile(transcriptPath)
    } catch {
      // Best-effort cleanup: a missing/locked temp file is not fatal.
    }
  }

  /**
   * Atomically claim a temp transcript before its asynchronous read/delete.
   * Broker `onExit` and `onUnavailable` can race (including after dispose);
   * every path goes through this gate so the same file is never consumed
   * twice while still allowing distinct broker-confirmed paths to be cleaned.
   */
  private claimTranscriptPath(
    internal: InternalRun,
    transcriptPath: string,
  ): boolean {
    if (internal.consumedTranscriptPaths.has(transcriptPath)) return false
    internal.consumedTranscriptPaths.add(transcriptPath)
    if (internal.record.transcriptPath === transcriptPath) {
      internal.record.transcriptPath = undefined
    }
    return true
  }

  /**
   * Best-effort snapshot of the run's live xterm buffer through the registered
   * providers, newest first. A pane may not own every run, so an absent/blank
   * result or a provider failure falls through to the next still-mounted pane.
   * Returns undefined only when none can provide text; the caller then falls
   * back to the transcript file.
   */
  private async captureTerminalSnapshot(
    runId: string,
  ): Promise<string | undefined> {
    const registrations = [...this.terminalSnapshotProviders].reverse()
    for (const { provider } of registrations) {
      let timeoutHandle: number | null = null
      const timeoutMarker = Symbol('terminal-snapshot-timeout')
      try {
        let timeoutPromise: Promise<typeof timeoutMarker>
        try {
          timeoutPromise = new Promise((resolve) => {
            timeoutHandle = this.timer.setTimeout(
              () => resolve(timeoutMarker),
              TERMINAL_SNAPSHOT_PROVIDER_TIMEOUT_MS,
            )
          })
        } catch (error) {
          this.deps.log?.(
            'warn',
            '[AiTaskManager] Terminal snapshot timeout could not be armed',
            error,
          )
          continue
        }
        const text = await Promise.race([
          Promise.resolve().then(() => provider(runId)),
          timeoutPromise,
        ])
        if (text === timeoutMarker) {
          this.deps.log?.(
            'warn',
            '[AiTaskManager] Terminal snapshot provider timed out',
            runId,
          )
          continue
        }
        if (typeof text === 'string' && text.trim().length > 0) return text
      } catch (error) {
        this.deps.log?.(
          'warn',
          '[AiTaskManager] Terminal snapshot provider failed',
          error,
        )
      } finally {
        if (timeoutHandle !== null) {
          try {
            this.timer.clearTimeout(timeoutHandle)
          } catch {
            // The timeout already fired or its owner window is closing.
          }
        }
      }
    }
    return undefined
  }

  /**
   * Terminal-run persistence: write ONE log note through the shared writer
   * paths (with retention pruning). The transcript body prefers the live
   * xterm buffer snapshot — the raw `script` transcript is a TUI
   * screen-drawing byte stream (alternate screen, cursor moves) whose
   * ANSI-stripped remains are mostly spinner fragments, while the xterm
   * buffer holds the readable final screen. The provider first waits for
   * xterm's asynchronous write queue to drain; the pane keeps the adapter
   * alive until the later `persisted` notification. The PTY transcript temp
   * file is always consumed (deleted) either way; its stripped content is
   * only used when no snapshot was available. Never rejects.
   */
  private async persistTerminalRunLog(
    internal: InternalRun,
    cliEnd?: Pick<AiRunRecord, 'status' | 'endedAt' | 'exitCode'>,
  ): Promise<void> {
    const record = internal.record
    const snapshot = await this.captureTerminalSnapshot(record.id)
    const bufferedReplay = internal.terminalData?.chunks.join('') ?? ''
    // An unavailable restored session may have neither a mounted xterm nor
    // a broker-confirmed temp path. Its bounded local replay is still better
    // evidence than an empty log, and is safe to use only as the final
    // fallback after ANSI normalization.
    const bufferedTranscript =
      bufferedReplay.length > 0 ? stripAnsiSequences(bufferedReplay) : ''
    let transcript = snapshot ?? bufferedTranscript
    const transcriptPath = record.transcriptPath
    if (
      transcriptPath !== undefined &&
      this.deps.terminal &&
      this.claimTranscriptPath(internal, transcriptPath)
    ) {
      try {
        const rawTranscript =
          await this.deps.terminal.readAndDeleteFile(transcriptPath)
        const projectionInput =
          rawTranscript.length > TERMINAL_TRANSCRIPT_STRIP_INPUT_LIMIT
            ? `${TERMINAL_TRANSCRIPT_STRIP_TRUNCATED_MARKER}\n${rawTranscript.slice(
                -TERMINAL_TRANSCRIPT_STRIP_INPUT_LIMIT,
              )}`
            : rawTranscript
        const fileTranscript = stripAnsiSequences(projectionInput)
        if (
          snapshot === undefined &&
          fileTranscript.trim().length > 0
        ) {
          transcript = fileTranscript
        }
      } catch (error) {
        if (snapshot === undefined && transcript.trim().length === 0) {
          transcript = TERMINAL_TRANSCRIPT_UNAVAILABLE_PLACEHOLDER
        }
        this.deps.log?.(
          'warn',
          '[AiTaskManager] Failed to read the terminal transcript',
          transcriptPath,
          error,
        )
      }
    }

    try {
      const writer = this.deps.logWriter
      const logged = cliEnd ? { ...record, ...cliEnd } : record
      const result = writer.writeTerminalRunLog
        ? await writer.writeTerminalRunLog(logged, transcript)
        : await writer.writeRunLog(logged)
      if (typeof result === 'string' && result.length > 0) {
        record.logNotePath = result
      }
      if (cliEnd) internal.cliLogSaved = true
      else this.ledger?.logged(record.id, true)
    } catch (error) {
      this.deps.log?.('warn', '[AiTaskManager] Failed to write run log', error)
      if (cliEnd) internal.cliLogSaved = false
      else this.ledger?.logged(record.id, false)
    }
    try {
      await this.deps.logWriter.pruneOldLogs()
    } catch (error) {
      this.deps.log?.('warn', '[AiTaskManager] Failed to prune old run logs', error)
    }
  }

  /**
   * One new note for the turn that just ended. Its events leave `unlogged` only
   * once the note is there. Never rejects: both the write and the prune
   * failures are logged.
   */
  private async persistTurnLog(internal: InternalRun): Promise<void> {
    const { record } = internal
    // The warning is about the message, which is said on the screen. It is no output of the AI.
    const events = record.mode === 'chat' ? answeredEvents(internal.unlogged.events.filter((event) =>
      event.kind !== 'stderr' || event.text !== deliveryWarning())) : internal.unlogged.events
    let finish: (() => boolean) | undefined
    if (record.mode === 'chat') {
      const owner = this.owners.get(internal)
      const receipts = events.flatMap(e => this.proofs.get(e) ?? [])
      // Not for the log: what the AI is known to have is not offered to be sent again.
      if (owner && this.original(owner) && owner.sessionId === record.sessionId && owner.taskPath === record.taskPath &&
          owner.taskId === record.taskId && owner.host === record.host && owner.runId === record.id) {
        finish = this.deps.sessionState?.claimOutput?.(owner, 'log', receipts)
      }
      if (events.every(({ kind }) => kind === 'init')) { this.ledger?.logged(record.id, 'none'); return }
    }
    const entry = turnLogRecord(record, events)
    try {
      const path = await this.deps.logWriter.writeRunLog(
        entry,
        entry.id === record.id
          ? undefined
          : {
              costUsd: followUpCost(
                internal.previousCliReport,
                record.turns?.cli?.version,
                internal.cliResult,
              ),
              // Claude counts the turn alone (seen on 2.1.346). What
              // antigravity counts in a follow-up is not known.
              numTurns: record.host === 'claude' ? internal.cliResult?.numTurns : undefined,
              previousNote: record.turns?.lastNote,
            },
      )
      if (typeof path === 'string' && path) finish?.()
      this.setTurnLogged(internal, entry.id, path)
      this.ledger?.logged(entry.id, true)
    } catch (error) {
      this.deps.log?.('warn', '[AiTaskManager] Failed to write run log', error)
      this.ledger?.logged(entry.id, false)
    }
    try {
      await this.deps.logWriter.pruneOldLogs()
    } catch (error) {
      this.deps.log?.('warn', '[AiTaskManager] Failed to prune old run logs', error)
    }
  }

  private setTurnLogged(internal: InternalRun, runId: string, path: unknown): void {
    internal.unlogged = bufferOf([])
    const { turns } = internal.record
    if (turns && typeof path === 'string' && path.length > 0) {
      turns.lastNote = { path, runId }
    }
  }

  /**
   * A window that went away right after writing a note had no time to save that
   * it had. Looked for once, before a restored conversation goes on.
   */
  private async adoptUnknownNote(internal: InternalRun): Promise<void> {
    if (!internal.mayHaveUnknownNote) return
    internal.mayHaveUnknownNote = false
    const entry = turnLogRecord(internal.record, internal.unlogged.events)
    // An earlier release used one id for every turn: its note is known, and
    // does not have the turn that was cut off.
    if (internal.record.turns?.lastNote?.runId === entry.id) return
    try {
      const path = await this.deps.logWriter.findRunLog?.(entry)
      if (path) this.setTurnLogged(internal, entry.id, path)
    } catch (error) {
      this.deps.log?.('warn', '[AiTaskManager] Failed to look for a run log', error)
    }
  }

  private throwIfDisposed(): void {
    if (this.disposed) throw new AiTaskManagerDisposedError()
  }

  private requireWorkspaceFiles(): Pick<
    WorkspaceFileService,
    'listDirectory' | 'readFile' | 'writeFile'
  > {
    const workspaceFiles = this.deps.workspaceFiles
    if (!workspaceFiles) throw new Error('Workspace files are not available')
    return workspaceFiles
  }

  /**
   * Companion to the per-await throwIfDisposed pattern for followUp's async
   * windows (pending persist, binary resolution): the composer enables as
   * soon as a run finishes, so its record can be RELEASED (tab ×,
   * stopped-run auto-close on 'persisted') while a follow-up is parked on an
   * await. Resuming on that stale InternalRun would set exited=false and
   * dispatch a child that exists only on the released record — stopRun would
   * no-op on the unknown id and dispose()'s sweep (runs.values()) would
   * never kill it (zombie). Identity is compared, not mere presence, so a
   * release-then-new-run sequence cannot slip through either.
   */
  private throwIfReleased(runId: string, internal: InternalRun): void {
    if (this.runs.get(runId) !== internal) throw new AiRunNotFoundError(runId)
  }

  private notifyChange(
    record: AiRunRecord,
    changeType: AiRunChangeType = 'update',
  ): void {
    this.recordInLedger(record)
    if (!this.disposed) {
      this.scheduleSessionStatePersist()
      this.syncShellForegroundTracking(record)
    }
    for (const listener of Array.from(this.listeners)) {
      try {
        listener(record, changeType)
      } catch (error) {
        this.deps.log?.('warn', '[AiTaskManager] onChange listener failed', error)
      }
    }
  }

  /** Every change of a run's status passes here. A plain terminal and a chat of no task are no runs of a task. */
  private recordInLedger(record: AiRunRecord, lost = false): void {
    if (!this.ledger || record.host === 'shell' || record.taskPath === '') return
    this.ledger.observe(ledgerStateOf(record, this.runs.get(record.id)?.chat), lost)
  }

  /**
   * Restore serializable run state. Broker-backed terminal sessions rebuild
   * their input/resize handle; every other formerly-active process is safely
   * normalized to interrupted.
   */
  private restoreSessionState(): void {
    const state = this.deps.sessionState
    let snapshots: AiRunSessionSnapshot[] = []
    let isPlaced = false
    try {
      snapshots = state?.load() ?? []
      this.takeLeftToBots(snapshots)
      const isMoved = this.finishRenames()
      isPlaced = this.placeCopies(snapshots) || isMoved
      this.moveSentCopies()
      this.restoreClosedPlaces(snapshots)
    } catch (error) {
      this.deps.log?.('warn', '[AiTaskManager] Failed to restore run state', error)
    }
    // Before the loop below says that what was cut off was interrupted, now.
    this.ledger?.begin(snapshots.map(({ record }) => ledgerStateOf(record)))
    if (snapshots.length === 0) {
      if (isPlaced) this.persistSessionStateNow()
      return
    }

    let normalizedActiveState = isPlaced
    for (const snapshot of snapshots) {
      const record: AiRunRecord = {
        ...snapshot.record,
        events: snapshot.record.events.map(event => {
          if (event.kind !== 'user-text') {
            return { ...event }
          }
          const restored = { kind: 'user-text' as const, text: event.text, request: event.request }
          const receipt = (event as LocalUser).receipt
          if (receipt && snapshot.receiptOwner) {
            this.proofs.set(restored, receipt)
          }
          return restored
        }),
      }
      // Of a Bot it stays as it was left: `takeWordsBefore` reads it there.
      const pictured = this.botOf(record) ? [] : record.waiting?.filter(r => r.hasImage) ?? []
      if (pictured.length) {
        record.undelivered = joinDrafts([record.undelivered, ...pictured.map(({ text, notes = [] }) => ({ text, attachments: notes, hadImages: true }))])
        record.events.push(...pictured.flatMap(({ shown, text }) => (shown ? [] : [{ kind: 'user-text' as const, text }])))
        record.waiting = record.waiting?.filter(r => !pictured.includes(r))
      }
      const wasActive = wasActiveBeforeRestore(record.status)
      const dispatcher = this.deps.terminal?.dispatcher
      // Runs are chats now: an agent's terminal an earlier release left has no screen to show it.
      const hasScreen = this.deps.chat === undefined || record.host === 'shell'
      const canAttachLiveTerminal =
        hasScreen &&
        wasActive &&
        record.mode === 'terminal' &&
        typeof record.terminalSessionId === 'string' &&
        record.terminalSessionId.length > 0 &&
        dispatcher?.isPersistent === true &&
        typeof dispatcher.attach === 'function'
      if (wasActive && !canAttachLiveTerminal) {
        record.status = 'interrupted'
        record.endedAt = Date.now()
        record.exitCode = null
        record.errorMessage = INTERRUPTED_RUN_ERROR_MESSAGE
        normalizedActiveState = true
      }
      if (!hasScreen && wasActive && record.mode === 'terminal') this.endLeftTerminal(record.terminalSessionId)
      // Only a session that is still running has something running in it.
      if (!canAttachLiveTerminal) clearShellTerminalName(record, this.shellTitles)
      // Never trust a stale pid. Persistent attach reports the broker-owned
      // process identity again through onAttached.
      record.pid = undefined
      // Never trust a persisted filesystem path. The authenticated broker
      // returns the path it captured at the original spawn.
      record.transcriptPath = undefined
      if (!canAttachLiveTerminal) {
        record.terminalSessionId = undefined
      }
      // The store shortened the events; counting starts anew with what is left.
      record.omittedEventCount = undefined
      const unlogged =
        record.mode === 'headless' ? this.restoreTurns(record, snapshot.unloggedEvents) : []
      const replay = snapshot.terminalReplay ?? ''
      const internal: InternalRun = {
        record,
        handle: null,
        terminalHandle: null,
        exited: !canAttachLiveTerminal,
        terminalData:
          record.mode === 'terminal'
            ? {
                // A live broker replays its authoritative buffer on attach;
                // seeding the local snapshot too would render every line
                // twice. Keep the snapshot only as the missing-broker
                // fallback used by markTerminalUnavailable.
                chunks:
                  !canAttachLiveTerminal && replay.length > 0 ? [replay] : [],
                totalLength: !canAttachLiveTerminal ? replay.length : 0,
              }
            : null,
        terminalListeners: new Set(),
        cwd: record.cwd,
        extraArgs: [...snapshot.extraArgs],
        unlogged: bufferOf(unlogged),
        mayHaveUnknownNote: unlogged.length > 0,
        persistQueue: Promise.resolve(),
        consumedTranscriptPaths: new Set(),
        // Final records restored into a new manager have no in-flight
        // renderer-local persist chain. Live records remain unpersisted until
        // their eventual exit in this manager lifetime.
        exitPersisted: !ACTIVE_STATUSES.has(record.status),
      }
      // Its CLI may end, or have ended, while it reattaches: the replay or the
      // file says so. A run that cannot be reattached ended unseen; its file goes.
      if (record.endsWithProcess && record[CLI_ENDED_AT] === undefined) {
        const files = this.deps.terminal?.cliExitFile
        if (canAttachLiveTerminal) internal.cliExitFile = files?.path(record.id)
        else void files?.remove(files.path(record.id))
      }
      this.runs.set(record.id, internal)
      if (record.mode === 'chat' && !this.botOf(record) && isHalfWritten(this.deps.app as App, record.id)) this.knownByWords.add(record)
      this.runSequence += 1
      if (snapshot.receiptOwner) this.owners.set(internal, snapshot.receiptOwner)
      if (record.mode === 'chat' && record.status === 'interrupted' && record.sessionId) {
        const thread = this.deps.chatThreads?.find(record.host, record.sessionId)
        if (thread?.id === record.id && snapshots.filter(s => s.record.id === record.id).length === 1) {
          this.rememberRecoveryFolder(thread, record)
        }
      }
      if (record.mode === 'chat' && wasActive && record.taskPath !== '') this.logCutOffChat(internal)
      if (canAttachLiveTerminal) {
        // Until the broker confirms the reattach, anything wrong is about a
        // run restored at startup: show it on the run, but pop no Notice for
        // something the user did not just do.
        let reattached = false
        this.recordInLedger(record)
        try {
          const terminalHandle = dispatcher.attach!(
            record.terminalSessionId ?? '',
            {
              onData: (chunk, modes) => this.handleTerminalData(internal, chunk, modes),
              onExit: (outcome) => this.handleExit(internal, outcome),
              onAttached: (pid, transcriptPath) => {
                reattached = true
                this.handleTerminalAttached(internal, pid, transcriptPath)
              },
              onUnavailable: (transcriptPath) =>
                this.markTerminalUnavailable(
                  internal,
                  replay,
                  transcriptPath,
                  { quiet: !reattached },
                ),
              onConnectionLost: () =>
                this.setTerminalNotice(
                  internal,
                  terminalConnectionLostNotice(!reattached),
                ),
              onInputDropped: () =>
                this.setTerminalNotice(internal, terminalInputDroppedNotice()),
            },
          )
          if (!internal.exited) {
            internal.handle = this.bindTerminal(internal, terminalHandle, dispatcher)
            // Renderer teardown may disconnect before the broker receives
            // the final resize that undoes a temporary Codex redraw size.
            if (record.host === 'codex' && record.cols && record.rows) {
              terminalHandle.resize?.(record.cols, record.rows)
            }
          }
        } catch (error) {
          this.deps.log?.(
            'warn',
            '[AiTaskManager] Failed to attach restored terminal',
            error,
          )
          this.markTerminalUnavailable(internal, replay, undefined, { quiet: true })
          normalizedActiveState = true
        }
      }
    }
    this.botsKnown()
    // A run kept only for the terminals beside it goes when none came back.
    for (const [runId, internal] of this.runs) {
      if (internal.record.viewClosed && !this.hasChildRuns(runId)) {
        this.runs.delete(runId)
        normalizedActiveState = true
      }
    }
    // A terminal whose run did not come back with it (a stopped run is not
    // kept by a reload inside its persist window) owns itself, so the pane
    // shows it under a row of its own (LEV-385).
    for (const internal of this.runs.values()) {
      const parentRunId = internal.record.parentRunId
      if (parentRunId !== undefined && !this.runs.has(parentRunId)) {
        delete internal.record.parentRunId
        normalizedActiveState = true
      }
    }
    if (normalizedActiveState) this.persistSessionStateNow()
  }

  /** Ends this one only: a shutdown would take the plain terminals along, and refuse every later start. */
  private endLeftTerminal(sessionId: string | undefined): void {
    if (sessionId === undefined) return
    try {
      this.deps.terminal?.dispatcher.attach?.(sessionId, { onData: () => undefined, onExit: () => undefined }).stop()
    } catch (error) {
      this.deps.log?.('warn', '[AiTaskManager] Failed to end a terminal of an earlier release', error)
    }
  }

  /** The log of a chat that Obsidian closed on, which had no time to write it. */
  private logCutOffChat(internal: InternalRun): void {
    internal.unlogged = bufferOf(internal.record.events)
    const { id } = internal.record
    this.ledger?.savesLogOf(id)
    // A window that went away right after writing it had no time to save that it had.
    internal.mayHaveUnknownNote = true
    const write = (): void => {
      if (this.disposed) this.ledger?.logged(id, false)
      else internal.persistQueue = internal.persistQueue.then(async () => {
        const { unlogged } = internal
        await this.adoptUnknownNote(internal)
        if (internal.unlogged === unlogged) await this.persistTurnLog(internal)
        else this.ledger?.logged(id, true)
      })
    }
    if (this.deps.whenVaultReady) this.deps.whenVaultReady(write)
    else write()
  }

  /**
   * Give a restored conversation its turns, also one an earlier release saved,
   * and return its events that no log note has.
   */
  private restoreTurns(record: AiRunRecord, unloggedCount: number | undefined): AiStreamEvent[] {
    if (!record.turns) record.events = eventsOfEarlierRelease(record)
    const unlogged =
      unloggedCount === undefined
        ? unloggedEventsOfEarlierRelease(record)
        : record.events.slice(Math.max(0, record.events.length - unloggedCount))
    record.turns ??= firstTurn(record)
    if (record.logNotePath !== undefined) {
      record.turns.lastNote ??= { path: record.logNotePath, runId: record.id }
      record.logNotePath = undefined
    }
    return unlogged
  }

  /**
   * Convert a terminal run to interrupted once its broker session is
   * unreachable: a restored snapshot whose attach failed (fallbackReplay
   * carries the persisted replay), or a LIVE run whose broker connection was
   * given up (fallbackReplay omitted — the in-memory buffer already holds
   * the last output). Without this, a live run would stay 'running' forever
   * against a dead pipe.
   */
  private markTerminalUnavailable(
    internal: InternalRun,
    fallbackReplay?: string,
    trustedTranscriptPath?: string,
    notice: { quiet?: boolean } = {},
  ): void {
    if (this.disposed) {
      // A late broker callback belongs to an old manager lifetime. Never let
      // it rewrite the authoritative pre-stop snapshot (or a newly adopted
      // manager's shared localStorage). A broker-confirmed temp path is still
      // safe to consume best-effort so abnormal termination leaves no file.
      if (
        typeof trustedTranscriptPath === 'string' &&
        trustedTranscriptPath.length > 0 &&
        trustedTranscriptPath.length <= 8 * 1024 &&
        this.deps.terminal
      ) {
        if (this.claimTranscriptPath(internal, trustedTranscriptPath)) {
          void this.deps.terminal
            .readAndDeleteFile(trustedTranscriptPath)
            .catch(() => undefined)
        }
      }
      return
    }
    if (
      internal.exited ||
      this.runs.get(internal.record.id) !== internal
    ) {
      return
    }
    internal.exited = true
    internal.handle = null
    internal.redraw?.finish()
    internal.terminalHandle = null
    if (
      fallbackReplay !== undefined &&
      (internal.terminalData?.totalLength ?? 0) === 0
    ) {
      internal.terminalData = {
        chunks: fallbackReplay.length > 0 ? [fallbackReplay] : [],
        totalLength: fallbackReplay.length,
      }
    }
    if (internal.record.mode === 'terminal') {
      internal.record.terminalNotice = terminalInterruptedNotice(notice.quiet === true)
    }
    const record = internal.record
    if (
      typeof trustedTranscriptPath === 'string' &&
      trustedTranscriptPath.length > 0 &&
      trustedTranscriptPath.length <= 8 * 1024
    ) {
      record.transcriptPath = trustedTranscriptPath
    }
    record.status = 'interrupted'
    record.endedAt = Date.now()
    record.exitCode = null
    record.errorMessage = INTERRUPTED_RUN_ERROR_MESSAGE
    record.pid = undefined
    record.terminalSessionId = undefined
    // Keep a broker-confirmed transcript path until the exit-persist chain
    // consumes it. Restored snapshots never trust/preserve a localStorage
    // path, so an unavailable-before-attach run still has undefined here.
    this.recordInLedger(record, notice.quiet)
    this.notifyChange(record)
    this.persistSessionStateNow()
    this.queueExitPersist(internal)
  }

  private createSessionSnapshots(): AiRunSessionSnapshot[] {
    const snapshots: AiRunSessionSnapshot[] = []
    if (this.deps.sessionState) this.deps.sessionState.copies = [...this.unplaced, ...[...new Set([...this.runs.values(), ...this.stopped])].flatMap(run => this.drawCopy(run))]
    for (const internal of this.runs.values()) {
      // Stopped records auto-close once their log persist finishes and should
      // not reappear if the app reloads inside that short window. One kept
      // for the terminals opened beside it stays their row after a reload.
      if (internal.record.status === 'stopped' && !internal.record.viewClosed) {
        continue
      }
      const preserveLiveTerminalAttachment =
        ACTIVE_STATUSES.has(internal.record.status) &&
        internal.record.mode === 'terminal' &&
        this.deps.terminal?.dispatcher.isPersistent === true &&
        typeof internal.record.terminalSessionId === 'string'
      const record: AiRunRecord = {
        ...internal.record,
        waiting: this.waitingOf(internal),
        events: internal.record.mode !== 'chat' ? internal.record.events.map((event) => ({ ...event }))
          : messagesOf(internal.record.events).flatMap((list) => {
            const [first] = list
            const receipt = this.proofs.get(first)
            // The copy of a closed chat has what its AI may not have.
            if (first?.kind === 'user-text' && !receipt && this.closedRuns.has(internal.record.id)) return list.filter(({ kind }) => kind === 'init')
            return list.map((event): AiStreamEvent => (event === first && event.kind === 'user-text' ? { ...event, receipt } as LocalUser : { ...event }))
          }),
        // Temp paths are never trusted after crossing localStorage.
        transcriptPath: undefined,
        terminalSessionId: preserveLiveTerminalAttachment
          ? internal.record.terminalSessionId
          : undefined,
        pid: undefined,
      }
      if (record.origin?.role === 'coordinator') {
        if (internal.chat?.isBlank) record.sessionId = undefined
        record.events = record.events.filter(event => event.kind !== 'init' || event.sessionId === record.sessionId)
        const partial = internal.chat?.['replyText']
        if (partial) record.events.push({ kind: 'assistant-text', text: partial })
      }
      // A run kept only as a row shows no screen again.
      const terminalReplay = internal.record.viewClosed
        ? undefined
        : internal.terminalData?.chunks.join('')
      snapshots.push({
        record,
        receiptOwner: this.owners.get(internal),
        ...(terminalReplay ? { terminalReplay } : {}),
        extraArgs: [...internal.extraArgs],
        ...(record.mode === 'headless'
          ? { unloggedEvents: countUnloggedEvents(internal) }
          : {}),
      })
    }
    if (this.deps.sessionState && this.leftWithRuns.length) this.keepLeftWithRuns(snapshots, this.deps.sessionState)
    return snapshots
  }

  private scheduleSessionStatePersist(delayMs?: number): void {
    // dispose() writes the authoritative final state via saveNow; residual
    // PTY output flushed during teardown must not re-arm a delayed save
    // that would overwrite it with post-kill statuses.
    if (this.disposed) return
    try {
      this.deps.sessionState?.scheduleSave(
        () => this.createSessionSnapshots(),
        delayMs,
      )
    } catch (error) {
      this.deps.log?.('warn', '[AiTaskManager] Failed to schedule run state save', error)
    }
  }

  private persistSessionStateNow(): boolean {
    try {
      const snapshots = this.createSessionSnapshots()
      const over = this.withoutOver(snapshots)
      if (this.deps.sessionState?.saveNow(snapshots) === false) return false
      const words = botWords(this.deps.app as App)
      for (const { id } of over) words.finish(id)
      if (words.all().some(({ from, state }) => from && state.kind !== 'done')) {
        const before = readBotWordsBefore(this.deps.app as App, [])
        if (before) words.letGoOfPlaces(before.has)
      }
      return true
    } catch (error) {
      this.deps.log?.('warn', '[AiTaskManager] Failed to save run state', error)
      return false
    }
  }

  /** Waits for the Windows ConPTY probe before resolveRunMode; headless skips it. */
  private async ensureTerminalSupportSettled(requested?: AiRunMode): Promise<void> {
    const mode = requested ?? this.deps.getRunMode?.() ?? 'headless'
    const terminal = this.deps.terminal
    if (mode !== 'terminal' || !terminal?.ensureSupported) return
    try {
      await terminal.ensureSupported()
    } catch (error) {
      this.deps.log?.('warn', '[AiTaskManager] Terminal capability check failed', error)
    }
  }

  /**
   * Effective run mode: an explicit request wins over the settings accessor;
   * terminal degrades to the conversation/headless pipeline when the
   * capability is missing or unproven (Windows without a working ConPTY).
   */
  private resolveRunMode(requested?: AiRunMode): AiRunMode {
    if (requested === 'chat' && this.deps.chat) return 'chat'
    const mode = (requested === 'chat' ? undefined : requested) ?? this.deps.getRunMode?.() ?? 'headless'
    if (mode === 'chat' && this.deps.chat) return 'chat'
    if (mode !== 'terminal') return 'headless'
    if (!this.deps.terminal || !this.deps.terminal.isSupported()) return 'headless'
    return 'terminal'
  }

  /**
   * Every start path, a dialog or not, ends here: a folder this device has
   * not approved never spawns, even if the note changed after the caller
   * asked (LEV-390).
   */
  private assertWorkingFolderAllowed(prepared: PreparedAiRun): void {
    if (this.deps.isWorkingFolderAllowed === undefined || prepared.session) return
    const run: RunFolder = {
      cwd: prepared.cwd,
      cwdIsVault: prepared.cwdIsVault === true,
      trust: prepared.trustFolder === true,
    }
    if (this.deps.isWorkingFolderAllowed(run)) return
    throw new AiWorkingFolderNotAllowedError(prepared, prepared.cwd ?? '', run.trust)
  }

  private resolveCwd(configCwd: string | undefined): string | undefined {
    return resolveTaskFolder(configCwd, this.getVaultBasePath())
  }

  /** Duck-typed FileSystemAdapter.getBasePath (desktop only) */
  private getVaultBasePath(): string | undefined {
    const adapter = this.deps.app.vault.adapter as
      | { getBasePath?: () => unknown }
      | undefined
    if (adapter && typeof adapter.getBasePath === 'function') {
      const basePath = adapter.getBasePath()
      if (typeof basePath === 'string' && basePath.length > 0) return basePath
    }
    return undefined
  }
}
