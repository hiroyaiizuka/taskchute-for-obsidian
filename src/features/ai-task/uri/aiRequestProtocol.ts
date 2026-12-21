/**
 * The obsidian://taskchute entry (LEV-459): how an outside tool (tco, a
 * watcher bot) asks the plugin to start, stop or close an AI task, and the
 * answer it reads back.
 *
 *   obsidian://taskchute?vault=<vault>&op=<op>&requestId=<id>&taskId=…&runId=…&scope=…
 *
 * The query names the operation `op`, not `action`: Obsidian overwrites the
 * `action` query with the URI's host before any handler sees it. It also
 * consumes `vault` to pick the window, so a handler never sees that either.
 *
 * stop-run-timer requires taskId, runId, instanceId and timerStartedAt.
 * Use the current turn and the timer's startedAt from ai-status. A later
 * turn or a restarted timer returns run_replaced, even for the same row.
 * A follow-up during deletion keeps its timer. After a scoped completion,
 * the session's exit cannot stop another timer of the same note.
 * Never retry that refusal with a task-wide stop. A legacy stop-timer with
 * runId uses the same checks and echoes stop-timer in its answer.
 *
 * Everything exported here is public API once released: the action name, the
 * op names, the reason codes and the answer's fields are never renamed, only
 * added to.
 */

import type { AiRunHost, AiRunMode, AiRunStatus } from '../types'
import { CLI_ENDED_AT } from '../services/cliExit'

export const AI_REQUEST_PROTOCOL_ACTION = 'taskchute'

/** Where the answers go, under the log folder (`Log/` or `Logs/`). */
export const AI_REQUESTS_FOLDER = 'ai-requests'

export const AI_REQUEST_SCHEMA_VERSION = 1

export const AI_REQUEST_OPS = [
  'start-ai',
  'stop-timer',
  'stop-run-timer',
  'stop-ai',
  'close-ai-tabs',
  'ai-status',
] as const

export type AiRequestOp = (typeof AI_REQUEST_OPS)[number]

/**
 * Which finished tabs `close-ai-tabs` closes when it names no task or run:
 * the AI tasks' own, goal and project sessions' included ('task'), or every
 * tab, terminals and sessions without a task included ('all').
 */
export const AI_REQUEST_SCOPES = ['task', 'all'] as const

export type AiRequestScope = (typeof AI_REQUEST_SCOPES)[number]

export type AiRequest =
  | { op: 'start-ai'; taskId: string }
  | { op: 'stop-timer'; taskId?: string }
  | { op: 'stop-run-timer'; target: RunTimerTarget }
  | { op: 'stop-ai'; target: AiRequestTarget }
  | { op: 'close-ai-tabs'; target?: AiRequestTarget; scope: AiRequestScope }
  | { op: 'ai-status'; taskId?: string }

export type AiRequestTarget = { taskId: string } | { runId: string }

/** Only legacy stop-timer with runId may omit the timer. Its run must supply both fields. */
export interface RunTimerTarget {
  taskId: string
  runId: string
  timer?: { instanceId: string; startedAt: number }
}

export type AiRequestReason =
  /** `op` is missing or not one of AI_REQUEST_OPS. */
  | 'unknown_op'
  /** A parameter the op needs is missing or malformed (see `message`). */
  | 'invalid_params'
  /** No active TaskChute Plus Pro license. */
  | 'unlicensed'
  /** AI tasks are turned off in the settings. */
  | 'ai_disabled'
  /** AI tasks run only in the desktop app. */
  | 'not_desktop'
  /** AI tasks are allowed but not ready yet (starting up or shutting down). */
  | 'ai_unavailable'
  | 'task_not_found'
  /** The task exists but is not an AI task. */
  | 'not_ai_task'
  | 'run_not_found'
  | 'run_replaced'
  /** start-ai: the task already runs. ok is true. */
  | 'already_running'
  /** stop-timer, stop-ai: nothing of it was running. ok is true. */
  | 'not_running'
  /** stop-timer without taskId: more than one AI task runs; see `candidates`. */
  | 'ambiguous'
  /** close-ai-tabs with runId: that run has not finished. */
  | 'run_active'
  /** start-ai: the start was refused or failed; Obsidian shows why. */
  | 'start_failed'
  /** stop-timer: the timer was still running afterwards. */
  | 'stop_failed'
  /** No TaskChute view could be opened to carry the request out. */
  | 'view_unavailable'
  | 'internal_error'

export interface AiRequestTaskInfo {
  taskId: string | null
  path: string
  name: string
}

export interface AiRequestRunInfo {
  runId: string
  /** 'task': an AI task's run, or a goal or project session's (LEV-607). 'session': a resumed session, or a terminal. */
  kind: 'task' | 'session'
  status: AiRunStatus
  taskId: string | null
  taskPath: string | null
  name: string
  host: AiRunHost
  mode: AiRunMode
  startedAt: string
  endedAt: string | null
  /** The run whose row this one's tab belongs to (a terminal opened beside it). */
  parentRunId: string | null
  /** False once the run's own tab is closed while terminals beside it stay. */
  tabOpen: boolean
  /**
   * A goal or project session's run (LEV-607): when its AI CLI ended. Its
   * task ended then; the run stays running as a shell until that is closed.
   */
  [CLI_ENDED_AT]: string | null
}

export interface AiRequestTimerInfo {
  taskId: string | null
  path: string
  name: string
  instanceId: string | null
  startedAt: string | null
}

export interface AiRequestResponse {
  schemaVersion: typeof AI_REQUEST_SCHEMA_VERSION
  requestId: string
  /** The op as received, also when unknown; null when missing. */
  op: string | null
  /** The state the request asked for holds now. */
  ok: boolean
  /** Why it failed, or a note on a success (already_running, not_running). */
  reason?: AiRequestReason
  /** A sentence for a person; never parse it. */
  message?: string
  handledAt: string
  task?: AiRequestTaskInfo
  /**
   * The runs the request acted on: the run started, the runs asked to stop,
   * the tabs closed. ai-status: the runs it reports.
   */
  runs: AiRequestRunInfo[]
  /** stop-timer: the timers stopped. ai-status: the AI tasks' running timers. */
  timers?: AiRequestTimerInfo[]
  /** ambiguous: the tasks to choose from. */
  candidates?: AiRequestTaskInfo[]
}

/** Query values Obsidian hands a protocol handler (ObsidianProtocolData). */
export type AiRequestParams = Readonly<Record<string, string | undefined>>
