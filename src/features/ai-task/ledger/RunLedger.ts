/**
 * Keeps the run ledger of one vault (LEV-563) for as long as one AiTaskManager
 * lives. The manager tells it what happened to its runs; it decides what the
 * file says.
 *
 * It opens in the background: once the vault's files are listed and the lock is
 * ours, the runs an earlier window left unsettled are settled, and only then is
 * the file written. Until then, and while another Obsidian holds the lock, the
 * runs of this window are kept here and join the file once it opens.
 *
 * Every write is synchronous and replaces the whole file, so writes cannot
 * cross, and a start is in the file before the AI process exists. A write that
 * fails never holds an AI back: it is repeated every BEAT_MS.
 */

import {
  composeLedger,
  isEndedStatus,
  isUnsettled,
  keepSessionExit,
  ledgerTime,
  withLog,
  withoutOldRuns,
  withRunState,
  withRunSwitchedOff,
  type LedgerLog,
  type LedgerRun,
  type RunState,
} from './runLedgerFormat'
import type { LedgerStore } from './runLedgerFile'
import type { LedgerLock } from './runLedgerLock'
import { endUnseen, findLoggedEnds, settleLeftRun, type LogFile } from './reconcileRunLedger'

export const BEAT_MS = 30_000
/** How long the start of an AI waits for the ledger to open. */
export const START_WAIT_MS = 3_000
/** How often it looks meanwhile whether an Obsidian that is closing is gone. */
const HELD_RETRY_MS = 250

export type LedgerTrouble = 'unwritable' | 'held' | 'late'

