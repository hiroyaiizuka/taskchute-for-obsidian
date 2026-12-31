/**
 * AI Task - shared domain types
 *
 * Pure type definitions for the AI Task feature (manual-run MVP).
 * No runtime dependencies; safe to import from tests and every layer.
 */

import type { ChatDraft } from './chat/ChatConversation'
import type { ChatAttachment } from './chat/ChatTranscript'
import type { ChatOrigin } from './chat/ChatThreadStore'

/**
 * The AI CLIs a task can run, in the order the UI lists them. Each has a
 * definition in `agents/`. These are the `ai_task_host` values in task notes.
 */
export const AI_TASK_HOSTS = ['claude', 'codex', 'cursor', 'antigravity'] as const

export type AiTaskHost = (typeof AI_TASK_HOSTS)[number]

/**
 * What a run record executes: one of the AI CLI hosts, or 'shell' for a
 * plain login-shell terminal session (U2 split panels). Shell sessions are
 * always terminal-mode, belong to NO task note (taskPath ''), and must never
 * be treated as task runs: no log note, no retention prune, no play/stop
 * coupling, no row chip.
 */
export type AiRunHost = AiTaskHost | 'shell'

/**
 * How a run's child process executes: 'chat' talks to the agent over ACP and
 * goes on until it is stopped. 'terminal' (an interactive PTY session) and
 * 'headless' (the stream-json pipeline) are what earlier releases ran.
 */
export type AiRunMode = 'chat' | 'terminal' | 'headless'

/**
 * Board view filter of the TaskChute task list: 'human' hides ai_task notes,
 * 'ai' shows only them, 'mixed' (default) shows everything. Render-only —
 * the underlying instance list, counts, and logs are never affected.
 */
export type AiTaskBoardView = 'human' | 'ai' | 'mixed'

/** Lifecycle status of a single AI run */
export type AiRunStatus =
  | 'starting'
  | 'running'
  | 'stopping'
  | 'interrupted'
  | 'succeeded'
  | 'failed'
  | 'stopped'

/** Emitted when the CLI reports its session bootstrap */
export interface AiInitEvent {
  kind: 'init'
  sessionId?: string
  model?: string
  /** Version of the CLI, where it says so; decides how its cost is read. */
  cliVersion?: string
}

/** Plain assistant text output */
export interface AiAssistantTextEvent {
  kind: 'assistant-text'
  text: string
}

/** The assistant invoked a tool */
export interface AiToolUseEvent {
  kind: 'tool-use'
  toolName: string
  input?: unknown
}

/** A tool finished and returned output */
export interface AiToolResultEvent {
  kind: 'tool-result'
  text?: string
  isError?: boolean
}

/** Terminal event of a run as reported by the CLI stream */
export interface AiResultEvent {
  kind: 'result'
  subtype?: string
  isError: boolean
  totalCostUsd?: number
  numTurns?: number
  text?: string
}

/** A follow-up prompt the user sent to a finished run via the composer */
export interface AiUserTextEvent {
  kind: 'user-text'
  text: string
  /** The task's own request, which the person did not write. */
  request?: boolean
}

/** A line written to the child process stderr */
export interface AiStderrEvent {
  kind: 'stderr'
  text: string
}

/** Unparseable or unknown stream line, preserved verbatim */
export interface AiRawEvent {
  kind: 'raw'
  text: string
}

/**
 * Synthetic marker inserted when either a single JSONL record or the run
 * manager's event buffer drops excess events.
 */
export interface AiElisionEvent {
  kind: 'elision'
  omittedCount: number
}

export type AiStreamEvent =
  | AiInitEvent
  | AiAssistantTextEvent
  | AiToolUseEvent
  | AiToolResultEvent
  | AiResultEvent
  | AiUserTextEvent
  | AiStderrEvent
  | AiRawEvent
  | AiElisionEvent

/** Normalized `ai_task_*` frontmatter configuration for a task note */
export interface AiTaskConfig {
  host: AiTaskHost
  /** Extra CLI arguments appended to the host command */
  args: string[]
  /** Working directory override for the child process */
  cwd?: string
}

/** What the CLI reported in a turn that the cost of the next one depends on. */
export interface AiTurnCliReport {
  version?: string
  /** Only when the turn ended as usual. */
  totalCostUsd?: number
}

