/**
 * What becomes of the runs an earlier window left unsettled in the ledger: it
 * was closed, reloaded or killed before it could say how they ended (LEV-563).
 */

import type { AiRunStatus } from '../types'
import { readLogField } from '../services/AiTaskLogWriter'
import { isEndedStatus, isLedgerTime, isUnsettled, ledgerTime, type LedgerRun, type RunState } from './runLedgerFormat'

const DAY_MS = 24 * 60 * 60 * 1000

export interface LogFile {
  readonly name: string
  read(): Promise<string>
}

/** How the log note of a run says it ended; a field is left out when it does not say. */
export interface LoggedEnd {
  status?: AiRunStatus
  endedAt?: string
}

/** The start time a log note is named after, which is in local time. */
function startNamed(name: string): number | null {
  const parts = name.match(/^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)-/)?.slice(1).map(Number)
  if (!parts) return null
  const [year, month, day, hour, minute, second] = parts
  return new Date(year, month - 1, day, hour, minute, second).getTime()
}

/**
 * The log notes of these runs, by run id. The names narrow the search to a day
 * around each start, as the computer may have moved to another time zone since.
 * The id is read from the note itself: the cache may not know a new note yet.
 */
export async function findLoggedEnds(
  runs: readonly LedgerRun[],
  files: readonly LogFile[],
): Promise<Map<string, LoggedEnd>> {
  const found = new Map<string, LoggedEnd>()
  const starts = new Map(
    runs.flatMap((run) => (run.startedAt === null ? [] : [[run.runId, Date.parse(run.startedAt)] as const])),
  )
  const candidates = files
    .flatMap((file) => {
      const named = startNamed(file.name)
      if (named === null) return []
      const distance = Math.min(...Array.from(starts.values(), (start) => Math.abs(named - start)))
      return distance <= DAY_MS ? [{ file, distance }] : []
    })
    .sort((a, b) => a.distance - b.distance)
  for (const { file } of candidates) {
    if (found.size === starts.size) break
    const content = await file.read().catch(() => '')
    const runId = readLogField(content, 'run_id')
    if (runId === undefined || !starts.has(runId)) continue
    const status = readLogField(content, 'status')
    const endedAt = readLogField(content, 'ended_at')
    found.set(runId, {
      ...(isEndedStatus(status) ? { status } : {}),
      // Rewritten: the user may have put the note's time in another form.
      ...(isLedgerTime(endedAt) ? { endedAt: ledgerTime(Date.parse(endedAt)) } : {}),
    })
  }
  return found
}

/** When a run ended that nobody saw end: the last time its window was known to be alive. */
export function endUnseen(run: LedgerRun, lastUpdatedAt: string): string {
  return run.startedAt !== null && run.startedAt > lastUpdatedAt ? run.startedAt : lastUpdatedAt
}

/**
 * `before` is the run as the session store had it, before restoring changed it:
 * a restored run says it was interrupted, now. `savesLog`: this window writes
 * the note of the run, which says so too.
 */
export function settleLeftRun(
  run: LedgerRun,
  lastUpdatedAt: string,
  logged: LoggedEnd | undefined,
  before: RunState | undefined,
  savesLog = false,
): LedgerRun {
  // AI tasks went off on it, and are on again.
  if (run.log === 'none' && savesLog) return { ...run, log: 'saving' }
  if (!isUnsettled(run)) return run
  if (run.log === 'saving') return { ...run, log: logged ? 'saved' : savesLog ? 'saving' : 'failed' }
  const unseen = endUnseen(run, lastUpdatedAt)
  if (savesLog) return { ...run, status: 'interrupted', endedAt: unseen, log: 'saving' }
  if (logged) {
    return {
      ...run,
      status: logged.status ?? 'interrupted',
      endedAt: logged.endedAt ?? unseen,
      log: 'saved',
    }
  }
  if (before?.endedAt !== undefined && (before.status === 'succeeded' || before.status === 'failed')) {
    return { ...run, status: before.status, endedAt: ledgerTime(before.endedAt), log: 'failed' }
  }
  return { ...run, status: 'interrupted', endedAt: unseen, log: run.cliEndedAt === undefined ? 'none' : 'failed' }
}