/** Node's timers: the window's own slow down to one a minute while it is hidden. */
export interface LedgerTimer {
  setInterval(callback: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
  setTimeout(callback: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export interface RunLedgerDeps {
  store: LedgerStore
  lock: LedgerLock
  timer: LedgerTimer
  /** Resolves once the vault's files are listed. */
  whenVaultListed(): Promise<void>
  listLogFiles(): LogFile[]
  /** Tells the user; asked at most once per trouble. */
  notify(trouble: LedgerTrouble): void
  log?(level: 'warn' | 'debug', ...args: unknown[]): void
}

const OWNER_KEY = '__taskchutePlusRunLedgerV1__'
type OwnerWindow = Window & { [OWNER_KEY]?: Pick<RunLedger, 'retire' | 'sawAnother'> }

export class RunLedger {
  /** What the file says once it is open; until then, the runs of this window. */
  private runs: readonly LedgerRun[] = []
  private before = new Map<string, RunState>()
  /** Restored terminals that turned out to be gone: they ended while nobody watched. */
  private readonly lost = new Set<string>()
  private readonly left = new Set<string>()
  private leftAt: string | null = null
  /** Another Obsidian held the lock since this window opened the vault, AI tasks off and on again included. */
  sawAnother = false
  /**
   * Terminals of another Obsidian this one took over from. Their broker keeps
   * the AIs going while that one is away, so only it can say how they end.
   */
  private readonly anothers = new Set<string>()
  private lastUpdatedAt: string | null = null
  private isOpen = false
  private closed = false
  private switchedOff = false
  private terminalsUnwatched = false
  private dirty = false
  private trouble: LedgerTrouble | null = null
  private readonly told = new Set<LedgerTrouble>()
  private listing?: Promise<void>
  private opening: Promise<void> | null = null
  private beat: unknown
  private readonly saving = new Set<string>()
  /** Chats an earlier window was cut off in whose log this one writes, and how that goes. */
  private readonly lateLogs = new Map<string, LedgerLog>()
  /** Once retired: the runs that were cut off and not yet seen to end. */
  private readonly ending = new Set<string>()
  private onSettled: () => void = () => undefined
  private readonly predecessor: Promise<void>

  constructor(private readonly deps: RunLedgerDeps) {
    const owner = window as OwnerWindow
    const previous = owner[OWNER_KEY]
    this.sawAnother = previous?.sawAnother ?? false
    this.predecessor = previous?.retire() ?? Promise.resolve()
    owner[OWNER_KEY] = this
  }

  /** `before`: the runs as the session store had them, before they are restored. */
  begin(before: readonly RunState[]): void {
    this.before = new Map(before.map((run) => [run.runId, run]))
    this.beat = this.deps.timer.setInterval(() => this.onBeat(), BEAT_MS)
    void this.open()
  }

  /** Log lookups need the vault's file list even if another window holds the ledger lock. */
  whenVaultListed(): Promise<void> {
    this.listing ??= this.deps.whenVaultListed().catch((error: unknown) => {
      this.listing = undefined
      throw error
    })
    return this.listing
  }

  /** Let an AI start wait for the ledger, but not for long. Never rejects. */
  async ready(): Promise<void> {
    if (this.isOpen || this.closed) return
    const opened = async (): Promise<void> => {
      await this.open()
      // One that is closing is gone in a moment; once the user is told of it, no start waits again.
      while (!this.isOpen && !this.closed && this.trouble === 'held' && !this.told.has('held')) {
        await new Promise<void>((resolve) => this.deps.timer.setTimeout(resolve, HELD_RETRY_MS))
        await this.open()
      }
    }
    await this.within(START_WAIT_MS, opened())
    if (!this.isOpen && !this.closed) this.tell(this.trouble ?? 'late')
  }

  /** `lost`: a restored terminal whose session is gone. */
  observe(state: RunState, lost = false): void {
    if ((this.closed || this.switchedOff) && isEndedStatus(state.status)) {
      this.cutOff([state.runId], state.endedAt ?? Date.now())
      return
    }
    if (this.closed) return
    const runs = withRunState(this.runs, state)
    if (runs === this.runs) return
    if (isEndedStatus(state.status)) this.saving.add(state.runId)
    if (lost) this.lost.add(state.runId)
    this.change(runs.map((run) => this.withUnseenEnd(run)))
  }

  /** Whether the log note of a run that ended could be written, or that there was nothing to write. */
  logged(runId: string, saved: boolean | 'none'): void {
    const log = saved === 'none' ? saved : saved ? 'saved' : 'failed'
    if (this.lateLogs.has(runId)) this.lateLogs.set(runId, log)
    this.arrived(this.saving, [runId])
    this.change(withLog(this.runs, runId, log))
  }

  /** This window writes the log of a chat an earlier one was cut off in. It says how that went (logged), also when it gives up. */
  savesLogOf(runId: string): void {
    this.lateLogs.set(runId, 'saving')
    this.saving.add(runId)
  }

  awaitsLog(runId: string): boolean {
    return this.runs.some((run) => run.runId === runId && run.log === 'saving')
  }

  /** AI tasks are going off: what ends from now on was cut off, and leaves no log but that of a CLI that had ended. */
  switchOff(): void {
    this.switchedOff = true
    this.closeIfSettled()
  }

  /** These runs are known to have ended after switchOff(). */
  ended(runIds: readonly string[]): void {
    this.cutOff(runIds, Date.now())
  }

  private cutOff(runIds: readonly string[], endedAt: number): void {
    const runs = runIds.reduce((all, runId) => withRunSwitchedOff(all, runId, endedAt), this.runs)
    for (const run of runs) if (run.log === 'saving' && runIds.includes(run.runId)) this.saving.add(run.runId)
    this.arrived(this.ending, runIds)
    this.change(runs)
  }

  /**
   * The shutdown is over, and did not say that the terminals still at work are
   * gone. They stay as they are, for the next writer to settle, and no longer
   * keep the lock from it. A repeated shutdown may still name them (ended).
   */
  stopWatchingTerminals(): void {
    this.terminalsUnwatched = true
    this.arrived(this.ending, this.runs.filter((run) => run.mode === 'terminal').map((run) => run.runId))
    this.closeIfSettled()
  }

  /**
   * Stop for good and let the next writer in. Before this window's runs are
   * stopped for a reload: the next window settles them.
   */
  close(): void {
    if (this.closed) return
    this.closed = true
    const owner = window as OwnerWindow
    if (owner[OWNER_KEY] === this) owner[OWNER_KEY] = { sawAnother: this.sawAnother, retire: () => Promise.resolve() }
    this.rest()
  }

  private rest(): void {
    this.isOpen = false
    this.deps.timer.clearInterval(this.beat)
    try {
      this.deps.lock.release()
    } catch (error) {
      this.deps.log?.('warn', '[RunLedger] Could not release the lock', error)
    }
  }

  /**
   * A new manager's ledger takes over. Resolves once it can settle what is left:
   * the AIs that were cut off are gone, and the notes being saved are there.
   */
  retire(): Promise<void> {
    if (this.switchedOff) for (const run of this.runs.filter((one) => this.isAtWork(one))) this.ending.add(run.runId)
    this.close()
    return new Promise((resolve) => {
      this.onSettled = resolve
      this.arrived(this.ending, [])
    })
  }

  private arrived(awaited: Set<string>, runIds: readonly string[]): void {
    for (const runId of runIds) awaited.delete(runId)
    if (this.saving.size + this.ending.size === 0) this.onSettled()
  }

  /** As far as anyone will still hear of it (stopWatchingTerminals). */
  private isAtWork(run: LedgerRun): boolean {
    return run.endedAt === null && !this.anothers.has(run.runId) && !(this.terminalsUnwatched && run.mode === 'terminal')
  }

  private open(): Promise<void> {
    this.opening ??= this.tryToOpen()
      .catch((error: unknown) => {
        this.trouble = 'unwritable'
        this.deps.log?.('warn', '[RunLedger] Could not open the run ledger', error)
      })
      .finally(() => {
        this.opening = null
      })
    return this.opening
  }

  private async tryToOpen(): Promise<void> {
    await this.whenVaultListed()
    await this.within(START_WAIT_MS, this.predecessor)
    if (this.closed) return
    if (!this.deps.lock.acquire()) {
      this.trouble = 'held'
      this.sawAnother = true
      return
    }
    const reading = this.deps.store.read()
    if (reading.kind === 'newer') throw new Error('A later version wrote the run ledger')
    if (reading.kind === 'broken') {
      this.deps.log?.('debug', '[RunLedger] The run ledger was broken; starting a new one')
    }
    const { runs, updatedAt } =
      reading.kind === 'content' ? reading.content : { runs: [], updatedAt: ledgerTime(Date.now()) }
    const unsettled = runs.filter((run) =>
      isUnsettled(run) && (run.log === 'saving' || !this.knows(run.runId)) && !this.isAnothers(run))
    const logged =
      unsettled.length === 0
        ? new Map<string, never>()
        : await findLoggedEnds(unsettled, this.deps.listLogFiles())
    if (this.closed || !this.deps.lock.isHeld()) return

    // From here on nothing waits, so what happened meanwhile is all in this.runs.
    this.leftAt = updatedAt
    for (const run of runs) this.left.add(run.runId)
    const own = new Map(this.runs.filter((run) => this.knows(run.runId)).map((run) => [run.runId, run]))
    this.runs = [
      ...runs.map((run) => {
        const mine = own.get(run.runId)
        if (!mine && this.isAnothers(run)) {
          this.anothers.add(run.runId)
          return run
        }
        if (!mine) {
          const { runId } = run
          return settleLeftRun(run, updatedAt, logged.get(runId), this.before.get(runId), this.lateLogs.has(runId))
        }
        if (run.endedAt === null) return this.withUnseenEnd(keepSessionExit(mine, run))
        if (run.log === 'saving' && mine.log !== null) return { ...run, log: mine.log }
        return this.terminalsUnwatched ? settleLeftRun(run, updatedAt, logged.get(run.runId), undefined) : run
      }),
      ...this.runs.filter((run) => !this.left.has(run.runId)),
    ]
    // They may have been written, or not, before this was open.
    for (const [runId, log] of this.lateLogs) this.runs = withLog(this.runs, runId, log)
    this.lastUpdatedAt = updatedAt
    this.isOpen = true
    this.write()
    this.closeIfSettled()
  }

  private knows(runId: string): boolean {
    return !this.anothers.has(runId) && this.runs.some((run) => run.runId === runId)
  }

  private isAnothers(run: LedgerRun): boolean {
    return this.sawAnother && run.mode === 'terminal' && run.endedAt === null && !this.before.has(run.runId)
  }

  private withUnseenEnd(run: LedgerRun): LedgerRun {
    if (this.leftAt === null || run.endedAt === null) return run
    if (!this.lost.has(run.runId) || !this.left.has(run.runId)) return run
    this.lost.delete(run.runId)
    const endedAt = endUnseen(run, this.leftAt)
    return run.endedAt === endedAt ? run : { ...run, endedAt }
  }

  private change(runs: readonly LedgerRun[]): void {
    if (runs === this.runs) return
    this.runs = runs
    if (this.isOpen) this.write()
    else if (this.terminalsUnwatched) void this.open()
    this.closeIfSettled()
  }

  private onBeat(): void {
    const { lock } = this.deps
    if (lock.isHeld()) {
      try {
        lock.touch()
      } catch (error) {
        this.deps.log?.('warn', '[RunLedger] Could not touch the lock', error)
      }
    } else {
      if (this.isOpen) this.sawAnother = true
      this.isOpen = false
      lock.look()
    }
    if (!this.isOpen) void this.open()
    else if (this.dirty || (!this.switchedOff && this.runs.some(isUnsettled))) this.write()
    this.closeIfSettled()
  }

  private write(): void {
    if (!this.deps.lock.isHeld()) {
      this.sawAnother = true
      this.isOpen = false
      return
    }
    const now = Date.now()
    const runs = withoutOldRuns(this.runs, now, this.lastUpdatedAt)
    const updatedAt = ledgerTime(now)
    this.dirty = true
    try {
      this.deps.store.write(composeLedger({ updatedAt, runs }))
    } catch (error) {
      this.deps.log?.('warn', '[RunLedger] Could not write the run ledger', error)
      if (runs.some(isUnsettled)) this.tell('unwritable')
      return
    }
    this.dirty = false
    this.trouble = null
    this.runs = runs
    this.lastUpdatedAt = updatedAt
  }

  private closeIfSettled(): void {
    if (!this.switchedOff || this.dirty) return
    // Not readable, or a later version's: what ends from now on has no file to go to.
    if (!this.isOpen && this.trouble === 'unwritable') return this.close()
    if (this.runs.some((run) => this.isAtWork(run) || run.log === 'saving')) return
    if (!this.isOpen && this.runs.length > 0) return
    if (this.runs.some((run) => run.endedAt === null)) this.rest()
    else this.close()
  }

  private tell(trouble: LedgerTrouble): void {
    if (this.told.has(trouble)) return
    this.told.add(trouble)
    this.deps.notify(trouble)
  }

  private async within(ms: number, work: Promise<void>): Promise<void> {
    let handle: unknown
    const limit = new Promise<void>((resolve) => {
      handle = this.deps.timer.setTimeout(resolve, ms)
    })
    await Promise.race([work, limit])
    this.deps.timer.clearTimeout(handle)
  }
}
