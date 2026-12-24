/**
 * What the run ledger says (LEV-563): one JSON file per vault, outside the
 * vault, from which other programs on this computer read which AI runs are at
 * work and how the latest ones ended. It names runs and tasks by id only.
 *
 * Other programs depend on these keys and values. No I/O here.
 */

import type { ChatActivity } from '../chat/chatActivity'
import type { AiRunMode, AiRunStatus } from '../types'

export const LEDGER_SCHEMA_VERSION = 1
export const LEDGER_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

/** Null until the run ended; `none` when there was nothing to save. */
export type LedgerLog = 'saving' | 'saved' | 'failed' | 'none'

/** Times are ISO 8601 in UTC. A run that waits for its turn has no startedAt. */
export interface LedgerRun {
  readonly runId: string
  readonly taskId: string | null
  readonly mode: AiRunMode
  readonly status: AiRunStatus
  readonly startedAt: string | null
  readonly endedAt: string | null
  /** A session's CLI can finish while its terminal stays open. */
  readonly endsWithProcess?: true
  readonly cliEndedAt?: string
  readonly log: LedgerLog | null
  /** Only of a chat that is not over; absent = not known. */
  readonly activity?: ChatActivity
  /** Since when; `updatedAt` moves while nothing changes. */
  readonly activityAt?: string
}

export interface LedgerContent {
  readonly updatedAt: string
  /** Oldest first. */
  readonly runs: readonly LedgerRun[]
}

export type LedgerReading =
  | { kind: 'content'; content: LedgerContent }
  /** Written by a later version: not ours to change. */
  | { kind: 'newer' }
  | { kind: 'broken' }

/** A run as the manager knows it, in epoch milliseconds. */
export interface RunState {
  runId: string
  taskId?: string
  mode: AiRunMode
  status: AiRunStatus
  startedAt: number | null
  endedAt?: number
  endsWithProcess?: true
  cliEndedAt?: number
  activity?: ChatActivity
}

// An object, so that a mode that is left out does not compile.
const MODES: readonly unknown[] = Object.keys({ chat: true, headless: true, terminal: true } satisfies Record<AiRunMode, true>)
const ENDED: readonly unknown[] = ['interrupted', 'succeeded', 'failed', 'stopped'] satisfies AiRunStatus[]
const ACTIVE: readonly unknown[] = ['starting', 'running', 'stopping'] satisfies AiRunStatus[]
const LOGS: readonly unknown[] = ['saving', 'saved', 'failed', 'none'] satisfies LedgerLog[]

export function isEndedStatus(value: unknown): value is AiRunStatus {
  return ENDED.includes(value)
}

export function isLedgerTime(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

export function ledgerTime(epochMs: number): string {
  return new Date(epochMs).toISOString()
}

function isLedgerRun(value: unknown): value is LedgerRun {
  if (value === null || typeof value !== 'object') return false
  const run = value as Record<keyof LedgerRun, unknown>
  const ended = run.endedAt !== null
  return (
    typeof run.runId === 'string' &&
    run.runId.length > 0 &&
    (run.taskId === null || typeof run.taskId === 'string') &&
    MODES.includes(run.mode) &&
    (run.startedAt === null || isLedgerTime(run.startedAt)) &&
    (run.endsWithProcess === undefined || run.endsWithProcess === true) &&
    (run.cliEndedAt === undefined || (run.endsWithProcess === true && isLedgerTime(run.cliEndedAt))) &&
    (ended
      ? isLedgerTime(run.endedAt) && ENDED.includes(run.status) && LOGS.includes(run.log)
      : ACTIVE.includes(run.status) && run.log === null)
  )
}

export function parseLedger(text: string): LedgerReading {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { kind: 'broken' }
  }
  if (value === null || typeof value !== 'object') return { kind: 'broken' }
  const { schemaVersion, updatedAt, runs } = value as Record<string, unknown>
  if (typeof schemaVersion === 'number' && schemaVersion > LEDGER_SCHEMA_VERSION) {
    return { kind: 'newer' }
  }
  if (schemaVersion !== LEDGER_SCHEMA_VERSION || !isLedgerTime(updatedAt) || !Array.isArray(runs)) {
    return { kind: 'broken' }
  }
  // What a chat was doing is only known to the window that has it.
  return { kind: 'content', content: { updatedAt, runs: runs.filter(isLedgerRun).map(withoutActivity) } }
}

