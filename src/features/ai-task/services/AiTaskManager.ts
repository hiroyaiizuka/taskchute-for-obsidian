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

import { advanceCodexModes, codexReplayPrefix, requestCodexRedraw } from './CodexTerminalReplay'
import { TFile, type EventRef, type Vault } from 'obsidian'
import { stableTimeoutSource } from '@/utils/stableTimer'
import { joinVaultPath } from '@/utils/vaultPath'
import type {
  AiResultEvent,
  AiRunMode,
  AiRunRecord,
  AiStreamEvent,
  AiTaskHost,
  AiTurnCliReport,
} from '../types'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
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
  unloggedEventsOfEarlierRelease,
} from './aiRunTurns'
import type { AcpSetupItem } from '../acp/acpSetup'
import { getAcpAgent } from '../acp/acpAgents'
import { AiAskError, answerOf, type AiAskOptions } from '../chat/askOnce'
import { runHandle, type ChatConversation, type ChatConversationDeps } from '../chat/ChatConversation'
import { PastChats, type PastRecord, type PastSession } from '../chat/PastChats'
import { moveOrigin, type ChatOrigin, type ChatThread, type PassedNote, type ChatThreadStore } from '../chat/ChatThreadStore'
import type { ChatRecorder } from '../chat/chatRecorder'
import { chatName } from '../chat/chatName'
import { allowsEverything, chatLaunchSettings } from '../chat/chatLaunchSettings'
import type { FollowUpLogInfo } from './AiTaskLogWriter'
import { readAiTaskConfig } from './AiTaskFrontmatterReader'
import { getAiAgent } from '../agents'
import type { AgentSessionHistory } from '../sessions/AgentSessionHistory'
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
  type AiRunSessionStateStore,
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
    metadataCache: {
      getFileCache(file: TFile): AiTaskFileCacheLike | null | undefined
    }
  }
  /** See isOwnedByTaskNote. Without it a renamed note no longer reaches its AI. */
  isOwnedByTaskNote?(owner: TaskRunOwner, taskPath: string): boolean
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
  >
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
    getBotInstructions?(room: string): Promise<string | undefined>
  }
  /** What the chats of this device were started from. */
  chatThreads?: ChatThreadStore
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

/** What a conversation is made from; the rest of its deps are the same for all. */
export type ChatConversationOptions = Pick<
  ChatConversationDeps,
  'host' | 'cwd' | 'env' | 'settings' | 'allowsEverything' | 'isReplyOnly' | 'isOnce' | 'instructions' | 'sessionId' | 'shown' | 'recheckShown' | 'onEvent'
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
const pickedLaunches = new WeakMap<PreparedAiRun, { check: () => void; resumeArgs: string[] }>()

interface InitialPick {
  check: () => void
  extraArgs: string[]
}

export type AiPreparedRunStartOptions = Omit<
  AiRunStartOptions,
  'mode' | 'allowSkipPermissions'
>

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
  cols?: number
  rows?: number
}

export interface AiShellSessionOptions {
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
  /** One-shot reverse timer reconciliation for a restored active task run. */
  needsTaskStateReconciliation: boolean
  /** In-memory claim; the durable marker remains until completion succeeds. */
  taskStateReconciliationClaimed: boolean
  /**
   * Shared reconciliation result scoped to the exact restored timer
   * generation. A settled operation remains observable by late-mounted
   * leaves, but must never be applied to a later timer of the same task.
   */
  taskStateReconciliationOperation: {
    generation: {
      instanceId?: string
      timerStartedAt?: number
    }
    pending: boolean
    promise: Promise<void>
  } | null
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
    needsTaskStateReconciliation: false,
    taskStateReconciliationClaimed: false,
    taskStateReconciliationOperation: null,
  }
}

/**
 * Whether a run cut off now leaves a TaskChute timer of its own to settle. A
 * session whose CLI ended has none: its task ended then (LEV-607).
 */