/** Where a conversation is at: its current (or latest) turn (LEV-562). */
export interface AiRunTurns {
  /** The turn's own run id: in its log note, TCO_RUN_ID and obsidian:// answers. */
  runId: string
  /** Epoch milliseconds */
  startedAt: number
  /** Run ids of the turns before it, the latest first. */
  earlierRunIds: string[]
  /** The latest log note written for the conversation, and the run id in it. */
  lastNote?: { path: string; runId: string }
  /** What the CLI reported in this turn; the total once it has ended. */
  cli?: AiTurnCliReport
}

/**
 * In-memory record of one AI run (also the source for the run log note). In
 * conversation mode it is the whole conversation, see `turns`.
 */
export interface AiRunRecord {
  /** Identifies the run in this app; the first turn's run id. */
  id: string
  /** Conversation mode only; see services/aiRunTurns.ts to read it. */
  turns?: AiRunTurns
  /** Vault path of the task note that started the run ('' for a conversation or shell session of no task) */
  taskPath: string
  /** The task note's taskId when the run started; unset when it had none. */
  taskId?: string
  /** Chats only: the notes it was started from (see ChatThreadStore). */
  origin?: ChatOrigin
  /** Display name of the task (or the localized shell-session label) */
  taskName: string
  /** Resolved absolute workspace root used by the process and Files view. */
  cwd?: string
  /** Immutable Recipe v2 snapshot metadata captured during initial preflight. */
  recipePath?: string
  recipeVersion?: 1 | 2
  recipeContentHash?: string
  /**
   * What the first prompt carried besides the task's own request (LEV-425):
   * the goal notes of the goal path (top-down), the project instructions
   * note, how many characters they added, and whether any was cut.
   */
  promptGoalNotes?: string[]
  promptInstructionsNote?: string
  promptContextChars?: number
  promptContextTruncated?: boolean
  /** Top-level AI run that owns this panel-local shell session. */
  parentRunId?: string
  /**
   * The pane closed this run's own tab while terminals opened beside it
   * (their parentRunId) were still open. The record stays, so its sidebar
   * row still leads to them, and goes with the last of them.
   */
  viewClosed?: boolean
  /** Chats of a task only: ■ was pressed before the AI got the task's own request, which waits to be chosen. */
  requestHeld?: boolean
  host: AiRunHost
  status: AiRunStatus
  /** Execution mode of the child process (see AiRunMode) */
  mode: AiRunMode
  /**
   * Task instance that started the run. Retained for timer/run ownership when
   * the same task note is represented by duplicated rows.
   */
  instanceId?: string
  /** Timer of the linked human task once its note was renamed (its title no longer finds it), until either ends. */
  linkedInstanceId?: string
  /**
   * Absolute temp-file path of the PTY session transcript while a terminal
   * run is active; the file is consumed (read + deleted) at run end.
   */
  transcriptPath?: string
  /**
   * Latest known PTY dimensions. Initialized from the pane before spawn and
   * updated when the mounted terminal is resized.
   * Unset for headless runs.
   */
  cols?: number
  rows?: number
  /** Epoch milliseconds */
  startedAt: number
  /** Epoch milliseconds of the latest follow-up dispatch (startedAt is kept) */
  resumedAt?: number
  /** Chats only: when the last reply ended; absent during one, and when that is not known. */
  replyEndedAt?: number
  /** Chats only: when the user last did something in it; absent when that was the start. */
  usedAt?: number
  /** Epoch milliseconds; set when the run reaches a terminal status */
  endedAt?: number
  /** CLI session/thread id reported by the stream; enables resume follow-ups */
  sessionId?: string
  /**
   * Stable renderer-independent terminal broker session. Unlike sessionId,
   * this identifies the live PTY wrapper rather than an AI provider thread.
   */
  terminalSessionId?: string
  /** Bot whose + opened this shell, also visible in the sidebar. */
  terminalBotId?: string
  /**
   * Vault path of the persisted run log note. A conversation's notes are in
   * `turns.lastNote`: a release before LEV-562 would add follow-ups to the
   * note named here.
   */
  logNotePath?: string
  /** Bounded event buffer (head + tail with omission marker) */
  events: AiStreamEvent[]
  /** Chats only: what was sent, but its agent never got before AI went away. */
  undelivered?: ChatDraft
  /** Chats only: the messages that wait in it, each by itself. Written as soon as that changes: Obsidian may end without a word. */
  waiting?: readonly Waiting[]
  /** Number of events dropped from the middle of the buffer */
  omittedEventCount?: number
  /** Child process exit code (null when terminated by signal) */
  exitCode?: number | null
  pid?: number
  /** Human-readable failure summary, if any */
  errorMessage?: string
  /**
   * Shell sessions only: the latest window title a program set on the
   * terminal (OSC 0/2), cleaned for display. Cleared when the shell is back
   * at its prompt.
   */
  terminalTitle?: string
  /**
   * Shell sessions only: what the tab calls the session while a program runs
   * in it (its title, else its name). Absent while nothing runs: the tab then
   * shows the session's own name. See ShellTitleTracker.
   */
  terminalLabel?: string
  /**
   * A goal or project session's run (LEV-607): its task ends when its AI CLI
   * does (/exit, failing), or when the run is stopped with ×. An AI task
   * row's timer keeps running after its AI exits; this one does not.
   */
  endsWithProcess?: true
  /**
   * When the AI CLI of an endsWithProcess run ended (epoch ms; ai-status gives
   * it as an ISO 8601 UTC string). The terminal goes on as a shell, so the run
   * stays active, but its task ended then: it no longer counts as the task's
   * active run. Named by CLI_ENDED_AT.
   */
  cliEndedAt?: number
  /**
   * Shell sessions only: what the tab calls the session while a program runs.
   * 'name': its own name (a goal or project session, a resumed
   * conversation); terminalLabel goes to the tooltip. 'program':
   * terminalLabel (+ and split). Absent from what a release before LEV-600
   * made: see runTabLabel.
   */
  labelSource?: 'name' | 'program'
  /**
   * The latest thing the user should know about the terminal machinery
   * itself (not the program in it). Shown by the pane beside the terminal,
   * never written into the PTY stream.
   */
  terminalNotice?: AiTerminalNotice
}