export function composeLedger({ updatedAt, runs }: LedgerContent): string {
  return `${JSON.stringify({ schemaVersion: LEDGER_SCHEMA_VERSION, updatedAt, runs })}\n`
}

/** Whether the file must keep showing that its writer is alive. */
export function isUnsettled(run: LedgerRun): boolean {
  return run.endedAt === null || run.log === 'saving'
}

function withoutActivity(run: LedgerRun): LedgerRun {
  const { activity: _activity, activityAt: _activityAt, ...rest } = run
  return rest
}

function replaceRun(
  runs: readonly LedgerRun[],
  runId: string,
  change: (run: LedgerRun) => LedgerRun,
): readonly LedgerRun[] {
  const run = runs.find((candidate) => candidate.runId === runId)
  if (!run) return runs
  const changed = change(run)
  return changed === run ? runs : runs.map((candidate) => (candidate === run ? changed : candidate))
}

/** A later observation of the same run cannot undo its first CLI exit. */
export function keepSessionExit(next: LedgerRun, previous: LedgerRun): LedgerRun {
  if (!previous.endsWithProcess) return next
  return {
    ...next,
    endsWithProcess: true,
    ...(previous.cliEndedAt === undefined ? {} : { cliEndedAt: previous.cliEndedAt }),
  }
}

/**
 * The runs once `state` is known. An ended run never changes again but for its
 * log, and a run that was not at work before is not new: it is one from an
 * earlier window. Returns `runs` itself when nothing changed.
 */
export function withRunState(
  runs: readonly LedgerRun[],
  state: RunState,
): readonly LedgerRun[] {
  const ended = isEndedStatus(state.status)
  const next: LedgerRun = {
    runId: state.runId,
    taskId: state.taskId ?? null,
    mode: state.mode,
    status: state.status,
    startedAt: state.startedAt === null ? null : ledgerTime(state.startedAt),
    endedAt: ended ? ledgerTime(state.endedAt ?? Date.now()) : null,
    ...(state.endsWithProcess ? { endsWithProcess: true } : {}),
    ...(state.endsWithProcess && state.cliEndedAt !== undefined ? { cliEndedAt: ledgerTime(state.cliEndedAt) } : {}),
    log: ended ? 'saving' : null,
    ...(ended || state.activity === undefined ? {} : { activity: state.activity, activityAt: ledgerTime(Date.now()) }),
  }
  if (!runs.some((run) => run.runId === state.runId)) return ended ? runs : [...runs, next]
  return replaceRun(runs, state.runId, (run) => {
    if (run.endedAt !== null) return run
    const updated = keepSessionExit(next, run)
    if (run.status === updated.status && run.endsWithProcess === updated.endsWithProcess &&
      run.cliEndedAt === updated.cliEndedAt && run.activity === updated.activity) return run
    const isSame = updated.activity !== undefined && updated.activity === run.activity
    return isSame ? { ...updated, activityAt: run.activityAt } : updated
  })
}

export function withLog(
  runs: readonly LedgerRun[],
  runId: string,
  log: LedgerLog,
): readonly LedgerRun[] {
  return replaceRun(runs, runId, (run) => (run.log === 'saving' ? { ...run, log } : run))
}

/** AI tasks were switched off: a run at work was cut off, one still waiting never ran. */
export function withRunSwitchedOff(
  runs: readonly LedgerRun[],
  runId: string,
  endedAt: number,
): readonly LedgerRun[] {
  return replaceRun(runs, runId, (run) =>
    run.endedAt !== null
      ? run
      : {
          ...withoutActivity(run),
          status: run.startedAt === null ? 'stopped' : 'interrupted',
          endedAt: ledgerTime(endedAt),
          log: run.cliEndedAt === undefined ? 'none' : 'saving',
        },
  )
}

/**
 * Without the runs that ended longer ago than the retention. A clock that went
 * back, or a week or more ahead, since the last write says nothing about age:
 * then everything stays.
 */
export function withoutOldRuns(
  runs: readonly LedgerRun[],
  now: number,
  lastUpdatedAt: string | null,
): readonly LedgerRun[] {
  const sinceLastWrite = lastUpdatedAt === null ? 0 : now - Date.parse(lastUpdatedAt)
  if (sinceLastWrite < 0 || sinceLastWrite >= LEDGER_RETENTION_MS) return runs
  return runs.filter(
    (run) =>
      run.endedAt === null || run.log === 'saving' || now - Date.parse(run.endedAt) <= LEDGER_RETENTION_MS,
  )
}