function leavesTaskTimer(record: AiRunRecord): boolean {
  return record.taskPath !== '' && record.host !== 'shell' && record[CLI_ENDED_AT] === undefined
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
  /** Cross-view lock for orphaned TaskChute timer repair. */
  private readonly orphanedTaskStateReconciliationClaims = new Set<string>()
  /** Prevent a fresh process start from racing an orphan repair write. */
  private readonly orphanedTaskPathReconciliationClaims = new Map<string, Set<string>>()
  /** Prevent a fresh process start while an interrupted timer is repaired. */
  private readonly interruptedTaskPathReconciliationClaims = new Set<string>()
  /**
   * One orphan repair per task path, shared by every mounted TaskChute view.
   * A successful entry is retained for the same timer identity so a late
   * participant can observe completion and clear its own TaskInstance.
   */
  private readonly orphanedTaskStateReconciliations = new Map<
    string,
    {
      ownerKey: string
      pending: boolean
      promise: Promise<void>
    }
  >()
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
  private readonly pastChats = new PastChats(() => this.deps.sessionHistory)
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
   * An AI starting or at work goes with its note, or the note's folder. A run
   * that has ended keeps the name it ran under, and a follow-up of it takes the
   * new one. A view hears of the same rename, and looks for the AI of a timer
   * only after every listener has run.
   */
  private followRename(from: string, to: string): void {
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
    for (const internal of this.runs.values()) {
      const { record } = internal
      if (record.origin) moveOrigin(record.origin, from, to)
      const path = moved(internal.movedTo ?? record.taskPath)
      if (!ACTIVE_STATUSES.has(record.status)) internal.movedTo = path
      else if (path !== record.taskPath) {
        record.taskPath = path
        this.persistSessionStateNow()
      }
    }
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
   * caller mutates TaskChute timer state. This method has no process or vault
   * write side effects.
   */
  async prepareRun(
    file: TFile,
    options?: Pick<AiRunStartOptions, 'mode' | 'allowSkipPermissions'>,
  ): Promise<PreparedAiRun> {
    this.throwIfDisposed()
    this.assertCanStart({ taskPath: file.path, taskId: this.readTaskId(file) })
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
    pickedLaunches.set(prepared, { check, resumeArgs })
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
    pickedLaunches.set(prepared, { check, resumeArgs: [...getAiAgent(choice.host).execModes[DEFAULT_AI_EXEC_MODE]] })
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
  ): void {
    const { taskPath } = owner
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
      (this.orphanedTaskPathReconciliationClaims.get(taskPath)?.size ?? 0) > 0 ||
      this.interruptedTaskPathReconciliationClaims.has(taskPath) ||
      this.getActiveRunForTask(taskPath)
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

    return Object.freeze({
      // The note may be renamed before the run starts.
      get taskPath() { return file.path },
      taskId: extractTaskIdFromFrontmatter(cache?.frontmatter),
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
      needsTaskStateReconciliation: false,
      taskStateReconciliationClaimed: false,
      taskStateReconciliationOperation: null,
    }
    this.runs.set(record.id, internal)
    this.persistSessionStateNow()
    this.notifyChange(record)

    try {
      if (mode === 'chat') {
        this.startChat(internal, {
          host,
          args: extraArgs,
          prompt,
          sessionId: prepared.resumeSessionId,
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
    options: { host: AiTaskHost; args: readonly string[]; prompt: string; sessionId?: string; withInstructions?: boolean },
  ): void {
    const { chat } = this.deps
    if (!chat) throw new Error('Chats are not available')
    const { host, args, prompt, sessionId, withInstructions } = options
    const conversation: ChatConversation = chat.createConversation({
      host,
      cwd: internal.cwd ?? this.getVaultBasePath() ?? '',
      // A chat of no task has no run to report back for.
      env: internal.record.taskPath === '' ? {} : buildAiRunEnv(internal.record),
      settings: sessionId === undefined ? chatLaunchSettings(host, args) : undefined,
      allowsEverything: allowsEverything(host, args),
      instructions: withInstructions
        ? async () => {
            const text = await this.readInstructions(internal.record)
            this.deps.chatThreads?.passed(host, conversation.sessionId, internal.record.origin?.passed)
            return text
          }
        : undefined,
      sessionId,
      ...(sessionId === undefined ? {} : this.takeViewed(host, sessionId)),
      onEvent: (event) => this.handleEvent(internal, event),
    })
    if (sessionId !== undefined) internal.record.sessionId = sessionId
    internal.chat = conversation
    internal.handle = runHandle(conversation, (outcome) => this.handleExit(internal, outcome))
    // Whoever lists the runs hears when one starts or stops waiting for the user.
    let shown = ''
    const recorder = this.deps.recordChat?.(conversation, () => this.deps.chatThreads?.find(host, conversation.sessionId))
    conversation.onChange(() => {
      const now = `${conversation.phase.kind} ${conversation.needsUser} ${conversation.sessionId ?? ''}`
      this.keepThread(internal.record, conversation, sessionId === undefined)
      recorder?.look()
      if (now === shown || conversation.phase.kind === 'ended') return
      shown = now
      this.notifyChange(internal.record)
    })
    conversation.start(prompt.trim().length > 0 ? { text: prompt, attachments: [] } : undefined)
  }

  /** What a chat hands over of its project now; its origin says from which notes. */
  async readInstructions({ origin }: AiRunRecord): Promise<string | undefined> {
    if (origin?.bot !== undefined) return this.deps.chatOriginProvider?.getBotInstructions?.(origin.bot)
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
  private keepThread(record: AiRunRecord, conversation: ChatConversation, isNew: boolean): void {
    const { chatThreads } = this.deps
    const { host, sessionId, items } = conversation
    if (!chatThreads || sessionId === undefined || chatThreads.find(host, sessionId)) return
    if (!items.some(({ kind }) => kind === 'user')) return
    chatThreads.keep({
      ...record.origin,
      id: record.id,
      host,
      sessionId,
      name: chatName(record.taskName, items),
      ...(isNew ? { startedAt: record.startedAt, learned: 0 } : {}),
    })
  }

  getChatThreads(): ChatThreadStore | undefined {
    return this.deps.chatThreads
  }

  /** The run that goes on with a chat now, by the chat's id. */
  liveRunOf(threadId: string): AiRunRecord | undefined {
    for (const { record, chat, exited } of this.runs.values()) {
      if (!exited && chat && this.deps.chatThreads?.find(chat.host, chat.sessionId)?.id === threadId) return record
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

  /** The conversation of a chat run; undefined for one an earlier release ran. */
  getConversation(runId: string): ChatConversation | undefined {
    const internal = this.runs.get(runId)
    if (!internal || internal.record.mode !== 'chat') return undefined
    if (!internal.chat && this.deps.chat && internal.record.host !== 'shell') {
      // Restored after Obsidian closed: only what was kept of it.
      internal.chat = this.deps.chat.createConversation({
        host: internal.record.host,
        cwd: internal.cwd ?? '',
        sessionId: internal.record.sessionId,
      })
      internal.chat.showEvents(internal.record.events, internal.record.undelivered)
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
    this.viewed = chat.createConversation({ ...options, ...before })
    this.pastChats.open(this.viewed, found)
    return this.viewed
  }

  /** What viewConversation can show without starting the agent. */
  readPastChat(session: PastSession): Promise<PastRecord | null> {
    return this.pastChats.read(session)
  }

  closeViewedConversation(): void {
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
      needsTaskStateReconciliation: false,
      taskStateReconciliationClaimed: false,
      taskStateReconciliationOperation: null,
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

  /** A conversation tied to no task: no log note, no timer. */
  private launchChatSession(
    options: { host: AiTaskHost; cwd: string; name: string },
    { origin, ...chat }: { args: readonly string[]; prompt: string; sessionId?: string; withInstructions?: boolean; origin?: ChatOrigin },
  ): AiRunRecord {
    const record: AiRunRecord = {
      id: this.createRunId(),
      taskPath: '',
      ...(origin ? { origin } : {}),
      taskName: options.name,
      cwd: options.cwd,
      host: options.host,
      status: 'starting',
      mode: 'chat',
      startedAt: Date.now(),
      events: [],
    }
    const internal = finishedRun(record, chat.args)
    internal.exited = false
    internal.exitPersisted = false
    this.runs.set(record.id, internal)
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
      needsTaskStateReconciliation: false,
      taskStateReconciliationClaimed: false,
      taskStateReconciliationOperation: null,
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

  /**
   * Claim the one-time TaskChute timer reconciliation for a run that was live
   * before this manager instance restored it as interrupted. Multiple mounted
   * views cannot race the same running -> done transition.
   */
  claimInterruptedTaskStateReconciliation(runId: string): boolean {
    const internal = this.runs.get(runId)
    if (
      !internal ||
      !internal.needsTaskStateReconciliation ||
      internal.taskStateReconciliationClaimed ||
      internal.record.status !== 'interrupted' ||
      internal.record.host === 'shell'
    ) {
      return false
    }
    internal.taskStateReconciliationClaimed = true
    return true
  }

  /** Clear the durable marker only after TaskChute's running state settled. */
  completeInterruptedTaskStateReconciliation(runId: string): void {
    const internal = this.runs.get(runId)
    if (!internal || !internal.needsTaskStateReconciliation) return
    internal.needsTaskStateReconciliation = false
    internal.taskStateReconciliationClaimed = false
    if (!this.disposed) this.persistSessionStateNow()
  }

  /** Allow a failed reconciliation attempt to retry without losing history. */
  retryInterruptedTaskStateReconciliation(runId: string): void {
    const internal = this.runs.get(runId)
    if (!internal || !internal.needsTaskStateReconciliation) return
    internal.taskStateReconciliationClaimed = false
  }

  /**
   * Run the durable interrupted-timer repair once and expose that same
   * promise to every mounted view. Callers must still re-read and clear their
   * own TaskInstance objects after this resolves: those objects are not
   * shared between leaves.
   *
   * Returns false when the run has no reconciliation marker. A failed repair
   * rejects for every waiter and re-arms the marker for a later reload.
   */
  async coordinateInterruptedTaskStateReconciliation(
    runId: string,
    generation: { instanceId?: string; timerStartedAt?: number },
    repair: () => Promise<void>,
  ): Promise<boolean> {
    const internal = this.runs.get(runId)
    if (
      !internal ||
      internal.record.status !== 'interrupted' ||
      internal.record.host === 'shell'
    ) {
      return false
    }
    const existing = internal.taskStateReconciliationOperation
    if (existing) {
      if (
        existing.generation.instanceId !== generation.instanceId ||
        existing.generation.timerStartedAt !== generation.timerStartedAt
      ) {
        return false
      }
      await existing.promise
      return true
    }
    if (!internal.needsTaskStateReconciliation) return false
    const restoredCutoff = internal.record.endedAt
    if (
      generation.timerStartedAt === undefined
        ? (
            internal.record.instanceId === undefined ||
            generation.instanceId !== internal.record.instanceId
          )
        : (
            restoredCutoff !== undefined &&
            generation.timerStartedAt > restoredCutoff
          )
    ) {
      return false
    }

    internal.taskStateReconciliationClaimed = true
    const { taskPath } = internal.record
    if (taskPath.length > 0) this.interruptedTaskPathReconciliationClaims.add(taskPath)
    const operation = {
      generation: { ...generation },
      pending: true,
      promise: Promise.resolve(),
    }
    const reconciliation = Promise.resolve()
      .then(repair)
      .then(() => {
        this.completeInterruptedTaskStateReconciliation(runId)
        operation.pending = false
        this.interruptedTaskPathReconciliationClaims.delete(taskPath)
      })
      .catch((error: unknown) => {
        this.interruptedTaskPathReconciliationClaims.delete(taskPath)
        if (internal.taskStateReconciliationOperation === operation) {
          internal.taskStateReconciliationOperation = null
        }
        this.retryInterruptedTaskStateReconciliation(runId)
        throw error
      })
    operation.promise = reconciliation
    internal.taskStateReconciliationOperation = operation
    await reconciliation
    return true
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

  /**
   * Whether a TaskChute running timer still has a corresponding AI lifecycle.
   *
   * This is intentionally broader than getActiveRunForTask(): while a start
   * is awaiting note/binary I/O there is no run record yet, and a restored
   * interrupted run remains responsible for resetting its timer until the
   * durable reconciliation marker is cleared.  TaskChuteView uses this as a
   * crash-recovery guard so a missing/corrupt workspace snapshot cannot leave
   * an AI task timer running forever.
   */
  hasTaskRunLifecycle(
    taskPath: string,
    owner?: { instanceId?: string; timerStartedAt?: number; taskId?: string },
  ): boolean {
    if (
      this.pendingStarts.has(taskPath) ||
      this.preparedStartReservations.has(taskPath)
    ) {
      return true
    }
    const currentFile = this.deps.app.vault.getAbstractFileByPath?.(taskPath)
    const currentTaskId =
      currentFile instanceof TFile ? this.readTaskId(currentFile) : undefined
    for (const internal of this.runs.values()) {
      const record = internal.record
      if (record.host === 'shell') continue
      const samePath = record.taskPath === taskPath
      const sameTimer = !!owner?.instanceId && record.instanceId === owner.instanceId
      const renamedOwnedNote =
        !samePath &&
        owner?.taskId !== undefined &&
        record.taskId !== undefined &&
        owner.taskId === record.taskId &&
        (currentTaskId === undefined || currentTaskId === record.taskId) &&
        (
          internal.movedTo === taskPath ||
          this.deps.isOwnedByTaskNote?.(record, taskPath) === true
        )
      // Renamed outside Obsidian, the note leaves its old path without a word.
      const isNote =
        samePath ||
        renamedOwnedNote ||
        (sameTimer && this.deps.app.vault.getAbstractFileByPath?.(record.taskPath) === null)
      if (isNote && holdsTask(record)) return true
      if (samePath && record.status === 'interrupted' && internal.needsTaskStateReconciliation) {
        return true
      }
      // A run may finish before its TaskChute timer is stopped. Its completed
      // record is still valid ownership evidence for the timer that started it
      // (`sameTimer`), and for any sibling/cross-day timer of the same task
      // note that started while that run was in flight (`startedAt <= timerStartedAt <= endedAt`).
      // An older run of the same task must not mask a newly orphaned start
      // (`timerStartedAt > endedAt`), nor a timer that predates the run without
      // owning it. Under another path it is the note renamed since, unless the
      // AI was cut off. A session's run is done with its task once its CLI
      // ended, though its shell goes on, and closing that shell later ends
      // nothing more (LEV-607).
      const cliEndedAt = record[CLI_ENDED_AT]
      const endedAt = cliEndedAt ?? record.endedAt
      const finished = cliEndedAt === undefined
        ? record.status === 'succeeded' || record.status === 'failed'
        : record.status !== 'interrupted'
      if (
        owner?.timerStartedAt !== undefined &&
        endedAt !== undefined &&
        endedAt >= owner.timerStartedAt
      ) {
        if (sameTimer && record.status !== 'interrupted') {
          return true
        }
        if (
          !sameTimer &&
          finished &&
          owner.timerStartedAt >= record.startedAt &&
          this.isFinishedRunForSharedTimer(
            internal,
            taskPath,
            owner.taskId,
            currentTaskId,
          )
        ) {
          return true
        }
      }
    }
    return false
  }

  private isFinishedRunForSharedTimer(
    internal: InternalRun,
    taskPath: string,
    ownerTaskId: string | undefined,
    currentTaskId: string | undefined,
  ): boolean {
    const { record } = internal
    if (record.taskPath === taskPath) {
      // If the note moved away in this session, a replacement note at the old
      // path must not inherit the ended run.
      if (internal.movedTo !== undefined && internal.movedTo !== taskPath) {
        return false
      }
      if (
        record.taskId !== undefined &&
        ownerTaskId !== undefined &&
        record.taskId !== ownerTaskId
      ) {
        return false
      }
      if (
        record.taskId !== undefined &&
        currentTaskId !== undefined &&
        record.taskId !== currentTaskId
      ) {
        return false
      }
      if (
        ownerTaskId !== undefined &&
        currentTaskId !== undefined &&
        ownerTaskId !== currentTaskId
      ) {
        return false
      }
      return true
    }
    // Renamed after the AI ended: require matching taskId and unique ownership
    // (or in-session rename tracking) so another note cannot adopt this run.
    if (
      ownerTaskId === undefined ||
      record.taskId === undefined ||
      ownerTaskId !== record.taskId
    ) {
      return false
    }
    if (currentTaskId !== undefined && currentTaskId !== record.taskId) {
      return false
    }
    return (
      internal.movedTo === taskPath ||
      this.deps.isOwnedByTaskNote?.(record, taskPath) === true
    )
  }

  /**
   * Claim an orphan repair across every mounted TaskChute view. Each view has
   * its own TaskInstance objects, so a manager-owned lock prevents two leaves
   * from racing writes to the same running-task.json record.
   */
  claimOrphanedTaskStateReconciliation(
    taskPath: string,
    owner?: { instanceId?: string; timerStartedAt?: number; taskId?: string },
  ): boolean {
    if (this.hasTaskRunLifecycle(taskPath, owner)) return false
    const identity = owner?.instanceId
      ? `${taskPath}\u0000${owner.instanceId}`
      : taskPath
    const pathClaims = this.orphanedTaskPathReconciliationClaims.get(taskPath)
    if (
      this.orphanedTaskStateReconciliationClaims.has(identity) ||
      this.orphanedTaskStateReconciliationClaims.has(taskPath) ||
      (!owner?.instanceId && (pathClaims?.size ?? 0) > 0)
    ) {
      return false
    }
    this.orphanedTaskStateReconciliationClaims.add(identity)
    if (pathClaims) {
      pathClaims.add(identity)
    } else {
      this.orphanedTaskPathReconciliationClaims.set(taskPath, new Set([identity]))
    }
    return true
  }

  /** Release the cross-view orphan lock after success or a retryable failure. */
  releaseOrphanedTaskStateReconciliation(
    taskPath: string,
    instanceId?: string,
  ): void {
    const identity = instanceId ? `${taskPath}\u0000${instanceId}` : taskPath
    this.orphanedTaskStateReconciliationClaims.delete(identity)
    const pathClaims = this.orphanedTaskPathReconciliationClaims.get(taskPath)
    if (pathClaims) {
      pathClaims.delete(identity)
      if (pathClaims.size === 0) {
        this.orphanedTaskPathReconciliationClaims.delete(taskPath)
      }
    }
  }

  /**
   * Coordinate a missing-snapshot repair across mounted views. The durable
   * running-task record is deleted once; every caller awaits that deletion
   * and can then idle its independently restored TaskInstance objects.
   */
  async coordinateOrphanedTaskStateReconciliation(
    taskPath: string,
    owner: { instanceId?: string; timerStartedAt?: number; taskId?: string } | undefined,
    repair: () => Promise<void>,
  ): Promise<boolean> {
    const reconciliationKey = `${taskPath}\u0000${owner?.instanceId ?? ''}`
    const ownerKey = `${owner?.instanceId ?? ''}\u0000${owner?.timerStartedAt ?? ''}`
    const existing = this.orphanedTaskStateReconciliations.get(reconciliationKey)
    if (existing?.pending) {
      await existing.promise
      if (existing.ownerKey === ownerKey) return true
    }
    if (this.hasTaskRunLifecycle(taskPath, owner)) return false

    const settled = this.orphanedTaskStateReconciliations.get(reconciliationKey)
    if (settled && !settled.pending && settled.ownerKey === ownerKey) {
      await settled.promise
      return true
    }
    if (!this.claimOrphanedTaskStateReconciliation(taskPath, owner)) return false

    const operation = {
      ownerKey,
      pending: true,
      promise: Promise.resolve(),
    }
    const reconciliation = Promise.resolve()
      .then(repair)
      .then(() => {
        operation.pending = false
        this.releaseOrphanedTaskStateReconciliation(taskPath, owner?.instanceId)
      })
      .catch((error: unknown) => {
        this.releaseOrphanedTaskStateReconciliation(taskPath, owner?.instanceId)
        if (this.orphanedTaskStateReconciliations.get(reconciliationKey) === operation) {
          this.orphanedTaskStateReconciliations.delete(reconciliationKey)
        }
        throw error
      })
    operation.promise = reconciliation
    this.orphanedTaskStateReconciliations.set(reconciliationKey, operation)
    await reconciliation
    return true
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

  private leaveChats(): void {
    this.isLeaving = true
    this.closeViewedConversation()
    for (const { chat, record } of this.runs.values()) {
      chat?.end()
      if (chat) record.undelivered = chat.keepQueued()
    }
  }

  /** Stop every active run. Idempotent; see disposeAndWait for app quit. */
  dispose(): void {
    for (const conversation of [...this.asking]) conversation.end()
    if (this.disposed) return
    for (const { chat, record } of this.runs.values()) if (chat) record.undelivered = chat.keepQueued()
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
    if (this.disposed) return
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
    const entry = turnLogRecord(record, internal.unlogged.events)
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
    try {
      snapshots = state?.load() ?? []
    } catch (error) {
      this.deps.log?.('warn', '[AiTaskManager] Failed to restore run state', error)
    }
    // Before the loop below says that what was cut off was interrupted, now.
    this.ledger?.begin(snapshots.map(({ record }) => ledgerStateOf(record)))
    if (snapshots.length === 0) return

    let normalizedActiveState = false
    for (const snapshot of snapshots) {
      const record: AiRunRecord = {
        ...snapshot.record,
        events: snapshot.record.events.map((event) => ({ ...event })),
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
        needsTaskStateReconciliation:
          leavesTaskTimer(record) &&
          !canAttachLiveTerminal &&
          (wasActive || snapshot.needsTaskStateReconciliation === true),
        taskStateReconciliationClaimed: false,
        taskStateReconciliationOperation: null,
      }
      // Its CLI may end, or have ended, while it reattaches: the replay or the
      // file says so. A run that cannot be reattached ended unseen; its file goes.
      if (record.endsWithProcess && record[CLI_ENDED_AT] === undefined) {
        const files = this.deps.terminal?.cliExitFile
        if (canAttachLiveTerminal) internal.cliExitFile = files?.path(record.id)
        else void files?.remove(files.path(record.id))
      }
      this.runs.set(record.id, internal)
      this.runSequence += 1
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
    const write = (): void => {
      if (this.disposed) this.ledger?.logged(id, false)
      else internal.persistQueue = internal.persistQueue.then(() => this.persistTurnLog(internal))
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
    internal.needsTaskStateReconciliation = leavesTaskTimer(record)
    this.recordInLedger(record, notice.quiet)
    this.notifyChange(record)
    this.persistSessionStateNow()
    this.queueExitPersist(internal)
  }

  private createSessionSnapshots(): AiRunSessionSnapshot[] {
    const snapshots: AiRunSessionSnapshot[] = []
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
        events: internal.record.events.map((event) => ({ ...event })),
        // Temp paths are never trusted after crossing localStorage.
        transcriptPath: undefined,
        terminalSessionId: preserveLiveTerminalAttachment
          ? internal.record.terminalSessionId
          : undefined,
        pid: undefined,
      }
      // A run kept only as a row shows no screen again.
      const terminalReplay = internal.record.viewClosed
        ? undefined
        : internal.terminalData?.chunks.join('')
      snapshots.push({
        record,
        ...(terminalReplay ? { terminalReplay } : {}),
        extraArgs: [...internal.extraArgs],
        ...(record.mode === 'headless'
          ? { unloggedEvents: countUnloggedEvents(internal) }
          : {}),
        ...(internal.needsTaskStateReconciliation
          ? { needsTaskStateReconciliation: true }
          : {}),
      })
    }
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

  private persistSessionStateNow(): void {
    try {
      this.deps.sessionState?.saveNow(this.createSessionSnapshots())
    } catch (error) {
      this.deps.log?.('warn', '[AiTaskManager] Failed to save run state', error)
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