/** A localized notice about a terminal run's machinery. */
export interface AiTerminalNotice {
  kind: 'start-failed' | 'connection-lost' | 'input-dropped' | 'interrupted'
  /** Localized and ready to display. */
  message: string
  /** Strictly increasing across notices; a new value is a new notice. */
  seq: number
  /**
   * The broker's own machinery refused the session (LEV-405): offer to
   * restart the terminals, which starts a new broker.
   */
  restartable?: boolean
  /**
   * Banner only, no Obsidian Notice: about a run restored at startup, which
   * the user did not just do anything with.
   */
  quiet?: boolean
}

// What is left of a chat when it is closed: on this device only, never part of a run or a shared chat.
export interface Owner {
  runId: string
  tabId: string
  taskId?: string
  surface: 'right' | 'bot'
  host: string
  project?: string
  bot?: string
  taskPath?: string
  sessionId?: string
}

export interface Row {
  /** Only set on a device-local task row when its source is known. */
  taskPrompt?: boolean
  hasImage?: boolean
  /** What else was attached: where it is, not what is in it. */
  notes?: readonly Extract<ChatAttachment, { kind: 'note' }>[]
  id: string
  attempt: number
  text: string
  evidence: 'queued' | 'authRefused' | 'notDelivered' | 'unknown'
  intent: 'stopped' | 'closed' | 'cancelled' | 'unverified'
  /** Only without a number: it may have reached the AI in the chat it was written in. */
  unconfirmed?: true
  /** Only without a number: it was left by ■. */
  stopped?: true
}

/** `shown`: a line of the chat says it already. */
export type Waiting = Row & { shown?: true }

/** What becomes of a chat's words when Obsidian ends before the copy that they belong in was written. */
export interface KeptCopy {
  runId: string
  copy: Recovery | BeforeFirst
}

/** A rename that the copies of these runs could not be written with yet. */
export interface CopyRename {
  from: string
  to: string
  runIds: readonly string[]
}

export interface Recovery {
  /** Issued copies only. Never infer these from a later history listing. */
  place?: { folder: string; cwd: string }
  /** Its AI took no message of the chat, so it may have no conversation of that number. */
  blank?: true
  draftHadAttachments?: boolean
  owner: Owner
  revision: number
  rows: readonly Row[]
  draft?: string
}

/** What waited in a chat that had no conversation of its AI yet. That it is saved does not allow it to be sent. */
export interface BeforeFirst {
  owner: Owner
  botId?: string
  botCreatedAt?: string
  unissued?: true
  draft?: string
  targetRun?: string
  /** The folder it was to work in, unless that is the vault. */
  cwd?: string
  revision: number
  rows: readonly (Row & { hasImage: boolean })[]
}
